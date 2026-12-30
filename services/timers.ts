import { useEffect, useState, useSyncExternalStore } from 'react';
import { KitchenTimer, getElapsed, getRingTime, isDone } from '../utils/timers';
import { safeGetItem, safeSetItem } from './db';
import { cancelTimerNotification, notifyTimerFinished, requestTimerNotificationPermission, showRunningTimer } from './timerNotification';

// Cooking timers live here and not in a screen, so they keep going when you move to another step,
// close cook mode, or reload the page.

const STORAGE_KEY = 'kitchen_timers';
const FORGET_AFTER = 60 * 60 * 1000; // A timer that rang an hour ago isn't useful any more
const RING_LENGTH = 15000;

export type TimerSpec = Pick<KitchenTimer, 'id' | 'recipeId' | 'title' | 'label' | 'countsDown' | 'duration'>;

const loadTimers = (): KitchenTimer[] => {
    try {
        const saved: KitchenTimer[] = JSON.parse(safeGetItem(STORAGE_KEY) || '[]');
        return saved.filter(timer => {
            const ringTime = getRingTime(timer);
            return ringTime === null ? timer.startedAt === null || Date.now() - timer.startedAt < 24 * FORGET_AFTER : Date.now() - ringTime < FORGET_AFTER;
        });
    } catch {
        return [];
    }
};

let timers: KitchenTimer[] = loadTimers();
const listeners = new Set<() => void>();
let interval: ReturnType<typeof setInterval> | null = null;

// --- Sound ---

let sound: HTMLAudioElement | null = null;
let ringTimeout: ReturnType<typeof setTimeout> | null = null;

const getSound = (): HTMLAudioElement | null => {
    if (!sound && typeof Audio !== 'undefined') {
        sound = new Audio(`${(import.meta as any).env?.BASE_URL || '/'}timer.wav`);
        sound.preload = 'auto';
        sound.loop = true;
    }
    return sound;
};

// Phones only let a page play sound later if it has played something during a tap
const unlockSound = () => {
    const audio = getSound();
    if (!audio || ringTimeout) return;
    audio.muted = true;
    audio.play().then(() => {
        if (!ringTimeout) audio.pause();
        audio.currentTime = 0;
        audio.muted = false;
    }).catch(() => { audio.muted = false; });
};

const stopRinging = () => {
    if (ringTimeout) clearTimeout(ringTimeout);
    ringTimeout = null;
    sound?.pause();
};

const ring = (timer: KitchenTimer) => {
    const audio = getSound();
    if (audio) {
        if (ringTimeout) clearTimeout(ringTimeout);
        ringTimeout = setTimeout(stopRinging, RING_LENGTH);
        audio.muted = false;
        audio.currentTime = 0;
        audio.play().catch(() => {});
    }
    notifyTimerFinished(timer);
};

// --- Store ---

const check = () => {
    const now = Date.now();
    const due = timers.filter(timer => timer.startedAt !== null && !timer.hasRung && isDone(timer, now));
    if (due.length > 0) {
        update(timers.map(timer => due.includes(timer) ? { ...timer, hasRung: true } : timer));
        due.forEach(ring);
    }
};

const keepChecking = () => {
    const isNeeded = timers.some(timer => timer.startedAt !== null && timer.duration > 0 && !timer.hasRung);
    if (isNeeded && !interval) interval = setInterval(check, 500);
    if (!isNeeded && interval) {
        clearInterval(interval);
        interval = null;
    }
};

const update = (next: KitchenTimer[]) => {
    timers = next;
    safeSetItem(STORAGE_KEY, JSON.stringify(timers));
    keepChecking();
    listeners.forEach(listener => listener());
};

const change = (id: string, edit: (timer: KitchenTimer) => KitchenTimer) => {
    const before = timers.find(timer => timer.id === id);
    if (!before) return;
    const after = edit(before);
    update(timers.map(timer => timer.id === id ? after : timer));
    if (before.hasRung) stopRinging();
    if (after.startedAt !== null && !after.hasRung) showRunningTimer(after);
    else cancelTimerNotification(id);
};

export const getTimers = () => timers;

// Starts a timer, or carries on with a paused one
export const startTimer = (spec: TimerSpec) => {
    requestTimerNotificationPermission();
    unlockSound();
    if (!timers.some(timer => timer.id === spec.id)) update([...timers, { ...spec, elapsed: 0, startedAt: null, hasRung: false }]);
    change(spec.id, timer => isDone(timer, Date.now()) || timer.startedAt !== null ? timer : { ...timer, startedAt: Date.now() });
};

export const pauseTimer = (id: string) => change(id, timer => ({ ...timer, elapsed: getElapsed(timer, Date.now()), startedAt: null }));

// Adds or takes away time. A stopwatch gets a time to ring at.
export const addTime = (spec: TimerSpec, seconds: number) => {
    if (!timers.some(timer => timer.id === spec.id)) update([...timers, { ...spec, elapsed: 0, startedAt: null, hasRung: false }]);
    change(spec.id, timer => {
        const elapsed = getElapsed(timer, Date.now());
        const countsFromNow = timer.hasRung || timer.duration === 0; // After it rang, or on a stopwatch
        if (countsFromNow && seconds < 0) return timer;
        const duration = Math.max(Math.ceil(elapsed) + 1, (countsFromNow ? Math.ceil(elapsed) : timer.duration) + seconds);
        return { ...timer, duration, hasRung: false };
    });
};

export const removeTimer = (id: string) => {
    if (timers.find(timer => timer.id === id)?.hasRung) stopRinging();
    cancelTimerNotification(id);
    update(timers.filter(timer => timer.id !== id));
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

// Timers and the current time. Re-renders every second only while something is running.
export const useTimers = (): { timers: KitchenTimer[], now: number } => {
    const current = useSyncExternalStore(subscribe, getTimers);
    const [now, setNow] = useState(() => Date.now());
    const isRunning = current.some(timer => timer.startedAt !== null);
    useEffect(() => {
        setNow(Date.now());
        if (!isRunning) return;
        const tick = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(tick);
    }, [isRunning, current]);
    return { timers: current, now };
};

// A phone stops timers while it's asleep, so check right away when it wakes up
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
keepChecking();
