import { isSafePhotoName } from '@/lib/photos';
import type { SQLiteDatabase } from 'expo-sqlite';

import { transaction } from './transaction';

/**
 * Backups are JSON Lines: the first line holds every database row; each following line holds
 * one photo, base64-encoded. One line per photo keeps memory use down while writing.
 */
/** 2: custom tasks, pot material, room conditions, health, cuttings. 3: pot diameter, shared pots. 7: shared pot folders, cold dismissals. */
export const BACKUP_FORMAT = 7;

const TABLES = [
  'room',
  'plant',
  'shared_pot',
  'schedule',
  'entry',
  'photo',
  'setting',
  'wish',
] as const;
/** Tables older backups may not have (added after the first release). */
const OPTIONAL_TABLES = new Set<string>(['wish', 'shared_pot']);
type TableName = (typeof TABLES)[number];

type Row = Record<string, string | number | null>;

export type BackupHeader = {
  app: 'Plantaloon';
  format: number;
  exportedAt: number;
  tables: Record<TableName, Row[]>;
};

export type PhotoLine = { photo: string; data: string };

/** Settings that belong to this phone, not to the plants. */
const LOCAL_SETTINGS = new Set(['onboarded', 'lastBackupAt', 'climatePlace']);

export async function backupHeader(db: SQLiteDatabase, now = Date.now()): Promise<BackupHeader> {
  const tables = {} as Record<TableName, Row[]>;
  for (const table of TABLES) {
    tables[table] = await db.getAllAsync<Row>(`SELECT * FROM ${table}`);
  }
  tables.setting = tables.setting.filter((r) => !LOCAL_SETTINGS.has(String(r.key)));
  return { app: 'Plantaloon', format: BACKUP_FORMAT, exportedAt: now, tables };
}

const COLUMNS: Record<TableName, readonly string[]> = {
  room: [
    'id',
    'name',
    'icon',
    'light_tier',
    'light_lux',
    'grow_light',
    'humidity',
    'warmth',
    'draught',
    'outdoor',
    'sort_order',
    'created_at',
    'updated_at',
  ],
  plant: [
    'id',
    'room_id',
    'nickname',
    'species_id',
    'group_id',
    'pot_size',
    'pot_drainage',
    'pot_material',
    'pot_diameter_cm',
    'shared_pot',
    'cold_dismissed_at',
    'in_ground',
    'spot_light_tier',
    'spot_light_lux',
    'spot_grow_light',
    'spot_draught',
    'near_heater',
    'archived_at',
    'archive_reason',
    'archive_note',
    'cover_photo_id',
    'acquired_on',
    'notes',
    'parent_id',
    'prop_stage',
    'prop_method',
    'created_at',
    'updated_at',
  ],
  shared_pot: [
    'id',
    'name',
    'photo_file',
    'photo_width',
    'photo_height',
    'created_at',
    'updated_at',
  ],
  schedule: [
    'plant_id',
    'task',
    'label',
    'interval_days',
    'enabled',
    'hint_dismissed_at',
    'updated_at',
    'started_at',
  ],
  entry: ['id', 'plant_id', 'type', 'at', 'note', 'data', 'created_at', 'updated_at'],
  photo: ['id', 'entry_id', 'plant_id', 'file', 'width', 'height', 'taken_at', 'created_at'],
  setting: ['key', 'value'],
  wish: ['species_id', 'added_at'],
};

/** Values for columns added after the first release, when an older backup lacks them. */
const COLUMN_DEFAULTS: Record<string, string | number> = {
  pot_material: 'plastic',
  grow_light: 0,
  draught: 0,
  outdoor: 0,
  near_heater: 0,
  in_ground: 0,
};

/** Parses and checks the first line. Throws an Error with a user-facing message. */
export function parseBackupHeader(line: string): BackupHeader {
  let raw: any;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new Error('This file isn’t a Plantaloon backup.');
  }
  if (!raw || raw.app !== 'Plantaloon' || typeof raw.format !== 'number') {
    throw new Error('This file isn’t a Plantaloon backup.');
  }
  if (raw.format > BACKUP_FORMAT) {
    throw new Error('This backup was made by a newer version of Plantaloon. Update the app first.');
  }
  for (const table of TABLES) {
    if (OPTIONAL_TABLES.has(table) && raw.tables && raw.tables[table] === undefined) {
      raw.tables[table] = [];
    }
    const rows = raw.tables?.[table];
    const ok =
      Array.isArray(rows) &&
      rows.every(
        (r: unknown) =>
          r &&
          typeof r === 'object' &&
          COLUMNS[table].every((c) => {
            const v = (r as Row)[c];
            return v === null || v === undefined || typeof v === 'string' || typeof v === 'number';
          }),
      );
    if (!ok) throw new Error('This backup is damaged or incomplete, so nothing was restored.');
  }
  return raw as BackupHeader;
}

export function parsePhotoLine(line: string): PhotoLine | null {
  try {
    const value = JSON.parse(line);
    if (typeof value?.photo === 'string' && typeof value?.data === 'string') {
      // Only plain file names: never write outside the photos folder.
      if (!isSafePhotoName(value.photo)) return null;
      return value;
    }
  } catch {
    // Skip a damaged line; the rest of the backup still restores.
  }
  return null;
}

/** Replaces everything in the database with the backup's rows (keeps this phone's own settings). */
export async function restoreTables(db: SQLiteDatabase, backup: BackupHeader): Promise<void> {
  await transaction(db, async () => {
    await db.execAsync(
      `DELETE FROM photo WHERE 1; DELETE FROM entry WHERE 1; DELETE FROM schedule WHERE 1; DELETE FROM plant WHERE 1; DELETE FROM shared_pot WHERE 1; DELETE FROM room WHERE 1; DELETE FROM wish WHERE 1;
       DELETE FROM setting WHERE key NOT IN (${[...LOCAL_SETTINGS].map((k) => `'${k}'`).join(', ')});`,
    );
    for (const table of TABLES) {
      const columns = COLUMNS[table];
      const sql = `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
      for (const row of backup.tables[table]) {
        if (table === 'setting' && LOCAL_SETTINGS.has(String(row.key))) continue;
        // A photo's file name later becomes a path: plain names only.
        if (table === 'photo' && !isSafePhotoName(String(row.file))) continue;
        if (table === 'shared_pot' && row.photo_file != null && !isSafePhotoName(String(row.photo_file))) {
          await db.runAsync(
            sql,
            ...columns.map((c) =>
              c === 'photo_file' || c === 'photo_width' || c === 'photo_height'
                ? null
                : (row[c] ?? COLUMN_DEFAULTS[c] ?? null),
            ),
          );
          continue;
        }
        await db.runAsync(sql, ...columns.map((c) => row[c] ?? COLUMN_DEFAULTS[c] ?? null));
      }
    }
    // Older backups (before shared_pot existed) still have plant.shared_pot ids: create rows for them.
    await db.execAsync(
      `INSERT OR IGNORE INTO shared_pot (id, name, created_at, updated_at)
       SELECT shared_pot, NULL, MIN(created_at), MAX(updated_at)
       FROM plant
       WHERE shared_pot IS NOT NULL
       GROUP BY shared_pot`,
    );
  });
}

export type BackupSummary = { plants: number; entries: number; photos: number };

export function summarize(backup: BackupHeader): BackupSummary {
  const potPhotos = backup.tables.shared_pot.filter((p) => p.photo_file != null).length;
  return {
    plants: backup.tables.plant.length,
    entries: backup.tables.entry.length,
    photos: backup.tables.photo.length + potPhotos,
  };
}

/** Permanently deletes every plant, room, entry and setting. VACUUM leaves nothing behind on disk. */
export async function eraseAllData(db: SQLiteDatabase): Promise<void> {
  await transaction(db, async () => {
    await db.execAsync(
      'DELETE FROM photo WHERE 1; DELETE FROM entry WHERE 1; DELETE FROM schedule WHERE 1; DELETE FROM plant WHERE 1; DELETE FROM shared_pot WHERE 1; DELETE FROM room WHERE 1; DELETE FROM wish WHERE 1; DELETE FROM setting WHERE 1;',
    );
  });
  // Reclaims the space; if it can't run right now, the data is already gone anyway.
  await db.execAsync('VACUUM').catch(() => {});
}
