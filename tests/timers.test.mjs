import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMinutes, formatTimer, getRemaining, getRingTime, getShownSeconds, isDone, parseDurationSeconds } from '../utils/timers.ts';

const minutes = (n) => n * 60;

test('reads the length of time from a step', () => {
    const steps = {
        'Bake for 45 minutes.': minutes(45),
        'Simmer 20-25 minutes, stirring often': minutes(20),
        'Simmer 20 to 25 minutes': minutes(20),
        'Roast for 1 hour': minutes(60),
        'Roast for 1 hour and 15 minutes': minutes(75),
        'Roast 1 hr 30 min': minutes(90),
        'Roast 1h30': minutes(90),
        'Braise 1 1/2 hours': minutes(90),
        'Braise 1½ hours': minutes(90),
        'Braise 2.5 hours': minutes(150),
        'Rest half an hour': minutes(30),
        'Chill for an hour': minutes(60),
        'Chill an hour and a half': minutes(90),
        'Bake 1 hour, then let it rest 15 minutes': minutes(60),
        'Brown 5 minutes, then braise 2 hours': minutes(5),
        'Sear 30 seconds per side': 30,
        'Cook 10mins': minutes(10),
        'Bake at 350°F for 12-minute batches': minutes(12),
    };
    for (const [text, seconds] of Object.entries(steps)) assert.equal(parseDurationSeconds(text), seconds, text);
});

test('finds no time where a step has none', () => {
    for (const text of ['', 'Add 2 m&ms', 'Heat the oven to 350°F', 'Add 250 ml milk', 'Cut into 2 halves', 'Use 3 medium eggs', 'Spread in a 9 inch pan']) {
        assert.equal(parseDurationSeconds(text), 0, text);
    }
});

const start = Date.parse('2026-01-01T12:00:00Z');
const later = (seconds) => start + seconds * 1000;
const timer = (edits) => ({ id: 'a', title: 'Stew', label: 'Step 1', countsDown: true, duration: 600, elapsed: 0, startedAt: start, hasRung: false, ...edits });

test('a timer is still right after the phone slept through it', () => {
    assert.equal(getRemaining(timer(), later(90)), 510);
    assert.equal(isDone(timer(), later(599)), false);
    assert.equal(isDone(timer(), later(4000)), true);
    assert.equal(getShownSeconds(timer(), later(4000)), 0);
});

test('a paused timer keeps its time', () => {
    const paused = timer({ elapsed: 100, startedAt: null });
    assert.equal(getRemaining(paused, later(5000)), 500);
    assert.equal(getRingTime(paused), null);
    assert.equal(getRingTime(timer({ elapsed: 100 })), later(500));
});

test('a stopwatch counts up and never rings', () => {
    const stopwatch = timer({ countsDown: false, duration: 0 });
    assert.equal(getShownSeconds(stopwatch, later(75)), 75);
    assert.equal(isDone(stopwatch, later(75000)), false);
});

test('long times show hours', () => {
    assert.equal(formatTimer(65), '01:05');
    assert.equal(formatTimer(3600), '1:00:00');
    assert.equal(formatTimer(5405), '1:30:05');
    assert.equal(formatMinutes(45), '45 min');
    assert.equal(formatMinutes(60), '1 hr');
    assert.equal(formatMinutes(90), '1 hr 30 min');
});
