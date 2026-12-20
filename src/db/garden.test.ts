import { randomUUID as mockRandomUUID } from 'crypto';

import { speciesId } from '@/catalog';
import { CARE_GROUPS } from '@/catalog/groups';
import { buildTasks, mergeSharedPots } from '@/lib/care-tasks';
import { potMismatch } from '@/lib/pot-mismatch';
import { planReminders } from '@/lib/reminders';
import { openTestDatabase } from '@/test-utils/node-sqlite';

import { backupHeader, parseBackupHeader, parsePhotoLine, restoreTables } from './backup';
import {
  addPhoto,
  advanceCutting,
  dismissColdWarning,
  newCustomTask,
  potMates,
  potUpCutting,
  restoreColdWarning,
  setPotMates,
  setHealth,
  completeTask,
  createPlant,
  createRoom,
  deleteEntries,
  deletePhoto,
  deletePlant,
  deleteRoom,
  listJournal,
  loadGarden,
  setSchedule,
  setPlantLight,
  skipTask,
  syncPotDetails,
  adoptSpot,
  archivePlant,
  restorePlant,
  updatePlant,
  updateSharedPot,
  type NewPlant,
} from './garden';
import { getSettings, setSetting } from './settings';

// expo-crypto is native; use Node's UUIDs in tests. (`mock` prefix: allowed in jest.mock.)
jest.mock('expo-crypto', () => ({ randomUUID: () => mockRandomUUID() }));

// A June day, so winter adjustments don't apply.
const T0 = new Date(2031, 5, 10, 9, 0).getTime();
const DAY = 86_400_000;
const today = (offset = 0) => {
  const d = new Date(T0 + offset * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function pothos(roomId: string, overrides: Partial<NewPlant> = {}): NewPlant {
  return {
    roomId,
    nickname: 'Kitchen pothos',
    speciesId: speciesId('Epipremnum aureum'),
    groupId: 'pothos',
    potSize: 'm',
    potDrainage: true,
    water: { intervalDays: 7, enabled: true },
    fertilize: { intervalDays: 30, enabled: true },
    lastWatered: null,
    ...overrides,
  };
}

async function setup() {
  const db = openTestDatabase();
  const roomId = await createRoom(db, { name: 'Kitchen', icon: 'cooking-pot' }, T0);
  return { db, roomId };
}

test('the plant group used in these tests exists', () => {
  expect(CARE_GROUPS.map((g) => g.id)).toContain('pothos');
});

test('a new plant is due for water on day one and feeding after its interval', async () => {
  const { db, roomId } = await setup();
  await createPlant(db, pothos(roomId), T0);
  const tasks = buildTasks(await loadGarden(db), 'north', today());
  expect(tasks.map((t) => [t.task, t.days])).toEqual([
    ['water', 0],
    ['fertilize', 30],
  ]);
});

test('"last watered" sets the schedule from that day', async () => {
  const { db, roomId } = await setup();
  await createPlant(db, pothos(roomId, { lastWatered: today(-3) }), T0);
  const water = buildTasks(await loadGarden(db), 'north', today()).find((t) => t.task === 'water');
  expect(water?.days).toBe(4);
});

test('done, skip and undo move the due date', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId), T0);
  const waterDays = async (day = 0) =>
    buildTasks(await loadGarden(db), 'north', today(day)).find((t) => t.task === 'water')!.days;

  const [doneId] = await completeTask(db, [plantId], 'water', T0);
  expect(await waterDays()).toBe(7);

  // A week later the soil is still damp: check again in 2 days.
  await skipTask(db, plantId, 'water', 2, T0 + 7 * DAY);
  expect(await waterDays(7)).toBe(2);

  // Undoing the watering brings back "due on day one", but the skip still pushes it out.
  await deleteEntries(db, [doneId]);
  expect(await waterDays(7)).toBe(2);
});

test('three skips in a row suggest a longer interval; dismissing hides it', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId), T0);
  await completeTask(db, [plantId], 'water', T0);
  for (const day of [7, 9, 11]) await skipTask(db, plantId, 'water', 2, T0 + day * DAY);
  let water = buildTasks(await loadGarden(db), 'north', today(13)).find((t) => t.task === 'water')!;
  expect(water.suggestion).toBe(9);

  await setSchedule(db, plantId, 'water', { intervalDays: 9, enabled: true }, T0 + 13 * DAY);
  await completeTask(db, [plantId], 'water', T0 + 13 * DAY);
  water = buildTasks(await loadGarden(db), 'north', today(13)).find((t) => t.task === 'water')!;
  expect(water.suggestion).toBeNull();
  expect(water.days).toBe(9);
});

test('disabled schedules make no tasks', async () => {
  const { db, roomId } = await setup();
  await createPlant(db, pothos(roomId, { fertilize: { intervalDays: 30, enabled: false } }), T0);
  const tasks = buildTasks(await loadGarden(db), 'north', today());
  expect(tasks.map((t) => t.task)).toEqual(['water']);
});

test('photos: journal entries, cover, and cleanup on delete', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId), T0);
  const photoId = await addPhoto(
    db,
    { plantId, file: 'a.jpg', width: 10, height: 10, takenAt: T0 },
    T0,
  );
  let garden = await loadGarden(db);
  expect(garden.covers.get(plantId)?.id).toBe(photoId);
  expect((await listJournal(db, plantId))[0].photos).toHaveLength(1);

  // Deleting the only photo removes its (otherwise empty) photo entry too.
  expect(await deletePhoto(db, photoId)).toBe('a.jpg');
  expect(await listJournal(db, plantId)).toHaveLength(0);

  await addPhoto(db, { plantId, file: 'b.jpg', width: 10, height: 10, takenAt: T0 }, T0);
  expect(await deletePlant(db, plantId)).toEqual(['b.jpg']);
  garden = await loadGarden(db);
  expect(garden.plants).toHaveLength(0);
  expect(garden.schedules).toHaveLength(0);
});

test('deleting a room moves its plants', async () => {
  const { db, roomId } = await setup();
  const other = await createRoom(db, { name: 'Bedroom', icon: 'bed' }, T0);
  await createPlant(db, pothos(roomId), T0);
  await deleteRoom(db, roomId, other, T0);
  const garden = await loadGarden(db);
  expect(garden.rooms.map((r) => r.name)).toEqual(['Bedroom']);
  expect(garden.plants[0].roomId).toBe(other);
});

test('daily reminders: one per day while something is waiting, none for quiet days', async () => {
  const { db, roomId } = await setup();
  await createPlant(db, pothos(roomId), T0);
  await createPlant(db, pothos(roomId, { nickname: 'Hall fern', lastWatered: today(-5) }), T0);
  const tasks = buildTasks(await loadGarden(db), 'north', today());
  const plans = planReminders(tasks, today(), 9 * 60 + 30, T0);
  expect(plans[0]).toMatchObject({
    date: today(),
    title: '1 plant could use some care',
    body: 'Water: Kitchen pothos',
  });
  // Still waiting tomorrow: it comes up again, and the fern joins it the day after.
  expect(plans[1]).toMatchObject({ date: today(1), body: 'Water: Kitchen pothos' });
  expect(plans[2].date).toBe(today(2));
  expect(plans[2].body).toBe('Water: Kitchen pothos, Hall fern');
  // After the reminder time, today is skipped.
  expect(planReminders(tasks, today(), 8 * 60, T0)[0].date).toBe(today(1));
  // With only the fern (watered five days ago), the next two days are quiet.
  const fern = tasks.filter((t) => t.name === 'Hall fern');
  expect(planReminders(fern, today(), 9 * 60 + 30, T0)[0].date).toBe(today(2));
});

test('backup round trip restores everything and keeps this phone’s own settings', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId, { lastWatered: today(-1) }), T0);
  await addPhoto(db, { plantId, file: 'c.jpg', width: 10, height: 10, takenAt: T0 }, T0);
  await setSetting(db, 'accent', 'plum');
  await setSetting(db, 'onboarded', true);
  const header = parseBackupHeader(JSON.stringify(await backupHeader(db, T0)));

  const fresh = openTestDatabase();
  await setSetting(fresh, 'onboarded', true);
  await createRoom(fresh, { name: 'Old room', icon: 'bed' }, T0);
  await restoreTables(fresh, header);

  const garden = await loadGarden(fresh);
  expect(garden.rooms.map((r) => r.name)).toEqual(['Kitchen']);
  expect(garden.plants.map((p) => p.nickname)).toEqual(['Kitchen pothos']);
  expect(garden.schedules).toHaveLength(2);
  expect(garden.covers.get(plantId)?.file).toBe('c.jpg');
  const settings = await fresh.getAllAsync<{ key: string; value: string }>(
    'SELECT * FROM setting ORDER BY key',
  );
  expect(settings).toEqual([
    { key: 'accent', value: '"plum"' },
    { key: 'onboarded', value: 'true' },
  ]);
});

test('backups made before the wishlist existed still restore', async () => {
  const { db } = await setup();
  const header = await backupHeader(db, T0);
  const old = JSON.parse(JSON.stringify(header));
  delete old.tables.wish;
  old.format = 1;
  const parsed = parseBackupHeader(JSON.stringify(old));
  expect(parsed.tables.wish).toEqual([]);
  await restoreTables(openTestDatabase(), parsed);
});

test("a tampered backup can't point at other files or break the app", async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId), T0);
  await addPhoto(db, { plantId, file: 'ok.jpg', width: 10, height: 10, takenAt: T0 }, T0);
  const header = JSON.parse(JSON.stringify(await backupHeader(db, T0)));
  // A photo row naming a file outside the photos folder, and nonsense choices and settings.
  header.tables.photo.push({ ...header.tables.photo[0], id: 'evil', file: '../plantaloon.db' });
  header.tables.plant[0].pot_material = 'lava';
  header.tables.plant[0].pot_size = 'xl';
  header.tables.room[0].icon = 'not-an-icon';
  header.tables.setting.push(
    { key: 'reminderMinute', value: 'not json' },
    { key: 'haptics', value: '"yes"' },
    { key: 'climatePlace', value: '{"lat":999,"lon":0}' },
  );

  const fresh = openTestDatabase();
  await restoreTables(fresh, parseBackupHeader(JSON.stringify(header)));
  const files = await fresh.getAllAsync<{ file: string }>('SELECT file FROM photo');
  expect(files.map((f) => f.file)).toEqual(['ok.jpg']);
  const garden = await loadGarden(fresh);
  expect(garden.plants[0]).toMatchObject({ potMaterial: 'plastic', potSize: 'm' });
  expect(garden.rooms[0].icon).toBe('house');
  const settings = await getSettings(fresh);
  expect(settings.reminderMinute).toBe(9 * 60);
  expect(settings.haptics).toBe(true);
  expect(settings.climatePlace).toBeNull();
});

test('backup parsing rejects other files and unsafe photo names', () => {
  expect(() => parseBackupHeader('hello')).toThrow('isn’t a Plantaloon backup');
  expect(() => parseBackupHeader('{"app":"Plantaloon","format":99,"tables":{}}')).toThrow(
    'newer version',
  );
  expect(() => parseBackupHeader('{"app":"Plantaloon","format":1,"tables":{}}')).toThrow('damaged');
  expect(parsePhotoLine('{"photo":"ab-12.jpg","data":"AAAA"}')).toEqual({
    photo: 'ab-12.jpg',
    data: 'AAAA',
  });
  expect(parsePhotoLine('{"photo":"../evil.jpg","data":"AAAA"}')).toBeNull();
  expect(parsePhotoLine('not json')).toBeNull();
});

test('custom tasks: due after their interval, ticked off and skipped like watering', async () => {
  const { db, roomId } = await setup();
  const pests = newCustomTask();
  const plantId = await createPlant(
    db,
    pothos(roomId, {
      extraTasks: [
        { task: 'rotate', label: null, intervalDays: 14 },
        { task: pests, label: 'Check for pests', intervalDays: 10 },
      ],
    }),
    T0,
  );
  const days = async (task: string, day = 0) =>
    buildTasks(await loadGarden(db), 'north', today(day)).find((t) => t.task === task);
  expect((await days('rotate'))?.days).toBe(14);
  expect((await days(pests))?.label).toBe('Check for pests');
  expect((await days(pests))?.days).toBe(10);

  await completeTask(db, [plantId], pests, T0 + 10 * DAY);
  expect((await days(pests, 10))?.days).toBe(10);
  await completeTask(db, [plantId], 'rotate', T0 + 14 * DAY);
  expect((await days('rotate', 14))?.days).toBe(14);
  await skipTask(db, plantId, pests, 3, T0 + 20 * DAY);
  expect((await days(pests, 20))?.days).toBe(3);
  // Only watering and feeding learn from repeated "not yet".
  expect((await days(pests, 20))?.suggestion).toBeNull();
});

test('health: the latest status wins', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(db, pothos(roomId), T0);
  await setHealth(db, plantId, 'struggling', T0);
  await setHealth(db, plantId, 'thriving', T0 + DAY);
  expect((await loadGarden(db)).health.get(plantId)).toBe('thriving');
});

test('cuttings: linked to the parent, then potted up; deleting the parent keeps them', async () => {
  const { db, roomId } = await setup();
  const parentId = await createPlant(db, pothos(roomId), T0);
  const childId = await createPlant(
    db,
    pothos(roomId, { nickname: 'Baby', cutting: { parentId, method: 'stem-cuttings-water' } }),
    T0,
  );
  let child = (await loadGarden(db)).plants.find((p) => p.id === childId)!;
  expect(child).toMatchObject({
    parentId,
    propStage: 'rooting',
    propMethod: 'stem-cuttings-water',
  });
  await advanceCutting(db, childId, 'rooted', T0 + DAY);
  await advanceCutting(db, childId, 'potted', T0 + 2 * DAY);
  child = (await loadGarden(db)).plants.find((p) => p.id === childId)!;
  expect(child.propStage).toBeNull();
  const stages = (await listJournal(db, childId)).map((e) => e.data.stage);
  expect(stages).toEqual(['potted', 'rooted', 'started']);
  await deletePlant(db, parentId);
  child = (await loadGarden(db)).plants.find((p) => p.id === childId)!;
  expect(child.parentId).toBeNull();
});

test('backups from before custom tasks and room conditions restore with defaults', async () => {
  const { db, roomId } = await setup();
  await createPlant(db, pothos(roomId), T0);
  const old = JSON.parse(JSON.stringify(await backupHeader(db, T0)));
  for (const row of old.tables.plant) {
    delete row.pot_material;
    delete row.parent_id;
  }
  for (const row of old.tables.room) {
    delete row.grow_light;
    delete row.outdoor;
  }
  const fresh = openTestDatabase();
  await restoreTables(fresh, parseBackupHeader(JSON.stringify(old)));
  const garden = await loadGarden(fresh);
  expect(garden.plants[0].potMaterial).toBe('plastic');
  expect(garden.rooms[0]).toMatchObject({ growLight: false, outdoor: false });
});

test('a reminder added to an older plant counts from when it was added, not overdue', async () => {
  const { db, roomId } = await setup();
  const plantId = await createPlant(
    db,
    pothos(roomId, { fertilize: { intervalDays: 30, enabled: false } }),
    T0,
  );
  await setSchedule(db, plantId, 'mist', { intervalDays: 3, enabled: true }, T0 + 180 * DAY);
  // Feeding switched on months later starts counting then.
  await setSchedule(db, plantId, 'fertilize', { intervalDays: 30, enabled: true }, T0 + 180 * DAY);
  const tasks = buildTasks(await loadGarden(db), 'north', today(180));
  expect(tasks.find((t) => t.task === 'mist')?.days).toBe(3);
  // Day 180 + 30 lands in the winter feeding pause, which ends on 1 March.
  expect(tasks.find((t) => t.task === 'fertilize')!.days).toBeGreaterThan(0);
});

test('custom task names stay with their journal entries after the reminder is removed', async () => {
  const { db, roomId } = await setup();
  const task = newCustomTask();
  const plantId = await createPlant(
    db,
    pothos(roomId, { extraTasks: [{ task, label: '  Check for pests ', intervalDays: 7 }] }),
    T0,
  );
  expect((await loadGarden(db)).schedules.find((x) => x.task === task)?.label).toBe(
    'Check for pests',
  );
  await completeTask(db, [plantId], task, T0, 'Check for pests');
  const [entry] = await listJournal(db, plantId);
  expect(entry.data).toEqual({ task, label: 'Check for pests' });
});

test('potting up a cutting: normal pot and schedules, cutting-only reminders gone, once', async () => {
  const { db, roomId } = await setup();
  const parentId = await createPlant(db, pothos(roomId), T0);
  const changeWater = newCustomTask();
  const childId = await createPlant(
    db,
    pothos(roomId, {
      potMaterial: 'glass',
      potDrainage: false,
      water: { intervalDays: 3, enabled: false },
      fertilize: { intervalDays: 30, enabled: false },
      extraTasks: [{ task: changeWater, label: 'Change the water', intervalDays: 7 }],
      cutting: { parentId, method: 'stem-cuttings-water' },
    }),
    T0,
  );
  await advanceCutting(db, childId, 'rooted', T0 + 20 * DAY);
  const care = { waterDays: 6, feedDays: 30, dropTasks: [changeWater] };
  await potUpCutting(db, childId, care, T0 + 40 * DAY);
  await potUpCutting(db, childId, care, T0 + 40 * DAY);
  const garden = await loadGarden(db);
  const child = garden.plants.find((p) => p.id === childId)!;
  expect(child).toMatchObject({ propStage: null, potMaterial: 'plastic', potDrainage: true });
  const schedules = garden.schedules.filter((x) => x.plantId === childId);
  expect(schedules.map((x) => [x.task, x.enabled, x.intervalDays]).sort()).toEqual([
    ['fertilize', true, 30],
    ['water', true, 6],
  ]);
  const potted = (await listJournal(db, childId)).filter((e) => e.data.stage === 'potted');
  expect(potted).toHaveLength(1);
});

test('shared pots: aligned schedules, watered and skipped together, one row on Today', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Pothos' }), T0);
  const b = await createPlant(
    db,
    pothos(roomId, { nickname: 'Philo', water: { intervalDays: 5, enabled: true } }),
    T0,
  );
  await setPotMates(db, a, [b], T0);
  expect((await potMates(db, a)).sort()).toEqual([a, b].sort());
  // The thirstiest plant sets the pace.
  let garden = await loadGarden(db);
  const water = garden.schedules.filter((x) => x.task === 'water');
  expect(water.map((x) => x.intervalDays)).toEqual([5, 5]);

  // Watering one waters the pot; changing the interval on one changes both.
  const ids = await completeTask(db, [a], 'water', T0 + DAY);
  expect(ids).toHaveLength(2);
  await setSchedule(db, b, 'water', { intervalDays: 6, enabled: true }, T0 + DAY);
  garden = await loadGarden(db);
  expect(garden.schedules.filter((x) => x.task === 'water').map((x) => x.intervalDays)).toEqual([
    6, 6,
  ]);
  expect(await skipTask(db, b, 'water', 2, T0 + 7 * DAY)).toHaveLength(2);
  // Other reminders stay separate.
  expect(await skipTask(db, b, 'rotate', 2, T0 + 7 * DAY)).toHaveLength(1);

  const merged = mergeSharedPots(buildTasks(garden, 'north', today(1)), garden.pots).filter(
    (t) => t.task === 'water',
  );
  expect(merged).toHaveLength(1);
  // Without a custom name, shows "Shared pot" rather than individual plant names.
  expect(merged[0].name).toBe('Shared pot');
  expect(merged[0].members).toHaveLength(2);

  // Naming the pot shows the pot name (and its photo) on Today.
  const potId = garden.plants[0].sharedPot!;
  await updateSharedPot(
    db,
    potId,
    { name: 'Kitchen Herb Planter', photo: { file: 'pot.jpg', width: 100, height: 100 } },
    T0 + DAY,
  );
  garden = await loadGarden(db);
  const named = mergeSharedPots(buildTasks(garden, 'north', today(1)), garden.pots).filter(
    (t) => t.task === 'water',
  );
  expect(named[0].name).toBe('Kitchen Herb Planter');
  expect(named[0].potPhoto).toBe('pot.jpg');

  // Adding a third plant keeps the pot's name and photo.
  const c = await createPlant(db, pothos(roomId, { nickname: 'Ivy' }), T0);
  await setPotMates(db, a, [b, c], T0 + DAY);
  garden = await loadGarden(db);
  expect(garden.pots.get(potId)).toMatchObject({
    name: 'Kitchen Herb Planter',
    photoFile: 'pot.jpg',
  });
  // Removing one plant still keeps the pot's name and photo.
  await setPotMates(db, a, [b], T0 + DAY);
  garden = await loadGarden(db);
  expect(garden.pots.get(potId)).toMatchObject({
    name: 'Kitchen Herb Planter',
    photoFile: 'pot.jpg',
  });

  // Replacing or clearing the pot photo returns the old file for cleanup.
  expect(
    await updateSharedPot(
      db,
      potId,
      { photo: { file: 'pot2.jpg', width: 200, height: 200 } },
      T0 + DAY,
    ),
  ).toBe('pot.jpg');

  // Leaving (or deleting) dissolves the pot and returns its orphaned photo file.
  expect(await setPotMates(db, a, [], T0 + 2 * DAY)).toEqual(['pot2.jpg']);
  garden = await loadGarden(db);
  expect(garden.plants.every((p) => p.sharedPot === null)).toBe(true);
  expect(garden.pots.size).toBe(0);

  await setPotMates(db, a, [b], T0 + 3 * DAY, { name: 'Window Box' });
  const newPotId = (await loadGarden(db)).plants[0].sharedPot!;
  await updateSharedPot(
    db,
    newPotId,
    { photo: { file: 'box.jpg', width: 100, height: 100 } },
    T0 + 3 * DAY,
  );
  expect(await deletePlant(db, b)).toEqual(['box.jpg']);
  garden = await loadGarden(db);
  expect(garden.plants[0].sharedPot).toBeNull();
  expect(garden.pots.size).toBe(0);
});

test('cold alert completion persists across pot-mates and supports undo', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Citrus' }), T0);
  const b = await createPlant(db, pothos(roomId, { nickname: 'Rosemary' }), T0);
  await setPotMates(db, a, [b], T0);

  const prev = await dismissColdWarning(db, [a], T0 + DAY);
  expect(prev).toHaveLength(2);
  let garden = await loadGarden(db);
  expect(garden.plants.every((p) => p.coldDismissedAt === T0 + DAY)).toBe(true);

  await restoreColdWarning(db, prev, T0 + 2 * DAY);
  garden = await loadGarden(db);
  expect(garden.plants.every((p) => p.coldDismissedAt === null)).toBe(true);
});

test('backup round trip preserves shared pot names, photos, and cold dismissals', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Basil' }), T0);
  const b = await createPlant(db, pothos(roomId, { nickname: 'Mint' }), T0);
  await setPotMates(db, a, [b], T0, { name: 'Herb Bowl' });
  const potId = (await loadGarden(db)).plants[0].sharedPot!;
  await updateSharedPot(
    db,
    potId,
    { photo: { file: 'herbs.jpg', width: 120, height: 120 } },
    T0,
  );
  await dismissColdWarning(db, [a], T0 + DAY);

  const header = parseBackupHeader(JSON.stringify(await backupHeader(db, T0)));
  const fresh = openTestDatabase();
  await restoreTables(fresh, header);
  const garden = await loadGarden(fresh);
  expect(garden.pots.get(potId)).toMatchObject({ name: 'Herb Bowl', photoFile: 'herbs.jpg' });
  expect(garden.plants.every((p) => p.coldDismissedAt === T0 + DAY)).toBe(true);

  // Older backups without the shared_pot table still backfill shared_pot rows on restore.
  const old = JSON.parse(JSON.stringify(header));
  delete old.tables.shared_pot;
  old.format = 6;
  const freshOld = openTestDatabase();
  await restoreTables(freshOld, parseBackupHeader(JSON.stringify(old)));
  expect((await loadGarden(freshOld)).pots.has(potId)).toBe(true);

  // Tampered shared_pot photo_file path is stripped on restore.
  const tampered = JSON.parse(JSON.stringify(header));
  tampered.tables.shared_pot[0].photo_file = '../evil.jpg';
  const freshTampered = openTestDatabase();
  await restoreTables(freshTampered, parseBackupHeader(JSON.stringify(tampered)));
  expect((await loadGarden(freshTampered)).pots.get(potId)?.photoFile).toBeNull();
});

test('editing a pot-mate: lining up uses the new edit, and the pot moves as one', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Pothos' }), T0);
  const b = await createPlant(
    db,
    pothos(roomId, { nickname: 'Philo', water: { intervalDays: 5, enabled: true } }),
    T0,
  );
  // Same order as the edit screen: schedules first, then the pot is lined up.
  await setSchedule(db, a, 'water', { intervalDays: 4, enabled: true }, T0);
  await setPotMates(db, a, [b], T0);
  let garden = await loadGarden(db);
  expect(garden.schedules.filter((x) => x.task === 'water').map((x) => x.intervalDays)).toEqual([
    4, 4,
  ]);

  // Moving one plant to another room (or changing the pot) moves its pot-mates too.
  const other = await createRoom(db, { name: 'Bedroom', icon: 'bed' }, T0);
  await updatePlant(db, a, { roomId: other, potSize: 'l', potDiameterCm: 28 }, T0 + DAY);
  await syncPotDetails(db, a, T0 + DAY);
  garden = await loadGarden(db);
  const mate = garden.plants.find((p) => p.id === b);
  expect(mate?.roomId).toBe(other);
  expect(mate?.potSize).toBe('l');
  expect(mate?.potDiameterCm).toBe(28);
});

test("a plant's own spot is stored, shared with its pot, and taken by newcomers", async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Pothos' }), T0);
  const b = await createPlant(db, pothos(roomId, { nickname: 'Philo' }), T0);
  await setPotMates(db, a, [b], T0);
  // A light meter reading saved for one plant covers its pot.
  await setPlantLight(db, a, 'high', 2400.4, T0);
  let plants = (await loadGarden(db)).plants;
  expect(plants.map((p) => [p.spotLight, p.spotLux])).toEqual([
    ['high', 2400],
    ['high', 2400],
  ]);
  await updatePlant(db, a, { spotDraught: true, nearHeater: true, spotGrowLight: null }, T0);
  await syncPotDetails(db, a, T0);
  plants = (await loadGarden(db)).plants;
  expect(plants.map((p) => [p.spotDraught, p.nearHeater, p.spotGrowLight])).toEqual([
    [true, true, null],
    [true, true, null],
  ]);
  // A new plant joining the pot keeps the pot's spot rather than resetting it.
  const c = await createPlant(db, pothos(roomId, { nickname: 'Ivy' }), T0);
  await setPotMates(db, c, [a, b], T0);
  await adoptSpot(db, c, a, T0);
  await syncPotDetails(db, c, T0);
  plants = (await loadGarden(db)).plants;
  expect(plants.every((p) => p.spotLight === 'high' && p.nearHeater)).toBe(true);
});

test('the archive: no reminders, story kept, leaves its pot, and can come back', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId, { nickname: 'Pothos' }), T0);
  const b = await createPlant(db, pothos(roomId, { nickname: 'Philo' }), T0);
  await setPotMates(db, a, [b], T0);
  await completeTask(db, [a], 'water', T0 + DAY);

  await archivePlant(db, a, { reason: 'died', note: '  Root rot  ' }, T0 + 2 * DAY);
  let garden = await loadGarden(db);
  expect(garden.plants.map((p) => p.id)).toEqual([b]);
  expect(garden.archived).toHaveLength(1);
  expect(garden.archived[0]).toMatchObject({
    archiveReason: 'died',
    archiveNote: 'Root rot',
    archivedAt: T0 + 2 * DAY,
    sharedPot: null,
  });
  // Its pot-mate is on its own again, and only it has reminders.
  expect(garden.plants[0].sharedPot).toBeNull();
  expect(buildTasks(garden, 'north', today(30)).every((t) => t.plant.id === b)).toBe(true);
  // The journal is kept.
  expect((await listJournal(db, a)).length).toBeGreaterThan(0);

  // Deleting its room keeps it, moved to another room.
  const other = await createRoom(db, { name: 'Bedroom', icon: 'bed' }, T0);
  await deleteRoom(db, roomId, other);
  await restorePlant(db, a, T0 + 3 * DAY);
  garden = await loadGarden(db);
  expect(garden.archived).toHaveLength(0);
  expect(garden.plants.find((p) => p.id === a)).toMatchObject({
    roomId: other,
    archivedAt: null,
    archiveReason: null,
  });
  expect(buildTasks(garden, 'north', today(30)).some((t) => t.plant.id === a)).toBe(true);
});

test('a plant back from the archive starts its reminders again instead of being weeks late', async () => {
  const { db, roomId } = await setup();
  const away = await createPlant(db, pothos(roomId, { nickname: 'Away' }), T0);
  const brief = await createPlant(db, pothos(roomId, { nickname: 'Brief' }), T0);
  await completeTask(db, [away, brief], 'water', T0 + DAY);
  await completeTask(db, [away, brief], 'fertilize', T0 + DAY);
  const due = async (id: string, on: number) =>
    buildTasks(await loadGarden(db), 'north', today(on))
      .filter((t) => t.plant.id === id)
      .map((t) => [t.task, t.days]);

  // Two months away: watering is checked the day it returns, feeding waits a full interval.
  await archivePlant(db, away, { reason: 'gave_away', note: null }, T0 + 2 * DAY);
  await restorePlant(db, away, T0 + 60 * DAY);
  expect(await due(away, 60)).toEqual([
    ['water', 0],
    ['fertilize', 30],
  ]);
  // A second "bring it back" changes nothing, and care after that counts as usual.
  await restorePlant(db, away, T0 + 61 * DAY);
  expect(await due(away, 61)).toContainEqual(['water', -1]);
  await completeTask(db, [away], 'water', T0 + 61 * DAY);
  expect(await due(away, 61)).toContainEqual(['water', 7]);

  // Back the next day: what's on record is still good, so nothing restarts.
  await archivePlant(db, brief, { reason: 'other', note: null }, T0 + 2 * DAY);
  await restorePlant(db, brief, T0 + 3 * DAY);
  expect(await due(brief, 3)).toEqual([
    ['water', 5],
    ['fertilize', 28],
  ]);
});

test('deleting a room with only archived plants moves them to another room', async () => {
  const { db, roomId } = await setup();
  const a = await createPlant(db, pothos(roomId), T0);
  await archivePlant(db, a, { reason: 'gave_away', note: null }, T0);
  const other = await createRoom(db, { name: 'Bedroom', icon: 'bed' }, T0);
  await deleteRoom(db, roomId, null);
  expect((await loadGarden(db)).archived[0].roomId).toBe(other);
});

test('an outdoor plant can be in the ground', async () => {
  const { db, roomId } = await setup();
  const id = await createPlant(db, pothos(roomId, { inGround: true }), T0);
  expect((await loadGarden(db)).plants[0].inGround).toBe(true);
  await updatePlant(db, id, { inGround: false }, T0);
  expect((await loadGarden(db)).plants[0].inGround).toBe(false);
});

test('a typed pot diameter is stored', async () => {
  const { db, roomId } = await setup();
  const id = await createPlant(db, pothos(roomId, { potDiameterCm: 14.5 }), T0);
  expect((await loadGarden(db)).plants.find((p) => p.id === id)?.potDiameterCm).toBe(14.5);
});

test('mismatched pot-mates are flagged', async () => {
  const { db, roomId } = await setup();
  await createPlant(
    db,
    pothos(roomId, { nickname: 'Fern', groupId: 'prayer-plants', speciesId: null }),
    T0,
  );
  await createPlant(
    db,
    pothos(roomId, { nickname: 'Snake', groupId: 'snake-plants', speciesId: null }),
    T0,
  );
  await createPlant(db, pothos(roomId, { nickname: 'Pothos' }), T0);
  const [fern, snake, pot] = (await loadGarden(db)).plants;
  expect(potMismatch([fern, snake])).toMatch(/Fern likes moist soil/);
  expect(potMismatch([pot, fern])).toBeNull();
});
