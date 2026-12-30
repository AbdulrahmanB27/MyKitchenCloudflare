// Loads the app's own data layer (services/db.ts and backup.ts) in Node, talking to a test server.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let bundled;
async function bundle() {
    const outfile = join(mkdtempSync(join(tmpdir(), 'mykitchen-test-')), 'db.mjs');
    await build({
        stdin: {
            contents: `export * from './services/db.ts'; export * as idb from './services/idb.ts'; export * as backup from './services/backup.ts';`,
            resolveDir: process.cwd(), loader: 'ts'
        },
        bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
        define: { 'import.meta.env': '{}' }
    });
    return outfile;
}

let copies = 0;

// One "device": its own storage and its own copy of the data layer.
// Only one device can be used at a time, because the browser globals are shared.
export async function createDevice(server, { storage = {}, url = 'https://mykitchen.test/' } = {}) {
    bundled ??= await bundle();
    const items = new Map(Object.entries(storage));
    const localStorage = {
        getItem: (k) => items.has(k) ? items.get(k) : null,
        setItem: (k, v) => { items.set(k, String(v)); },
        removeItem: (k) => { items.delete(k); },
        clear: () => items.clear()
    };
    const window = Object.assign(new EventTarget(), {
        localStorage, location: new URL(url), Capacitor: undefined,
        matchMedia: () => ({ matches: false })
    });
    const device = { items, online: true, requests: [] };
    device.activate = () => {
        Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'navigator', { value: { get onLine() { return device.online; } }, configurable: true, writable: true });
        globalThis.fetch = async (input, init = {}) => {
            const target = new URL(typeof input === 'string' ? input : input.url, url);
            device.requests.push({ url: target.href, method: init.method || 'GET', body: init.body, headers: init.headers });
            if (!device.online) throw new TypeError('Failed to fetch');
            if (target.origin !== new URL(url).origin && target.origin !== 'https://mykitchen.abodybahjat.workers.dev') {
                throw new TypeError(`Failed to fetch: the test server is not at ${target.origin}`);
            }
            const headers = { ...init.headers };
            return server.fetch(target.pathname + target.search, {
                method: init.method, headers, raw: init.body, token: undefined
            });
        };
    };
    device.activate();
    device.db = await import(`${pathToFileURL(bundled)}?device=${++copies}`);
    device.session = (familyId) => device.db.getSavedSessions().find((s) => s.id === familyId);
    return device;
}

// Lets background sync started by a call finish
export const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
