import { parseAmount, spellOutFractions } from './amounts.ts';

export interface KitchenTimer {
    id: string;
    recipeId?: string;
    title: string; // The recipe's name
    label: string; // "Step 3", or the step's own title
    countsDown: boolean;
    duration: number; // Seconds until it rings. 0 is a stopwatch that doesn't ring.
    elapsed: number; // Seconds counted before the last start
    startedAt: number | null; // When it was last started, or null while paused
    hasRung: boolean;
}

// Working from the start time, not from ticks, keeps a timer right after the phone was asleep
export const getElapsed = (timer: KitchenTimer, now: number): number =>
    timer.elapsed + (timer.startedAt === null ? 0 : Math.max(0, (now - timer.startedAt) / 1000));

export const getRemaining = (timer: KitchenTimer, now: number): number => Math.max(0, timer.duration - getElapsed(timer, now));

export const isDone = (timer: KitchenTimer, now: number): boolean => timer.duration > 0 && getElapsed(timer, now) >= timer.duration;

// When it rings, or null if it won't
export const getRingTime = (timer: KitchenTimer): number | null =>
    timer.startedAt === null || timer.duration <= 0 ? null : timer.startedAt + (timer.duration - timer.elapsed) * 1000;

// What the clock shows: time left when counting down, time passed on a stopwatch
export const getShownSeconds = (timer: KitchenTimer, now: number): number =>
    timer.countsDown ? Math.ceil(getRemaining(timer, now)) : Math.floor(getElapsed(timer, now));

export const formatTimer = (totalSeconds: number): string => {
    const seconds = Math.max(0, Math.round(totalSeconds));
    const pad = (n: number) => String(n).padStart(2, '0');
    const h = Math.floor(seconds / 3600);
    const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
    return h > 0 ? `${h}:${rest}` : rest;
};

// "45 min", "1 hr", "1 hr 15 min"
export const formatMinutes = (minutes: number): string => {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return [h > 0 ? `${h} hr` : '', m > 0 || h === 0 ? `${m} min` : ''].filter(Boolean).join(' ');
};

const NUMBER = String.raw`(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`;
const RANGE_END = String.raw`(?:\s*(?:-|–|to|or)\s*${NUMBER})?`;
const HOURS = new RegExp(String.raw`(?:^|[^\d/.])${NUMBER}${RANGE_END}\s*-?\s*(?:hours?|hrs?|h)(?![a-z])`, 'i');
const MINUTES = new RegExp(String.raw`(?:^|[^\d/.])${NUMBER}${RANGE_END}\s*-?\s*(?:minutes?|mins?|m)(?![a-z&])`, 'i');
const SECONDS = new RegExp(String.raw`(?:^|[^\d/.])${NUMBER}${RANGE_END}\s*-?\s*(?:seconds?|secs?)(?![a-z])`, 'i');

// The first length of time a step mentions, in seconds, or 0. For "20-25 minutes" it's the 20, so there's time to check.
export const parseDurationSeconds = (text: string): number => {
    const value = spellOutFractions(text || '')
        .replace(/\bhalf an hour\b/gi, '30 minutes')
        .replace(/\b(?:an|one) hour and a half\b/gi, '90 minutes')
        .replace(/\b(?:an|one) hour\b/gi, '1 hour')
        .replace(/\b(\d+)h(\d{1,2})(?!\d)(?:m(?:in)?)?\b/gi, '$1 hours $2 minutes');

    const matches = [HOURS, MINUTES, SECONDS].map(unit => value.match(unit));
    const first = Math.min(...matches.map(m => m ? m.index! : Infinity));
    if (first === Infinity) return 0;

    const [hours, minutes, seconds] = matches;
    if (hours && hours.index === first) {
        const total = parseAmount(hours[1]) * 3600;
        // "1 hour and 15 minutes" is one length of time, "bake 1 hour, then rest 15 minutes" is two
        const after = value.slice(hours.index! + hours[0].length);
        const extra = hours[2] ? null : after.match(new RegExp(String.raw`^\s*(?:,|and|&)?\s*${NUMBER}\s*(?:minutes?|mins?|m)(?![a-z&])`, 'i'));
        return Math.round(total + (extra ? parseAmount(extra[1]) * 60 : 0));
    }
    if (minutes && minutes.index === first) return Math.round(parseAmount(minutes[1]) * 60);
    return Math.round(parseAmount(seconds![1]));
};
