import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createD1, createR2 } from './d1.mjs';

// One file, as Cloudflare gets it. This fails when something in the worker needs a real computer, like "fs".
let bundled;
async function bundle() {
    const outfile = join(mkdtempSync(join(tmpdir(), 'mykitchen-worker-')), 'worker.mjs');
    await build({ entryPoints: [fileURLToPath(new URL('../../worker.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'browser', conditions: ['workerd', 'worker'], outfile, logLevel: 'error' });
    return pathToFileURL(outfile).href;
}

// Each server gets its own copy of the Worker module, because the Worker remembers
// "the tables are ready" for as long as the module lives.
let copies = 0;

export async function createServer(options = {}) {
    bundled ??= bundle();
    const worker = (await import(`${await bundled}?copy=${++copies}`)).default;
    const env = { DB: createD1(), IMAGES: createR2(), ...options.env };
    const pending = [];
    const ctx = { waitUntil: (p) => { pending.push(p); }, passThroughOnException() {} };

    const server = {
        env,
        sql: (query, ...params) => env.DB.sqlite.prepare(query).all(...params),
        exec: (query, ...params) => env.DB.sqlite.prepare(query).run(...params),

        async fetch(path, { method = 'GET', token, body, headers = {}, raw } = {}) {
            const request = new Request(new URL(path, 'https://mykitchen.test'), {
                method,
                headers: {
                    ...(raw ? {} : { 'Content-Type': 'application/json' }),
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    ...headers
                },
                body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
            });
            const response = await worker.fetch(request, env, ctx);
            await Promise.all(pending.splice(0));
            return response;
        },

        async call(path, options) {
            const res = await server.fetch(path, options);
            const text = await res.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = text; }
            return { status: res.status, data };
        },

        async register(familyName, password = `${familyName}-pass`, adminPassword = `${familyName}-admin`) {
            const { status, data } = await server.call('/api/auth/register', { method: 'POST', body: { familyName, password, adminPassword } });
            if (status !== 200) throw new Error(`register failed: ${status} ${JSON.stringify(data)}`);
            return { ...data, password, adminPassword };
        }
    };
    // Creates the tables, as the first request on a new database does
    await server.call('/api/recipes');
    return server;
}

export const sampleRecipe = (over = {}) => ({
    id: crypto.randomUUID(), name: 'Lentil Soup', description: 'Warm', category: 'Entrees', tags: [],
    ingredients: [{ id: 'i1', amount: 1, unit: 'cup', item: 'lentils' }],
    instructions: [{ id: 's1', text: 'Simmer.' }], components: [],
    favorite: false, archived: false, shareToFamily: true, createdAt: 1, updatedAt: 1, ...over
});
