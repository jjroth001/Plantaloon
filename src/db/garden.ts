import type { SQLiteDatabase } from 'expo-sqlite';

import type { LightTier, PropagationId } from '@/catalog/types';
import type { IconName } from '@/components/icons/icon';

import { LIGHT_TIERS } from '@/lib/light';
import { entryTypeFor, kindOf, taskForEntry } from '@/lib/tasks';

import { newId } from './ids';
import { ARCHIVE_REASON, HEALTH, POT_MATERIAL, ROOM_ICONS } from './types';
import { transaction } from './transaction';
import type {
  ArchiveReason,
  Entry,
  EntryType,
  HealthStatus,
  Photo,
  Plant,
  PotMaterial,
  PotSize,
  PropStage,
  Room,
  RoomHumidity,
  RoomWarmth,
  Schedule,
  SharedPot,
  Task,
} from './types';

// --- Row mapping ------------------------------------------------------------

type RoomRow = {
  id: string;
  name: string;
  icon: string;
  light_tier: string | null;
  light_lux: number | null;
  grow_light: number;
  humidity: string | null;
  warmth: string | null;
  draught: number;
  outdoor: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
};

type PlantRow = {
  id: string;
  room_id: string;
  nickname: string | null;
  species_id: string | null;
  group_id: string;
  pot_size: string;
  pot_drainage: number;
  pot_material: string;
  pot_diameter_cm: number | null;
  shared_pot: string | null;
  cold_dismissed_at: number | null;
  in_ground: number | null;
  spot_light_tier: string | null;
  spot_light_lux: number | null;
  spot_grow_light: number | null;
  spot_draught: number | null;
  near_heater: number | null;
  archived_at: number | null;
  archive_reason: string | null;
  archive_note: string | null;
  cover_photo_id: string | null;
  acquired_on: string | null;
  notes: string | null;
  parent_id: string | null;
  prop_stage: string | null;
  prop_method: string | null;
  created_at: number;
  updated_at: number;
};

type SharedPotRow = {
  id: string;
  name: string | null;
  photo_file: string | null;
  photo_width: number | null;
  photo_height: number | null;
  created_at: number;
  updated_at: number;
};

type ScheduleRow = {
  plant_id: string;
  task: string;
  label: string | null;
  interval_days: number;
  enabled: number;
  hint_dismissed_at: number | null;
  started_at: number | null;
};

type EntryRow = {
  id: string;
  plant_id: string;
  type: string;
  at: number;
  note: string | null;
  data: string;
  created_at: number;
  updated_at: number;
};

type PhotoRow = {
  id: string;
  entry_id: string;
  plant_id: string;
  file: string;
  width: number;
  height: number;
  taken_at: number;
};

/** A stored choice, if it's one of `allowed` (a restored backup could hold anything). */
function oneOf<T extends string, F>(value: unknown, allowed: readonly T[], fallback: F): T | F {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

const toRoom = (r: RoomRow): Room => ({
  id: r.id,
  name: r.name,
  icon: oneOf(r.icon, ROOM_ICONS, 'house'),
  lightTier: oneOf(r.light_tier, LIGHT_TIERS, null),
  lightLux: r.light_lux,
  growLight: r.grow_light === 1,
  humidity: oneOf(r.humidity, ['dry', 'normal', 'humid'] as const, null),
  warmth: oneOf(r.warmth, ['cool', 'normal', 'warm'] as const, null),
  draught: r.draught === 1,
  outdoor: r.outdoor === 1,
  sortOrder: r.sort_order,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toPlant = (r: PlantRow): Plant => ({
  id: r.id,
  roomId: r.room_id,
  nickname: r.nickname,
  speciesId: r.species_id,
  groupId: r.group_id,
  potSize: oneOf(r.pot_size, ['s', 'm', 'l'] as const, 'm'),
  potDrainage: r.pot_drainage === 1,
  potMaterial: oneOf(r.pot_material, Object.keys(POT_MATERIAL) as PotMaterial[], 'plastic'),
  potDiameterCm: r.pot_diameter_cm,
  sharedPot: r.shared_pot,
  coldDismissedAt: r.cold_dismissed_at ?? null,
  inGround: r.in_ground === 1,
  spotLight: oneOf(r.spot_light_tier, LIGHT_TIERS, null),
  spotLux: r.spot_light_lux,
  spotGrowLight: r.spot_grow_light == null ? null : r.spot_grow_light === 1,
  spotDraught: r.spot_draught == null ? null : r.spot_draught === 1,
  nearHeater: r.near_heater === 1,
  archivedAt: r.archived_at ?? null,
  archiveReason: oneOf(r.archive_reason, Object.keys(ARCHIVE_REASON) as ArchiveReason[], null),
  archiveNote: r.archive_note ?? null,
  coverPhotoId: r.cover_photo_id,
  acquiredOn: r.acquired_on,
  notes: r.notes,
  parentId: r.parent_id,
  propStage: r.prop_stage as PropStage | null,
  propMethod: r.prop_method as PropagationId | null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toSharedPot = (r: SharedPotRow): SharedPot => ({
  id: r.id,
  name: r.name,
  photoFile: r.photo_file,
  photoWidth: r.photo_width,
  photoHeight: r.photo_height,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toSchedule = (r: ScheduleRow): Schedule => ({
  plantId: r.plant_id,
  task: r.task as Task,
  label: r.label,
  intervalDays: r.interval_days,
  enabled: r.enabled === 1,
  hintDismissedAt: r.hint_dismissed_at,
  startedAt: r.started_at,
});

function parseData(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

const toEntry = (r: EntryRow): Entry => ({
  id: r.id,
  plantId: r.plant_id,
  type: r.type as EntryType,
  at: r.at,
  note: r.note,
  data: parseData(r.data),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toPhoto = (r: PhotoRow): Photo => ({
  id: r.id,
  entryId: r.entry_id,
  plantId: r.plant_id,
  file: r.file,
  width: r.width,
  height: r.height,
  takenAt: r.taken_at,
});

// --- Rooms ------------------------------------------------------------------

export async function listRooms(db: SQLiteDatabase): Promise<Room[]> {
  const rows = await db.getAllAsync<RoomRow>('SELECT * FROM room ORDER BY sort_order, created_at');
  return rows.map(toRoom);
}

export async function getRoom(db: SQLiteDatabase, id: string): Promise<Room | null> {
  const row = await db.getFirstAsync<RoomRow>('SELECT * FROM room WHERE id = ?', id);
  return row ? toRoom(row) : null;
}

export type RoomInput = {
  name: string;
  icon: IconName;
  lightTier?: LightTier | null;
  growLight?: boolean;
  humidity?: RoomHumidity | null;
  warmth?: RoomWarmth | null;
  draught?: boolean;
  outdoor?: boolean;
};

export async function createRoom(
  db: SQLiteDatabase,
  input: RoomInput,
  now = Date.now(),
): Promise<string> {
  const id = newId();
  const max = await db.getFirstAsync<{ n: number | null }>('SELECT MAX(sort_order) AS n FROM room');
  await db.runAsync(
    `INSERT INTO room (id, name, icon, light_tier, light_lux, grow_light, humidity, warmth, draught,
       outdoor, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.name.trim(),
    input.icon,
    input.lightTier ?? null,
    input.growLight ? 1 : 0,
    input.humidity ?? null,
    input.warmth ?? null,
    input.draught ? 1 : 0,
    input.outdoor ? 1 : 0,
    (max?.n ?? -1) + 1,
    now,
    now,
  );
  return id;
}

export async function updateRoom(
  db: SQLiteDatabase,
  id: string,
  input: RoomInput,
  now = Date.now(),
): Promise<void> {
  await db.runAsync(
    `UPDATE room SET name = ?, icon = ?, light_tier = ?, grow_light = ?, humidity = ?, warmth = ?,
       draught = ?, outdoor = ?, updated_at = ? WHERE id = ?`,
    input.name.trim(),
    input.icon,
    input.lightTier ?? null,
    input.growLight ? 1 : 0,
    input.humidity ?? null,
    input.warmth ?? null,
    input.draught ? 1 : 0,
    input.outdoor ? 1 : 0,
    now,
    id,
  );
}

/** Saves a light meter reading as one plant's own light (and its pot-mates', same spot). */
export async function setPlantLight(
  db: SQLiteDatabase,
  plantId: string,
  tier: LightTier,
  lux: number,
  now = Date.now(),
): Promise<void> {
  const ids = await potMates(db, plantId);
  await db.runAsync(
    `UPDATE plant SET spot_light_tier = ?, spot_light_lux = ?, updated_at = ?
     WHERE id IN (${ids.map(() => '?').join(',')})`,
    tier,
    Math.round(lux),
    now,
    ...ids,
  );
}

/** Saves a light meter reading as the room's light. */
export async function setRoomLight(
  db: SQLiteDatabase,
  id: string,
  tier: LightTier,
  lux: number,
  now = Date.now(),
): Promise<void> {
  await db.runAsync(
    'UPDATE room SET light_tier = ?, light_lux = ?, updated_at = ? WHERE id = ?',
    tier,
    Math.round(lux),
    now,
    id,
  );
}

export async function moveRoom(db: SQLiteDatabase, id: string, direction: -1 | 1): Promise<void> {
  const rooms = await listRooms(db);
  const i = rooms.findIndex((r) => r.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= rooms.length) return;
  [rooms[i], rooms[j]] = [rooms[j], rooms[i]];
  await transaction(db, async () => {
    for (let k = 0; k < rooms.length; k++) {
      await db.runAsync('UPDATE room SET sort_order = ? WHERE id = ?', k, rooms[k].id);
    }
  });
}

/** Deletes a room, first moving its plants to `moveTo` (required if it has any). */
export async function deleteRoom(
  db: SQLiteDatabase,
  id: string,
  moveTo: string | null,
  now = Date.now(),
): Promise<void> {
  await transaction(db, async () => {
    // Archived plants have to live somewhere too: the first other room.
    const target =
      moveTo ??
      (
        await db.getFirstAsync<{ id: string }>(
          'SELECT id FROM room WHERE id != ? ORDER BY sort_order LIMIT 1',
          id,
        )
      )?.id;
    if (target) {
      await db.runAsync(
        'UPDATE plant SET room_id = ?, updated_at = ? WHERE room_id = ?',
        target,
        now,
        id,
      );
    }
    await db.runAsync('DELETE FROM room WHERE id = ?', id);
  });
}

// --- Plants -----------------------------------------------------------------

export async function getPlant(db: SQLiteDatabase, id: string): Promise<Plant | null> {
  const row = await db.getFirstAsync<PlantRow>('SELECT * FROM plant WHERE id = ?', id);
  return row ? toPlant(row) : null;
}

/** Plants still growing (not in the archive). */
export async function listPlants(db: SQLiteDatabase): Promise<Plant[]> {
  const rows = await db.getAllAsync<PlantRow>(
    'SELECT * FROM plant WHERE archived_at IS NULL ORDER BY created_at',
  );
  return rows.map(toPlant);
}

export type NewPlant = {
  roomId: string;
  nickname: string | null;
  speciesId: string | null;
  groupId: string;
  potSize: PotSize;
  potDrainage: boolean;
  potMaterial?: PotMaterial;
  potDiameterCm?: number | null;
  inGround?: boolean;
  water: { intervalDays: number; enabled: boolean };
  fertilize: { intervalDays: number; enabled: boolean };
  /** More reminders (mist, turn, custom…). */
  extraTasks?: { task: Task; label: string | null; intervalDays: number }[];
  /** When it was last watered, if known (local YYYY-MM-DD); logged as a journal entry. */
  lastWatered: string | null;
  /** For a new cutting: the plant it came from, and how it's being rooted. */
  cutting?: { parentId: string; method: PropagationId };
};

export async function createPlant(
  db: SQLiteDatabase,
  input: NewPlant,
  now = Date.now(),
): Promise<string> {
  const id = newId();
  await transaction(db, async () => {
    await db.runAsync(
      `INSERT INTO plant (id, room_id, nickname, species_id, group_id, pot_size, pot_drainage,
         pot_material, pot_diameter_cm, in_ground, cover_photo_id, acquired_on, notes, parent_id,
         prop_stage, prop_method, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?)`,
      id,
      input.roomId,
      input.nickname?.trim() || null,
      input.speciesId,
      input.groupId,
      input.potSize,
      input.potDrainage ? 1 : 0,
      input.potMaterial ?? 'plastic',
      input.potDiameterCm ?? null,
      input.inGround ? 1 : 0,
      input.cutting?.parentId ?? null,
      input.cutting ? 'rooting' : null,
      input.cutting?.method ?? null,
      now,
      now,
    );
    const schedules = [
      { task: 'water' as Task, label: null, ...input.water },
      { task: 'fertilize' as Task, label: null, ...input.fertilize },
      ...(input.extraTasks ?? []).map((t) => ({ ...t, enabled: true })),
    ];
    for (const s of schedules) {
      await db.runAsync(
        `INSERT INTO schedule (plant_id, task, label, interval_days, enabled, hint_dismissed_at,
           updated_at, started_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        id,
        s.task,
        s.label?.trim() || null,
        Math.max(1, Math.round(s.intervalDays)),
        s.enabled ? 1 : 0,
        now,
        now,
      );
    }
    if (input.cutting) {
      await insertEntry(
        db,
        {
          plantId: id,
          type: 'propagation',
          at: now,
          note: null,
          data: { stage: 'started', method: input.cutting.method },
        },
        now,
      );
    }
    if (input.lastWatered) {
      const [y, m, d] = input.lastWatered.split('-').map(Number);
      const at = Math.min(now, new Date(y, m - 1, d, 12).getTime());
      await insertEntry(db, { plantId: id, type: 'water', at, note: null, data: {} }, now);
    }
  });
  return id;
}

export type PlantPatch = Partial<
  Pick<
    Plant,
    | 'roomId'
    | 'nickname'
    | 'speciesId'
    | 'groupId'
    | 'potSize'
    | 'potDrainage'
    | 'potMaterial'
    | 'potDiameterCm'
    | 'inGround'
    | 'coldDismissedAt'
    | 'spotLight'
    | 'spotLux'
    | 'spotGrowLight'
    | 'spotDraught'
    | 'nearHeater'
    | 'propStage'
    | 'acquiredOn'
    | 'notes'
    | 'coverPhotoId'
  >
>;

const PLANT_COLUMNS: Record<keyof PlantPatch, string> = {
  roomId: 'room_id',
  nickname: 'nickname',
  speciesId: 'species_id',
  groupId: 'group_id',
  potSize: 'pot_size',
  potDrainage: 'pot_drainage',
  potMaterial: 'pot_material',
  potDiameterCm: 'pot_diameter_cm',
  inGround: 'in_ground',
  coldDismissedAt: 'cold_dismissed_at',
  spotLight: 'spot_light_tier',
  spotLux: 'spot_light_lux',
  spotGrowLight: 'spot_grow_light',
  spotDraught: 'spot_draught',
  nearHeater: 'near_heater',
  propStage: 'prop_stage',
  acquiredOn: 'acquired_on',
  notes: 'notes',
  coverPhotoId: 'cover_photo_id',
};

export async function updatePlant(
  db: SQLiteDatabase,
  id: string,
  patch: PlantPatch,
  now = Date.now(),
): Promise<void> {
  const keys = Object.keys(patch) as (keyof PlantPatch)[];
  if (keys.length === 0) return;
  const values = keys.map((k) => {
    const v = patch[k];
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') return v.trim() || null;
    return v ?? null;
  });
  await db.runAsync(
    `UPDATE plant SET ${keys.map((k) => `${PLANT_COLUMNS[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ...values,
    now,
    id,
  );
}

/** Deletes a plant and its journal. Returns its photo files, for the caller to delete. */
export async function deletePlant(db: SQLiteDatabase, id: string): Promise<string[]> {
  const photos = await db.getAllAsync<{ file: string }>(
    'SELECT file FROM photo WHERE plant_id = ?',
    id,
  );
  const pot = await db.getFirstAsync<{ shared_pot: string | null }>(
    'SELECT shared_pot FROM plant WHERE id = ?',
    id,
  );
  const deletedFiles = photos.map((p) => p.file);
  await transaction(db, async () => {
    await db.runAsync('UPDATE plant SET parent_id = NULL WHERE parent_id = ?', id);
    await db.runAsync('DELETE FROM plant WHERE id = ?', id);
    if (pot?.shared_pot) {
      const potPhoto = await dissolvePotIfSingle(db, pot.shared_pot);
      if (potPhoto) deletedFiles.push(potPhoto);
    }
  });
  return deletedFiles;
}

// --- Schedules --------------------------------------------------------------

export async function getSchedules(db: SQLiteDatabase, plantId: string): Promise<Schedule[]> {
  const rows = await db.getAllAsync<ScheduleRow>(
    "SELECT * FROM schedule WHERE plant_id = ? ORDER BY task = 'water' DESC, task = 'fertilize' DESC, task",
    plantId,
  );
  return rows.map(toSchedule);
}

export async function setSchedule(
  db: SQLiteDatabase,
  plantId: string,
  task: Task,
  input: { intervalDays: number; enabled: boolean; label?: string | null },
  now = Date.now(),
): Promise<void> {
  // Watering and feeding are the same soil for every plant in a shared pot.
  for (const id of SHARED_TASKS.has(task) ? await potMates(db, plantId) : [plantId]) {
    await writeSchedule(db, id, task, input, now);
  }
}

async function writeSchedule(
  db: SQLiteDatabase,
  plantId: string,
  task: Task,
  input: { intervalDays: number; enabled: boolean; label?: string | null },
  now: number,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO schedule (plant_id, task, label, interval_days, enabled, hint_dismissed_at,
       updated_at, started_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT (plant_id, task) DO UPDATE SET label = excluded.label,
       interval_days = excluded.interval_days, enabled = excluded.enabled,
       updated_at = excluded.updated_at,
       -- Turning a reminder back on starts it afresh, so it isn't instantly overdue.
       started_at = CASE WHEN schedule.enabled = 0 AND excluded.enabled = 1
         THEN excluded.started_at ELSE schedule.started_at END`,
    plantId,
    task,
    input.label?.trim() || null,
    Math.max(1, Math.round(input.intervalDays)),
    input.enabled ? 1 : 0,
    now,
    now,
  );
}

/** Removes an extra reminder (watering and feeding are switched off instead). */
export async function removeSchedule(
  db: SQLiteDatabase,
  plantId: string,
  task: Task,
): Promise<void> {
  await db.runAsync('DELETE FROM schedule WHERE plant_id = ? AND task = ?', plantId, task);
}

/** A new key for a task the user names themselves. */
export function newCustomTask(): Task {
  return `custom-${newId().slice(0, 8)}`;
}

export async function dismissIntervalHint(
  db: SQLiteDatabase,
  plantId: string,
  task: Task,
  now = Date.now(),
): Promise<void> {
  for (const id of SHARED_TASKS.has(task) ? await potMates(db, plantId) : [plantId]) {
    await db.runAsync(
      'UPDATE schedule SET hint_dismissed_at = ? WHERE plant_id = ? AND task = ?',
      now,
      id,
      task,
    );
  }
}

// --- Archive ----------------------------------------------------------------

/** Plants in the archive, most recently archived first. */
export async function listArchived(db: SQLiteDatabase): Promise<Plant[]> {
  const rows = await db.getAllAsync<PlantRow>(
    'SELECT * FROM plant WHERE archived_at IS NOT NULL ORDER BY archived_at DESC',
  );
  return rows.map(toPlant);
}

/**
 * Moves a plant to the archive: no more reminders, but its journal and photos stay. It leaves
 * any shared pot. Returns any orphaned shared-pot photo files to delete.
 */
export async function archivePlant(
  db: SQLiteDatabase,
  id: string,
  input: { reason: ArchiveReason; note: string | null },
  now = Date.now(),
): Promise<string[]> {
  const deletedFiles: string[] = [];
  await transaction(db, async () => {
    const row = await db.getFirstAsync<{ shared_pot: string | null }>(
      'SELECT shared_pot FROM plant WHERE id = ?',
      id,
    );
    await db.runAsync(
      `UPDATE plant SET archived_at = ?, archive_reason = ?, archive_note = ?, shared_pot = NULL,
         updated_at = ? WHERE id = ?`,
      now,
      input.reason,
      input.note?.trim() || null,
      now,
      id,
    );
    if (row?.shared_pot) {
      const potPhoto = await dissolvePotIfSingle(db, row.shared_pot);
      if (potPhoto) deletedFiles.push(potPhoto);
    }
  });
  return deletedFiles;
}

/**
 * Brings a plant back from the archive with the reminders it had. They start again from
 * today, so care that came due while it was away doesn't show as weeks late: watering is
 * checked on the day it returns, and everything else waits one interval.
 */
export async function restorePlant(db: SQLiteDatabase, id: string, now = Date.now()) {
  await transaction(db, async () => {
    const result = await db.runAsync(
      `UPDATE plant SET archived_at = NULL, archive_reason = NULL, archive_note = NULL,
         updated_at = ? WHERE id = ? AND archived_at IS NOT NULL`,
      now,
      id,
    );
    // Not in the archive (a second tap): its reminders are left alone.
    if (result.changes === 0) return;
    await db.runAsync(
      'UPDATE schedule SET started_at = ?, updated_at = ? WHERE plant_id = ?',
      now,
      now,
      id,
    );
  });
}

// --- Shared pots ------------------------------------------------------------

/** Tasks that are really about the pot's soil, so shared pots do them together. */
const SHARED_TASKS = new Set<Task>(['water', 'fertilize']);

export async function listSharedPots(db: SQLiteDatabase): Promise<SharedPot[]> {
  const rows = await db.getAllAsync<SharedPotRow>('SELECT * FROM shared_pot ORDER BY created_at');
  return rows.map(toSharedPot);
}

export async function getSharedPot(db: SQLiteDatabase, id: string): Promise<SharedPot | null> {
  const row = await db.getFirstAsync<SharedPotRow>('SELECT * FROM shared_pot WHERE id = ?', id);
  return row ? toSharedPot(row) : null;
}

/**
 * Updates a shared pot's name and/or photo. Returns the previous photo file name if it was
 * replaced or removed, for the caller to delete from disk.
 */
export async function updateSharedPot(
  db: SQLiteDatabase,
  id: string,
  patch: {
    name?: string | null;
    photo?: { file: string; width: number; height: number } | null;
  },
  now = Date.now(),
): Promise<string | null> {
  let oldPhoto: string | null = null;
  await transaction(db, async () => {
    await db.runAsync(
      'INSERT OR IGNORE INTO shared_pot (id, name, created_at, updated_at) VALUES (?, NULL, ?, ?)',
      id,
      now,
      now,
    );
    if (patch.photo !== undefined) {
      const prev = await db.getFirstAsync<{ photo_file: string | null }>(
        'SELECT photo_file FROM shared_pot WHERE id = ?',
        id,
      );
      if (prev?.photo_file && prev.photo_file !== patch.photo?.file) {
        oldPhoto = prev.photo_file;
      }
      await db.runAsync(
        `UPDATE shared_pot SET photo_file = ?, photo_width = ?, photo_height = ?, updated_at = ?
         WHERE id = ?`,
        patch.photo?.file ?? null,
        patch.photo?.width ?? null,
        patch.photo?.height ?? null,
        now,
        id,
      );
    }
    if (patch.name !== undefined) {
      await db.runAsync(
        'UPDATE shared_pot SET name = ?, updated_at = ? WHERE id = ?',
        patch.name?.trim() || null,
        now,
        id,
      );
    }
  });
  return oldPhoto;
}

/**
 * If a shared pot now has fewer than two plants, unlink any lone survivor and delete the pot
 * row. Returns the pot's photo file name if one was deleted.
 */
async function dissolvePotIfSingle(db: SQLiteDatabase, potId: string): Promise<string | null> {
  const left = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM plant WHERE shared_pot = ?',
    potId,
  );
  if (left.length > 1) return null;
  if (left.length === 1) {
    await db.runAsync('UPDATE plant SET shared_pot = NULL WHERE id = ?', left[0].id);
  }
  const pot = await db.getFirstAsync<{ photo_file: string | null }>(
    'SELECT photo_file FROM shared_pot WHERE id = ?',
    potId,
  );
  await db.runAsync('DELETE FROM shared_pot WHERE id = ?', potId);
  return pot?.photo_file ?? null;
}

export type ColdDismissalSnapshot = { plantId: string; coldDismissedAt: number | null };

/**
 * Marks the "bring inside" cold alert as completed for these plants (and their pot-mates).
 * Returns the previous values so Undo can restore them.
 */
export async function dismissColdWarning(
  db: SQLiteDatabase,
  plantIds: readonly string[],
  at = Date.now(),
): Promise<ColdDismissalSnapshot[]> {
  const all = new Set<string>();
  for (const id of plantIds) for (const mate of await potMates(db, id)) all.add(mate);
  const ids = [...all];
  if (ids.length === 0) return [];
  const marks = ids.map(() => '?').join(',');
  const rows = await db.getAllAsync<{ id: string; cold_dismissed_at: number | null }>(
    `SELECT id, cold_dismissed_at FROM plant WHERE id IN (${marks})`,
    ...ids,
  );
  await db.runAsync(
    `UPDATE plant SET cold_dismissed_at = ?, updated_at = ? WHERE id IN (${marks})`,
    at,
    at,
    ...ids,
  );
  return rows.map((r) => ({ plantId: r.id, coldDismissedAt: r.cold_dismissed_at }));
}

/** Undoes a cold-alert completion by restoring each plant's previous `coldDismissedAt`. */
export async function restoreColdWarning(
  db: SQLiteDatabase,
  previous: readonly ColdDismissalSnapshot[],
  now = Date.now(),
): Promise<void> {
  if (previous.length === 0) return;
  await transaction(db, async () => {
    for (const item of previous) {
      await db.runAsync(
        'UPDATE plant SET cold_dismissed_at = ?, updated_at = ? WHERE id = ?',
        item.coldDismissedAt,
        now,
        item.plantId,
      );
    }
  });
}

/** Every plant in the same pot as this one (itself included). */
export async function potMates(db: SQLiteDatabase, plantId: string): Promise<string[]> {
  const row = await db.getFirstAsync<{ shared_pot: string | null }>(
    'SELECT shared_pot FROM plant WHERE id = ?',
    plantId,
  );
  if (!row?.shared_pot) return [plantId];
  const rows = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM plant WHERE shared_pot = ? ORDER BY created_at',
    row.shared_pot,
  );
  return rows.map((r) => r.id);
}

/** Expands plant ids to whole pots for watering and feeding. */
async function withPotMates(db: SQLiteDatabase, plantIds: readonly string[], task: Task) {
  if (!SHARED_TASKS.has(task)) return [...plantIds];
  const all = new Set<string>();
  for (const id of plantIds) for (const mate of await potMates(db, id)) all.add(mate);
  return [...all];
}

/**
 * It's one pot: its room, spot, size, material and drainage are the same for every plant in it.
 * Copies this plant's to its pot-mates.
 */
const SPOT_COLUMNS = [
  'spot_light_tier',
  'spot_light_lux',
  'spot_grow_light',
  'spot_draught',
  'near_heater',
];

/** A new plant joining a pot takes the spot its pot-mates already have. */
export async function adoptSpot(
  db: SQLiteDatabase,
  plantId: string,
  fromId: string,
  now = Date.now(),
): Promise<void> {
  await db.runAsync(
    `UPDATE plant SET (${SPOT_COLUMNS.join(', ')}, updated_at) =
       (SELECT ${SPOT_COLUMNS.join(', ')}, ? FROM plant WHERE id = ?)
     WHERE id = ?`,
    now,
    fromId,
    plantId,
  );
}

const POT_COLUMNS = [
  'room_id',
  'pot_size',
  'pot_diameter_cm',
  'pot_material',
  'pot_drainage',
  ...SPOT_COLUMNS,
];

export async function syncPotDetails(
  db: SQLiteDatabase,
  plantId: string,
  now = Date.now(),
): Promise<void> {
  const mates = (await potMates(db, plantId)).filter((id) => id !== plantId);
  if (mates.length === 0) return;
  await db.runAsync(
    `UPDATE plant SET (${POT_COLUMNS.join(', ')}, updated_at) =
       (SELECT ${POT_COLUMNS.join(', ')}, ? FROM plant WHERE id = ?)
     WHERE id IN (${mates.map(() => '?').join(',')})`,
    now,
    plantId,
    ...mates,
  );
}

/**
 * Puts a plant in a pot with `mateIds` (or on its own when empty). Keeps an existing shared pot's
 * name and photo when members are added or removed. Pots left with a single plant stop being
 * shared. The pot's watering and feeding are lined up: the shortest interval among them wins
 * (the thirstiest plant sets the pace), on if any had it on. Returns any orphaned pot photo files.
 */
export async function setPotMates(
  db: SQLiteDatabase,
  plantId: string,
  mateIds: readonly string[],
  now = Date.now(),
  options?: { name?: string | null },
): Promise<string[]> {
  const deletedFiles: string[] = [];
  await transaction(db, async () => {
    const members = [plantId, ...mateIds.filter((id) => id !== plantId)];
    const affected = new Set<string>();
    const existingByPlant = new Map<string, string>();
    for (const id of members) {
      const row = await db.getFirstAsync<{ shared_pot: string | null }>(
        'SELECT shared_pot FROM plant WHERE id = ?',
        id,
      );
      if (row?.shared_pot) {
        affected.add(row.shared_pot);
        existingByPlant.set(id, row.shared_pot);
      }
    }
    // Everyone involved leaves their old pots first.
    await db.runAsync(
      `UPDATE plant SET shared_pot = NULL, updated_at = ? WHERE id IN (${members.map(() => '?').join(',')})`,
      now,
      ...members,
    );
    if (members.length > 1) {
      // Reuse the plant's existing pot (or the first mate's existing pot) so its name & photo stay.
      const ownPot = existingByPlant.get(plantId) ?? null;
      let pot = ownPot;
      if (!pot) {
        for (const id of members) {
          const existing = existingByPlant.get(id);
          if (existing) {
            pot = existing;
            break;
          }
        }
      }
      // If we're reusing `plantId`'s pot, anyone previously in it who was unchecked leaves it.
      if (ownPot) {
        await db.runAsync(
          `UPDATE plant SET shared_pot = NULL, updated_at = ?
           WHERE shared_pot = ? AND id NOT IN (${members.map(() => '?').join(',')})`,
          now,
          ownPot,
          ...members,
        );
      }
      pot ??= newId();
      await db.runAsync(
        'INSERT OR IGNORE INTO shared_pot (id, name, created_at, updated_at) VALUES (?, NULL, ?, ?)',
        pot,
        now,
        now,
      );
      if (options?.name !== undefined) {
        await db.runAsync(
          'UPDATE shared_pot SET name = ?, updated_at = ? WHERE id = ?',
          options.name?.trim() || null,
          now,
          pot,
        );
      }
      await db.runAsync(
        `UPDATE plant SET shared_pot = ?, updated_at = ? WHERE id IN (${members.map(() => '?').join(',')})`,
        pot,
        now,
        ...members,
      );
      for (const task of SHARED_TASKS) {
        const rows = await db.getAllAsync<{ interval_days: number; enabled: number }>(
          `SELECT interval_days, enabled FROM schedule
           WHERE task = ? AND plant_id IN (${members.map(() => '?').join(',')})`,
          task,
          ...members,
        );
        if (rows.length === 0) continue;
        const on = rows.filter((r) => r.enabled === 1);
        const interval = Math.min(...(on.length ? on : rows).map((r) => r.interval_days));
        for (const id of members) {
          await writeSchedule(
            db,
            id,
            task,
            { intervalDays: interval, enabled: on.length > 0 },
            now,
          );
        }
      }
    }
    // A pot someone left with only one (or zero) plants in it is no longer shared.
    for (const oldPot of affected) {
      const potPhoto = await dissolvePotIfSingle(db, oldPot);
      if (potPhoto) deletedFiles.push(potPhoto);
    }
  });
  return deletedFiles;
}

// --- Journal ----------------------------------------------------------------

export type NewEntry = {
  plantId: string;
  type: EntryType;
  at: number;
  note: string | null;
  data: Record<string, unknown>;
};

async function insertEntry(db: SQLiteDatabase, e: NewEntry, now: number): Promise<string> {
  const id = newId();
  await db.runAsync(
    `INSERT INTO entry (id, plant_id, type, at, note, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    e.plantId,
    e.type,
    e.at,
    e.note?.trim() || null,
    JSON.stringify(e.data),
    now,
    now,
  );
  return id;
}

export async function addEntry(db: SQLiteDatabase, e: NewEntry, now = Date.now()): Promise<string> {
  return insertEntry(db, e, now);
}

/** Ticks a task off for several plants at once. Returns the new entry ids (for Undo). */
export async function completeTask(
  db: SQLiteDatabase,
  plantIds: readonly string[],
  task: Task,
  at = Date.now(),
  label: string | null = null,
): Promise<string[]> {
  const ids: string[] = [];
  const everyone = await withPotMates(db, plantIds, task);
  await transaction(db, async () => {
    for (const plantId of everyone) {
      const data = kindOf(task) === 'custom' ? { task, label } : {};
      ids.push(
        await insertEntry(db, { plantId, type: entryTypeFor(task), at, note: null, data }, at),
      );
    }
  });
  return ids;
}

/** "Not yet": the soil is still moist, so check again in `days` days. */
export async function skipTask(
  db: SQLiteDatabase,
  plantId: string,
  task: Task,
  days: number,
  at = Date.now(),
  label: string | null = null,
): Promise<string[]> {
  const data = label ? { task, days, label } : { task, days };
  const ids: string[] = [];
  const everyone = await withPotMates(db, [plantId], task);
  await transaction(db, async () => {
    for (const id of everyone) {
      ids.push(await insertEntry(db, { plantId: id, type: 'skip', at, note: null, data }, at));
    }
  });
  return ids;
}

/** Records how the plant is doing; the latest one shows on its page. */
export async function setHealth(
  db: SQLiteDatabase,
  plantId: string,
  status: HealthStatus,
  at = Date.now(),
): Promise<string> {
  return insertEntry(db, { plantId, type: 'health', at, note: null, data: { status } }, at);
}

/**
 * Pots up a cutting: it becomes an ordinary plant in a small plastic pot with normal watering
 * and feeding, and loses its cutting-only reminders. Does nothing if it isn't a cutting any more.
 */
export async function potUpCutting(
  db: SQLiteDatabase,
  plantId: string,
  care: { waterDays: number; feedDays: number | null; dropTasks: Task[] },
  at = Date.now(),
): Promise<void> {
  await transaction(db, async () => {
    const result = await db.runAsync(
      `UPDATE plant SET prop_stage = NULL, pot_material = 'plastic', pot_drainage = 1,
         pot_size = 's', updated_at = ? WHERE id = ? AND prop_stage IS NOT NULL`,
      at,
      plantId,
    );
    if (result.changes === 0) return;
    await insertEntry(
      db,
      { plantId, type: 'propagation', at, note: null, data: { stage: 'potted' } },
      at,
    );
    for (const task of care.dropTasks) {
      await db.runAsync('DELETE FROM schedule WHERE plant_id = ? AND task = ?', plantId, task);
    }
    for (const [task, days, enabled] of [
      ['water', care.waterDays, true],
      ['fertilize', care.feedDays ?? 30, care.feedDays != null],
    ] as const) {
      await db.runAsync(
        `INSERT INTO schedule (plant_id, task, label, interval_days, enabled, hint_dismissed_at,
           updated_at, started_at)
         VALUES (?, ?, NULL, ?, ?, NULL, ?, ?)
         ON CONFLICT (plant_id, task) DO UPDATE SET interval_days = excluded.interval_days,
           enabled = excluded.enabled, updated_at = excluded.updated_at,
           started_at = excluded.started_at`,
        plantId,
        task,
        Math.max(1, Math.round(days)),
        enabled ? 1 : 0,
        at,
        at,
      );
    }
  });
}

/** Moves a cutting on: rooted, or potted up (it becomes an ordinary plant). */
export async function advanceCutting(
  db: SQLiteDatabase,
  plantId: string,
  stage: 'rooted' | 'potted',
  at = Date.now(),
): Promise<void> {
  await transaction(db, async () => {
    // Only from the stage before, so a double tap can't log the step twice.
    const result = await db.runAsync(
      'UPDATE plant SET prop_stage = ?, updated_at = ? WHERE id = ? AND prop_stage = ?',
      stage === 'rooted' ? 'rooted' : null,
      at,
      plantId,
      stage === 'rooted' ? 'rooting' : 'rooted',
    );
    if (result.changes === 0) return;
    await insertEntry(db, { plantId, type: 'propagation', at, note: null, data: { stage } }, at);
  });
}

export async function getEntry(db: SQLiteDatabase, id: string): Promise<Entry | null> {
  const row = await db.getFirstAsync<EntryRow>('SELECT * FROM entry WHERE id = ?', id);
  return row ? toEntry(row) : null;
}

export async function updateEntry(
  db: SQLiteDatabase,
  id: string,
  input: { type: EntryType; at: number; note: string | null },
  now = Date.now(),
): Promise<void> {
  await db.runAsync(
    'UPDATE entry SET type = ?, at = ?, note = ?, updated_at = ? WHERE id = ?',
    input.type,
    input.at,
    input.note?.trim() || null,
    now,
    id,
  );
}

/** Deletes entries (and their photos). Returns the photo files, for the caller to delete. */
export async function deleteEntries(db: SQLiteDatabase, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const marks = ids.map(() => '?').join(',');
  const photos = await db.getAllAsync<{ id: string; file: string }>(
    `SELECT id, file FROM photo WHERE entry_id IN (${marks})`,
    ...ids,
  );
  await transaction(db, async () => {
    if (photos.length > 0) {
      const photoMarks = photos.map(() => '?').join(',');
      await db.runAsync(
        `UPDATE plant SET cover_photo_id = NULL WHERE cover_photo_id IN (${photoMarks})`,
        ...photos.map((p) => p.id),
      );
    }
    await db.runAsync(`DELETE FROM entry WHERE id IN (${marks})`, ...ids);
  });
  return photos.map((p) => p.file);
}

export type JournalItem = Entry & { photos: Photo[] };

/** A plant's journal, newest first, each entry with its photos. */
export async function listJournal(db: SQLiteDatabase, plantId: string): Promise<JournalItem[]> {
  const [entries, photos] = await Promise.all([
    db.getAllAsync<EntryRow>(
      'SELECT * FROM entry WHERE plant_id = ? ORDER BY at DESC, created_at DESC',
      plantId,
    ),
    db.getAllAsync<PhotoRow>('SELECT * FROM photo WHERE plant_id = ? ORDER BY taken_at', plantId),
  ]);
  const byEntry = new Map<string, Photo[]>();
  for (const row of photos) {
    const list = byEntry.get(row.entry_id) ?? [];
    list.push(toPhoto(row));
    byEntry.set(row.entry_id, list);
  }
  return entries.map((row) => ({ ...toEntry(row), photos: byEntry.get(row.id) ?? [] }));
}

// --- Photos -----------------------------------------------------------------

export async function listPhotos(db: SQLiteDatabase, plantId: string): Promise<Photo[]> {
  const rows = await db.getAllAsync<PhotoRow>(
    'SELECT * FROM photo WHERE plant_id = ? ORDER BY taken_at DESC',
    plantId,
  );
  return rows.map(toPhoto);
}

export async function getPhoto(db: SQLiteDatabase, id: string | null): Promise<Photo | null> {
  if (!id) return null;
  const row = await db.getFirstAsync<PhotoRow>('SELECT * FROM photo WHERE id = ?', id);
  return row ? toPhoto(row) : null;
}

/**
 * Adds a photo to a plant's journal: to an existing entry, or as a new "photo" entry with
 * an optional note. Returns the photo id.
 */
export async function addPhoto(
  db: SQLiteDatabase,
  input: {
    plantId: string;
    entryId?: string;
    file: string;
    width: number;
    height: number;
    takenAt: number;
    note?: string | null;
  },
  now = Date.now(),
): Promise<string> {
  const id = newId();
  await transaction(db, async () => {
    const entryId =
      input.entryId ??
      (await insertEntry(
        db,
        {
          plantId: input.plantId,
          type: 'photo',
          at: input.takenAt,
          note: input.note ?? null,
          data: {},
        },
        now,
      ));
    await db.runAsync(
      `INSERT INTO photo (id, entry_id, plant_id, file, width, height, taken_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      entryId,
      input.plantId,
      input.file,
      input.width,
      input.height,
      input.takenAt,
      now,
    );
  });
  return id;
}

/** Deletes one photo; an otherwise empty "photo" entry goes with it. Returns the file. */
export async function deletePhoto(db: SQLiteDatabase, id: string): Promise<string | null> {
  const photo = await getPhoto(db, id);
  if (!photo) return null;
  await transaction(db, async () => {
    await db.runAsync('UPDATE plant SET cover_photo_id = NULL WHERE cover_photo_id = ?', id);
    await db.runAsync('DELETE FROM photo WHERE id = ?', id);
    await db.runAsync(
      `DELETE FROM entry WHERE id = ? AND type = 'photo' AND note IS NULL
         AND NOT EXISTS (SELECT 1 FROM photo WHERE entry_id = ?)`,
      photo.entryId,
      photo.entryId,
    );
  });
  return photo.file;
}

/** The cover photo: the chosen one, else the newest. */
export async function coverPhotos(db: SQLiteDatabase): Promise<Map<string, Photo>> {
  const rows = await db.getAllAsync<PhotoRow & { cover: number }>(
    `SELECT photo.*, (plant.cover_photo_id = photo.id) AS cover FROM photo
     JOIN plant ON plant.id = photo.plant_id
     ORDER BY photo.plant_id, cover DESC, photo.taken_at DESC`,
  );
  const map = new Map<string, Photo>();
  for (const row of rows) if (!map.has(row.plant_id)) map.set(row.plant_id, toPhoto(row));
  return map;
}

// --- Everything the Today and Plants screens need, in one go ------------------

export type TaskHistory = {
  /** Last time the task was done (unix ms). */
  lastDoneAt: number | null;
  /** When that was written down (unix ms): the same moment, unless it was logged afterwards. */
  lastDoneLoggedAt: number | null;
  /** "Not yet"s since then, oldest first. */
  skips: { at: number; days: number }[];
};

export type Garden = {
  rooms: Room[];
  /** Plants still growing. */
  plants: Plant[];
  /** Plants in the archive, most recent first. */
  archived: Plant[];
  /** Shared pot metadata (name and optional photo), keyed by `sharedPot` id. */
  pots: Map<string, SharedPot>;
  schedules: Schedule[];
  /** Keyed by `${plantId}:${task}`. */
  history: Map<string, TaskHistory>;
  covers: Map<string, Photo>;
  /** Latest health status per plant, if ever set. */
  health: Map<string, HealthStatus>;
};

export const historyKey = (plantId: string, task: Task) => `${plantId}:${task}`;

export async function loadGarden(db: SQLiteDatabase): Promise<Garden> {
  const [rooms, plants, archived, potList, scheduleRows, doneRows, skipRows, covers, healthRows] =
    await Promise.all([
      listRooms(db),
      listPlants(db),
      listArchived(db),
      listSharedPots(db),
      db.getAllAsync<ScheduleRow>('SELECT * FROM schedule'),
      // With MAX(), SQLite takes the other columns from the row that holds the maximum.
      db.getAllAsync<{
        plant_id: string;
        type: string;
        data: string;
        at: number;
        created_at: number;
      }>(
        `SELECT plant_id, type, data, MAX(at) AS at, created_at FROM entry
       WHERE type IN ('water', 'fertilize', 'mist', 'rotate', 'clean', 'prune', 'repot')
       GROUP BY plant_id, type
       UNION ALL
       SELECT plant_id, type, data, MAX(at) AS at, created_at FROM entry WHERE type = 'custom'
       GROUP BY plant_id, CASE WHEN json_valid(data) THEN json_extract(data, '$.task') END`,
      ),
      db.getAllAsync<{ plant_id: string; at: number; data: string }>(
        "SELECT plant_id, at, data FROM entry WHERE type = 'skip' ORDER BY at",
      ),
      coverPhotos(db),
      db.getAllAsync<{ plant_id: string; data: string }>(
        "SELECT plant_id, data FROM entry WHERE type = 'health' ORDER BY at",
      ),
    ]);

  const health = new Map<string, HealthStatus>();
  for (const row of healthRows) {
    const status = parseData(row.data).status;
    if (typeof status === 'string' && status in HEALTH)
      health.set(row.plant_id, status as HealthStatus);
  }

  const history = new Map<string, TaskHistory>();
  const get = (key: string) => {
    let h = history.get(key);
    if (!h) history.set(key, (h = { lastDoneAt: null, lastDoneLoggedAt: null, skips: [] }));
    return h;
  };
  for (const row of doneRows) {
    const task = taskForEntry(row.type, parseData(row.data));
    if (!task) continue;
    const h = get(historyKey(row.plant_id, task));
    h.lastDoneAt = row.at;
    h.lastDoneLoggedAt = row.created_at;
  }
  for (const row of skipRows) {
    const data = parseData(row.data);
    const task = (typeof data.task === 'string' ? data.task : 'water') as Task;
    const days = typeof data.days === 'number' ? data.days : 1;
    const h = get(historyKey(row.plant_id, task));
    if (h.lastDoneAt == null || row.at > h.lastDoneAt) h.skips.push({ at: row.at, days });
  }

  return {
    rooms,
    plants,
    archived,
    pots: new Map(potList.map((p) => [p.id, p])),
    schedules: scheduleRows.map(toSchedule),
    history,
    covers,
    health,
  };
}
