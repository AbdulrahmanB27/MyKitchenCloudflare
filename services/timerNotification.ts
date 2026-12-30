import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import { KitchenTimer, getRingTime } from '../utils/timers';

// Safe integer ID converter from string
export const hashStringToId = (str: string): number => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash) % 2000000000;
};

// The installed app shows a running timer and rings through the system, even when the app is closed.
// A web page can only do that while it's open, so there it just announces the end.
const isNative = () => Capacitor.isNativePlatform();
const nativeIds = (timerId: string) => {
    const running = hashStringToId(timerId);
    return { running, finished: running + 1000000 };
};

let channelCreated = false;

/**
 * Initialize Android notification channel for timers
 */
export const initTimerNotificationChannel = async () => {
    if (isNative() && !channelCreated) {
        try {
            await LocalNotifications.createChannel({
                id: 'kitchen-timers',
                name: 'Cooking Timers',
                description: 'Persistent notification for active cooking timers',
                importance: 5, // High importance
                visibility: 1, // Public
                vibration: true,
                sound: 'beep.wav'
            });
            channelCreated = true;
        } catch (e) {
            console.warn('Failed to create notification channel:', e);
        }
    }
};

/**
 * Request notification permissions on Mobile and Web
 */
export const requestTimerNotificationPermission = async (): Promise<boolean> => {
    try {
        if (isNative()) {
            await initTimerNotificationChannel();
            const perm = await LocalNotifications.checkPermissions();
            if (perm.display !== 'granted') {
                const req = await LocalNotifications.requestPermissions();
                return req.display === 'granted';
            }
            return true;
        } else if (typeof window !== 'undefined' && 'Notification' in window) {
            if (Notification.permission === 'granted') return true;
            if (Notification.permission !== 'denied') {
                const res = await Notification.requestPermission();
                return res === 'granted';
            }
        }
    } catch (e) {
        console.warn('Error requesting notification permission:', e);
    }
    return false;
};

/**
 * In the installed app: show that a timer is running, and have the system ring when it ends
 */
export const showRunningTimer = async (timer: KitchenTimer) => {
    const ringTime = getRingTime(timer);
    if (!isNative() || ringTime === null) return;
    const ids = nativeIds(timer.id);
    const at = new Date(ringTime);
    try {
        await initTimerNotificationChannel();
        await LocalNotifications.cancel({ notifications: [{ id: ids.finished }] });
        await LocalNotifications.schedule({
            notifications: [
                {
                    id: ids.running,
                    title: `⏱️ ${timer.title}`,
                    body: `${timer.label} rings at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
                    channelId: 'kitchen-timers',
                    ongoing: true, // Android persistent notification
                    autoCancel: false,
                    extra: { timerId: timer.id }
                },
                {
                    id: ids.finished,
                    title: '🔔 Timer done!',
                    body: `${timer.title}: ${timer.label}`,
                    channelId: 'kitchen-timers',
                    schedule: { at },
                    sound: 'beep.wav',
                    actionTypeId: 'TIMER_FINISHED',
                    extra: { timerId: timer.id, completed: true }
                }
            ]
        });
    } catch (e) {
        console.warn('Capacitor LocalNotification error:', e);
    }
};

/**
 * Take down a timer's notifications and its scheduled ring
 */
export const cancelTimerNotification = async (timerId: string) => {
    if (!isNative()) return;
    const ids = nativeIds(timerId);
    try {
        await LocalNotifications.cancel({ notifications: [{ id: ids.running }, { id: ids.finished }] });
    } catch (e) {
        console.warn('Capacitor cancel error:', e);
    }
};

/**
 * Announce that a timer ended
 */
export const notifyTimerFinished = async (timer: KitchenTimer) => {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 500]);

    if (isNative()) {
        // The system already rang. Only the "running" notification is left to remove.
        LocalNotifications.cancel({ notifications: [{ id: nativeIds(timer.id).running }] }).catch(() => {});
        return;
    }
    if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return;

    const title = '🔔 Timer done!';
    const options = { body: `${timer.title}: ${timer.label}`, tag: `timer-${timer.id}`, requireInteraction: true };
    try {
        // Android browsers only allow notifications that go through the service worker
        const registration = await navigator.serviceWorker?.getRegistration();
        if (registration?.active) await registration.showNotification(title, options);
        else new Notification(title, options);
    } catch (e) {
        console.warn('Web notification error:', e);
    }
};
