import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

const LIVE = 'https://mykitchen.abodybahjat.workers.dev';

test('an address saved by an older version is ignored and removed', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server, { url: `${LIVE}/`, storage: { backend_server_url: 'https://evil.example' } });
    assert.equal(device.items.has('backend_server_url'), false);
    assert.equal((await device.db.authenticate('alpha', a.password)).success, true);
    await settle();
    assert.ok(device.requests.length > 0);
    for (const request of device.requests) assert.equal(new URL(request.url).origin, LIVE);
});

test('the live site and a local copy each use their own server', async () => {
    const server = await createServer();
    assert.equal((await createDevice(server, { url: `${LIVE}/` })).db.getApiBase(), '/api');
    assert.equal((await createDevice(server, { url: 'http://localhost:3000/' })).db.getApiBase(), '/api');
    const elsewhere = await createDevice(server, { url: 'https://someone.github.io/kitchen/' });
    assert.equal(elsewhere.db.getApiBase(), `${LIVE}/api`);
    assert.equal(elsewhere.db.getShareOrigin(), LIVE);
});
