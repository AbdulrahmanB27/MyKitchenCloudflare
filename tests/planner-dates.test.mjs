import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, getStartOfWeek, toLocalDateKey } from '../utils/dates.ts';

// Runs a check as if the device were in that time zone
const inZone = (zone, check) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try { check(); } finally {
        if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
    }
};
const week = (date) => Array.from({ length: 7 }, (_, i) => toLocalDateKey(addDays(getStartOfWeek(date), i)));
const MARCH_WEEK = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08'];

test('an evening in New York is still today', () => inZone('America/New_York', () => {
    const evening = new Date('2026-03-04T21:30:00-05:00');
    assert.equal(evening.toISOString().slice(0, 10), '2026-03-05', 'the old way gave tomorrow');
    assert.equal(toLocalDateKey(evening), '2026-03-04');
    assert.deepEqual(week(evening), MARCH_WEEK);
}));

test('just after midnight in Riyadh is already the new day', () => inZone('Asia/Riyadh', () => {
    const night = new Date('2026-03-04T01:15:00+03:00');
    assert.equal(night.toISOString().slice(0, 10), '2026-03-03', 'the old way gave yesterday');
    assert.equal(toLocalDateKey(night), '2026-03-04');
    assert.deepEqual(week(night), MARCH_WEEK);
}));

test('a week keeps seven different days when the clocks change', () => inZone('America/New_York', () => {
    for (const day of ['2026-03-08T23:30:00-04:00', '2026-11-01T23:30:00-05:00']) assert.equal(new Set(week(new Date(day))).size, 7);
    assert.deepEqual(week(new Date('2026-03-08T23:30:00-04:00')), MARCH_WEEK, 'Sunday belongs to the week that started on Monday');
}));

test('the week and the days ahead cross months and years', () => inZone('Asia/Riyadh', () => {
    const newYearsEve = new Date('2026-12-31T22:00:00+03:00');
    assert.deepEqual(week(newYearsEve), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    assert.deepEqual([0, 1, 2].map((n) => toLocalDateKey(addDays(newYearsEve, n))), ['2026-12-31', '2027-01-01', '2027-01-02']);
}));
