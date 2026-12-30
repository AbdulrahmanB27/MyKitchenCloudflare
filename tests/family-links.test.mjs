import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

const makeLink = (server, token, body) => server.call('/api/family-links/generate', { method: 'POST', token, body });
const join = (server, token) => server.call('/api/family-links/join', { method: 'POST', body: { token } });

test('a permanent link joins without a password, until it is cancelled', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const { data: link } = await makeLink(server, a.token, { type: 'permanent' });
    // One made by an older version of the app
    server.exec("INSERT INTO family_links (token, family_id, type, created_at, expires_at) VALUES ('older-link', ?, 'permanent', 1, ?)", a.familyId, Date.now() * 3);

    for (const token of [link.token, 'older-link']) {
        const device = await createDevice(server);
        assert.deepEqual(await device.db.useFamilyJoinLink(token), { success: true });
        await settle();
        assert.equal(device.db.getSavedSessions()[0].name, 'alpha');
        assert.equal(device.session(a.familyId).isAdmin, undefined);
    }

    assert.equal((await server.call('/api/family-links', { token: a.token })).data.length, 2);
    await server.call(`/api/family-links?token=${link.token}`, { method: 'DELETE', token: a.token });
    assert.equal((await join(server, link.token)).status, 404);
});

test('making a permanent link takes no extra password', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    // Signed in before the server kept track of admins
    server.exec('UPDATE device_tokens SET is_admin = 0 WHERE token = ?', a.token);
    assert.equal((await makeLink(server, a.token, { type: 'permanent' })).status, 200);
    assert.equal((await makeLink(server, undefined, { type: 'permanent' })).status, 401);
});

test('a temporary link still joins without a password, until it is cancelled or a day passes', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const { data: link } = await makeLink(server, a.token, { type: 'temporary' });
    const device = await createDevice(server);
    assert.equal((await device.db.useFamilyJoinLink(link.token)).success, true);
    await settle();
    assert.equal(device.db.getSavedSessions()[0].name, 'alpha');

    await server.call(`/api/family-links?token=${link.token}`, { method: 'DELETE', token: a.token });
    assert.equal((await join(server, link.token)).status, 404);

    const { data: old } = await makeLink(server, a.token, { type: 'temporary' });
    server.exec('UPDATE family_links SET expires_at = 1 WHERE token = ?', old.token);
    assert.equal((await join(server, old.token)).status, 403);
});

test('a family sees and cancels only its own links', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const { data: link } = await makeLink(server, a.token, { type: 'view' });
    assert.deepEqual((await server.call('/api/family-links', { token: a.token })).data.map((l) => [l.token, l.type]), [[link.token, 'view']]);
    assert.deepEqual((await server.call('/api/family-links', { token: b.token })).data, []);
    await server.call(`/api/family-links?token=${link.token}`, { method: 'DELETE', token: b.token });
    assert.equal((await server.call(`/api/family-links/view/${link.token}`)).status, 200);
});

test('a read-only link shows only that family\'s own recipes', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const mine = sampleRecipe({ name: 'Mine' });
    const removed = sampleRecipe({ name: 'Removed' });
    await server.call('/api/recipes', { method: 'POST', token: a.token, body: mine });
    await server.call('/api/recipes', { method: 'POST', token: a.token, body: removed });
    await server.call(`/api/recipes?id=${removed.id}`, { method: 'DELETE', token: a.token });
    // Another family's recipe that claims to be shared with alpha
    await server.call('/api/recipes', { method: 'POST', token: b.token, body: sampleRecipe({ name: 'Planted', tenantIds: [a.familyId] }) });

    const { data: link } = await makeLink(server, a.token, { type: 'view' });
    const { data } = await server.call(`/api/family-links/view/${link.token}`);
    assert.equal(data.familyName, 'alpha');
    assert.deepEqual(data.recipes.map((r) => r.name), ['Mine']);
});
