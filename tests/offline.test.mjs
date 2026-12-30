import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { build } from 'vite';

const ORIGIN = 'https://mykitchen.test';

// Runs the built offline file with stand-ins for the browser's caches and network
function startWorker(code, dir) {
    const stores = new Map();
    const address = (r, ignoreSearch) => { const url = new URL(typeof r === 'string' ? r : r.url, ORIGIN); return url.origin + url.pathname + (ignoreSearch ? '' : url.search); };
    const openStore = (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name);
        return {
            store,
            match: async (r) => store.get(address(r))?.clone(),
            put: async (r, response) => { store.set(address(r), response); },
            keys: async () => [...store.keys()], delete: async (r) => store.delete(address(r)),
            addAll: async (requests) => { for (const r of requests) { const res = await network.fetch(r); if (!res.ok) throw new TypeError(`${r.url} failed`); store.set(address(r), res); } }
        };
    };
    const network = {
        online: true, requests: [],
        fetch: async (r) => {
            const url = new URL(r.url);
            network.requests.push(url.pathname + url.search);
            if (!network.online) throw new TypeError('Failed to fetch');
            if (url.pathname.startsWith('/api/')) return new Response('from the server');
            const file = join(dir, url.pathname === '/' ? 'index.html' : url.pathname);
            return existsSync(file) ? new Response(readFileSync(file), { headers: { 'Content-Type': 'text/plain' } }) : new Response('', { status: 404 });
        }
    };
    const listeners = {};
    const self = { location: new URL(ORIGIN), addEventListener: (type, run) => { listeners[type] = run; }, skipWaiting() {}, clients: { claim: async () => {} } };
    class TestRequest extends Request { constructor(input, init) { super(typeof input === 'string' ? new URL(input, ORIGIN) : input, init); } }
    vm.runInNewContext(code, {
        self, URL, Response, Request: TestRequest, fetch: network.fetch, Number, String, Math, JSON, Promise,
        caches: {
            open: async (name) => openStore(name), keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name),
            match: async (r, { cacheName, ignoreSearch }) => {
                for (const [key, response] of stores.get(cacheName) || []) if (address(key, ignoreSearch) === address(r, ignoreSearch)) return response.clone();
            }
        }
    });
    const wait = (type) => new Promise((resolve, reject) => listeners[type]({ waitUntil: (work) => work.then(resolve, reject) }));
    const get = async (path, { navigate = false, headers = {} } = {}) => {
        let answer = null;
        const url = new URL(path, ORIGIN).href;
        listeners.fetch({ request: { url, method: 'GET', mode: navigate ? 'navigate' : 'no-cors', headers: new Headers(headers) }, respondWith: (work) => { answer = work; } });
        return answer && await answer;
    };
    return { stores, network, wait, get, openStore };
}

test('the app opens without a connection', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mykitchen-build-'));
    await build({ build: { outDir: dir, emptyOutDir: true }, logLevel: 'error' });
    const worker = startWorker(readFileSync(join(dir, 'sw.js'), 'utf8'), dir);
    worker.openStore('meal-prep-v5'); // Left behind by an older version

    await worker.wait('install');
    await worker.wait('activate');
    const page = readFileSync(join(dir, 'index.html'), 'utf8');
    const script = page.match(/src="(\/assets\/[^"]+\.js)"/)[1];

    await t.test('installs every file it lists and clears old versions', () => {
        assert.equal(worker.stores.size, 1);
        const [files] = [...worker.stores.values()];
        assert.ok(files.has(`${ORIGIN}/`) && files.has(ORIGIN + script) && files.has(`${ORIGIN}/timer.wav`));
    });

    await t.test('online, pages come from the network', async () => {
        worker.network.requests.length = 0;
        await worker.get('/?recipeId=1', { navigate: true });
        assert.deepEqual(worker.network.requests, ['/?recipeId=1']);
        assert.equal(await worker.get('/api/recipes'), null); // The worker stays out of it
    });

    await t.test('offline, the page, its code, sounds and seen photos still open', async () => {
        await worker.get('/api/images?key=a.jpg');
        worker.network.online = false;
        assert.equal(await (await worker.get('/?recipeId=1', { navigate: true })).text(), page);
        assert.equal((await worker.get(script)).status, 200);
        assert.equal(await (await worker.get('/api/images?key=a.jpg')).text(), 'from the server');
        await assert.rejects(worker.get('/api/images?key=b.jpg'));

        const part = await worker.get('/timer.wav', { headers: { range: 'bytes=0-1' } });
        assert.deepEqual([part.status, part.headers.get('Content-Range'), (await part.arrayBuffer()).byteLength],
            [206, `bytes 0-1/${readFileSync('public/timer.wav').length}`, 2]);
    });
});
