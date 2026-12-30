import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SCHEDULE, formatOpenHours, parseOpenHours, toggleDay } from '../utils/openHours.ts';

test('saved hours come back into the form as they were', () => {
    const schedules = [
        DEFAULT_SCHEDULE,
        { days: ['We', 'Th', 'Fr', 'Sa'], start: '5:00 PM', end: '10:30 PM' },
        { days: ['Su', 'Sa'], start: '9:00 AM', end: '2:00 PM' },
        { days: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], start: '12:00 AM', end: '11:59 PM' },
        { days: ['Mo'], start: '9:00 AM', end: '5:00 PM' }
    ];
    for (const schedule of schedules) assert.deepEqual(parseOpenHours(formatOpenHours(schedule)), schedule);
    assert.equal(formatOpenHours(schedules[1]), 'Wed, Thu, Fri, Sat 5:00 PM - 10:30 PM');
    assert.equal(formatOpenHours(schedules[2]), 'Weekends 9:00 AM - 2:00 PM');
});

test('hours written some other way are left alone', () => {
    for (const text of [undefined, '', 'Lunch only', '11-9', 'Sometimes 9:00 AM - 5:00 PM']) assert.equal(parseOpenHours(text), null);
    assert.equal(formatOpenHours({ ...DEFAULT_SCHEDULE, days: [] }), '');
});

test('days stay in week order', () => {
    assert.deepEqual(toggleDay(['Mo', 'Fr'], 'We'), ['Mo', 'We', 'Fr']);
    assert.deepEqual(toggleDay(['Mo', 'Fr'], 'Fr'), ['Mo']);
});
