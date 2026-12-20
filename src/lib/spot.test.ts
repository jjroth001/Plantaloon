import type { Room } from '@/db/types';

import { checkSpot, effectiveLight, isColdDismissed, spotOf } from './spot';

const room: Room = {
  id: 'r',
  name: 'Bathroom',
  icon: 'bathtub',
  lightTier: 'medium',
  lightLux: null,
  growLight: false,
  humidity: null,
  warmth: null,
  draught: false,
  outdoor: false,
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
};
const fern = {
  humidity: 'high',
  minTempC: 15,
  light: { min: 'low', best: 'medium', max: 'high' },
} as const;
const cactus = {
  humidity: 'low',
  minTempC: 5,
  light: { min: 'high', best: 'very_high', max: 'very_high' },
} as const;
const opts = { lows: null, month: 6, unit: 'C' as const };

test('a grow light counts as at least bright light', () => {
  expect(effectiveLight({ lightTier: 'low', growLight: true })).toBe('high');
  expect(effectiveLight({ lightTier: null, growLight: true })).toBe('high');
  expect(effectiveLight({ lightTier: 'very_high', growLight: true })).toBe('very_high');
  expect(effectiveLight({ lightTier: 'low', growLight: false })).toBe('low');
});

const sameAsRoom = {
  spotLight: null,
  spotLux: null,
  spotGrowLight: null,
  spotDraught: null,
  nearHeater: false,
};

test('a plant follows its room unless its spot is set differently', () => {
  const draughty = { ...room, draught: true, lightLux: 900 };
  expect(spotOf(draughty, sameAsRoom)).toMatchObject({
    lightTier: 'medium',
    lightLux: 900,
    draught: true,
    ownLight: false,
  });
  const sill = spotOf(draughty, {
    ...sameAsRoom,
    spotLight: 'very_high',
    spotLux: 20000,
    spotDraught: false,
  });
  expect(sill).toMatchObject({
    lightTier: 'very_high',
    lightLux: 20000,
    draught: false,
    ownLight: true,
  });
  // Its own grow light, in a room without one.
  expect(effectiveLight(spotOf(room, { ...sameAsRoom, spotGrowLight: true }))).toBe('high');
});

test('a heater is flagged for plants that dislike dry air', () => {
  const byHeater = spotOf(room, { ...sameAsRoom, nearHeater: true });
  expect(checkSpot(fern, byHeater, opts).map((c) => c.icon)).toEqual(['thermometer-hot']);
  // Cacti don't mind; nothing to warn about.
  expect(checkSpot(cactus, byHeater, opts).some((c) => c.tone === 'warn')).toBe(false);
});

test('nothing to say about a room with no conditions set', () => {
  expect(checkSpot(fern, room, opts)).toEqual([]);
});

test('humidity, warmth and draughts', () => {
  const dryCool = { ...room, humidity: 'dry', warmth: 'cool', draught: true } as Room;
  expect(checkSpot(fern, dryCool, opts).map((c) => c.icon)).toEqual([
    'drop-half',
    'thermometer-cold',
    'wind',
  ]);
  expect(checkSpot(cactus, { ...room, humidity: 'humid' }, opts)[0].icon).toBe('drop-half');
  expect(checkSpot(cactus, { ...room, humidity: 'dry' }, opts)).toEqual([
    { icon: 'check-circle', tone: 'good', text: 'Bathroom suits it well.' },
  ]);
});

test('outdoor plants follow the local season', () => {
  const patio = { ...room, name: 'Patio', outdoor: true } as Room;
  const lows = [-2, -1, 2, 6, 10, 14, 17, 16, 12, 7, 2, -1];
  expect(checkSpot(fern, patio, { ...opts, lows, month: 6 })[0].tone).toBe('good');
  expect(checkSpot(fern, patio, { ...opts, lows, month: 7 })[0].text).toMatch(/next month/);
  const now = checkSpot(fern, patio, { ...opts, lows, month: 9 })[0];
  expect(now.urgent).toBe(true);
  expect(now.text).toMatch(/bring it inside/);
  // Without a shared area: a general rule.
  expect(checkSpot(fern, patio, opts)[0].text).toMatch(/Settings/);
});

test('indoor settings left on an outdoor room are ignored', () => {
  const patio = { ...room, name: 'Patio', outdoor: true, draught: true, humidity: 'dry' } as Room;
  const icons = checkSpot(fern, patio, { ...opts, lows: Array(12).fill(20) }).map((c) => c.icon);
  expect(icons).toEqual(['sun-horizon']);
});

test('outdoor plants in the ground never trigger the urgent bring-inside alert', () => {
  const garden = { ...room, name: 'Garden', outdoor: true } as Room;
  const lows = [-2, -1, 2, 6, 10, 14, 17, 16, 12, 7, 2, -1];
  const inGroundSpot = spotOf(garden, { ...sameAsRoom, inGround: true });
  const coldChecks = checkSpot(fern, inGroundSpot, { ...opts, lows, month: 9 });
  expect(coldChecks.some((c) => c.urgent)).toBe(false);
  expect(coldChecks[0].text).not.toMatch(/bring it inside/i);
  const nextMonthChecks = checkSpot(fern, inGroundSpot, { ...opts, lows, month: 7 });
  expect(nextMonthChecks[0].text).not.toMatch(/bring it inside/i);
  const noAreaChecks = checkSpot(fern, inGroundSpot, opts);
  expect(noAreaChecks[0].text).not.toMatch(/bring it in/i);
});

test('cold alert dismissal lasts for the current cold spell and resets next season', () => {
  // Cold for fern (minTempC 15) in Sep–May (months 8..11 and 0..4), warm in Jun–Aug (5, 6, 7).
  const lows = [2, 3, 6, 10, 13, 16, 18, 17, 13, 9, 5, 3];
  const oct15 = new Date(2026, 9, 15).getTime();
  expect(isColdDismissed(null, lows, 15, '2026-10-15')).toBe(false);
  expect(isColdDismissed(oct15, lows, 15, '2026-10-20')).toBe(true);
  // Stays dismissed across winter and across the year boundary.
  expect(isColdDismissed(oct15, lows, 15, '2026-12-19')).toBe(true);
  expect(isColdDismissed(oct15, lows, 15, '2027-02-10')).toBe(true);
  // Next autumn (after warm Jun–Aug), the cold alert returns.
  expect(isColdDismissed(oct15, lows, 15, '2027-09-05')).toBe(false);
  expect(isColdDismissed(oct15, lows, 15, '2027-10-15')).toBe(false);
  // Climate where every month is cold: stays dismissed for the year, then returns.
  const alwaysCold = Array(12).fill(5);
  expect(isColdDismissed(oct15, alwaysCold, 15, '2026-12-19')).toBe(true);
  expect(isColdDismissed(oct15, alwaysCold, 15, '2027-10-15')).toBe(false);
});
