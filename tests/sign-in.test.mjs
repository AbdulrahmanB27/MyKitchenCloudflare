import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

const sha256 = (password, salt) => createHash('sha256').update(password + salt).digest('hex');
const pbkdf2 = (password, salt) => pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');

// Families as the older versions stored them
function addFamily(server, name, hash, { password = 'open sesame', adminPassword = 'admin sesame' } = {}) {
    const family = { id: `${name}-id`, name, salt: `${name}-salt`, password, adminPassword };
    server.exec('INSERT INTO families (id, name, password_hash, admin_password_hash, salt, created_at) VALUES (?,?,?,?,?,1)',
        family.id, name, hash(password, family.salt), hash(adminPassword, family.salt), family.salt);
    const recipe = sampleRecipe({ id: `${name}-recipe` });
    server.exec("INSERT INTO recipes (id, family_id, name, data, updated_at) VALUES (?,?,?,?,1)", recipe.id, family.id, recipe.name, JSON.stringify(recipe));
    return family;
}
const login = (server, familyName, password) => server.call('/api/auth/login', { method: 'POST', body: { familyName, password } });
const admin = (server, token, body) => server.call('/api/admin', { method: 'POST', token, body });
const hashes = (server, id) => server.sql('SELECT password_hash, admin_password_hash FROM families WHERE id = ?', id)[0];

for (const [format, hash] of [['SHA-256', sha256], ['PBKDF2', pbkdf2]]) {
    test(`families stored as ${format} can sign in with either password and see their recipes`, async () => {
        const server = await createServer();
        const family = addFamily(server, 'Old Family', hash);

        const member = await login(server, 'old family', family.password);
        assert.equal(member.status, 200);
        assert.equal(member.data.isAdmin, false);
        assert.equal((await server.call('/api/recipes', { token: member.data.token })).data[0].name, 'Lentil Soup');

        const owner = await login(server, 'Old Family', family.adminPassword);
        assert.equal(owner.status, 200);
        assert.equal(owner.data.isAdmin, true);

        // Both are PBKDF2 now, and both still work
        assert.deepEqual({ ...hashes(server, family.id) }, { password_hash: pbkdf2(family.password, family.salt), admin_password_hash: pbkdf2(family.adminPassword, family.salt) });
        assert.equal((await login(server, 'Old Family', family.password)).status, 200);
        assert.equal((await login(server, 'Old Family', family.adminPassword)).data.isAdmin, true);
        assert.equal((await admin(server, member.data.token, { action: 'verify', adminPassword: family.adminPassword })).status, 200);
    });
}

test('a new family is stored as PBKDF2 and can sign in', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const { password_hash, admin_password_hash } = hashes(server, a.familyId);
    const { salt } = server.sql('SELECT salt FROM families WHERE id = ?', a.familyId)[0];
    assert.equal(password_hash, pbkdf2(a.password, salt));
    assert.equal(admin_password_hash, pbkdf2(a.adminPassword, salt));
    assert.equal((await login(server, 'ALPHA', a.password)).status, 200);
});

test('a wrong password and an unknown family get the same answer', async () => {
    const server = await createServer();
    await server.register('alpha');
    const wrong = await login(server, 'alpha', 'nope');
    const unknown = await login(server, 'nobody', 'nope');
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong, unknown);
});

test('devices that are signed in stay signed in after the update', async () => {
    const server = await createServer();
    const family = addFamily(server, 'Old Family', sha256);
    server.exec('INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?,?,1,1)', 'old-device', family.id);
    assert.equal((await server.call('/api/recipes', { token: 'old-device' })).data.length, 1);
    assert.deepEqual((await server.call('/api/auth/session', { token: 'old-device' })).data, { familyId: family.id, name: 'Old Family', isAdmin: false });
});

test('a new family password signs out other devices and cancels links', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const phone = (await login(server, 'alpha', a.password)).data.token;
    const { data: link } = await server.call('/api/family-links/generate', { method: 'POST', token: a.token, body: { type: 'temporary' } });

    assert.equal((await admin(server, a.token, { action: 'update_passwords', adminPassword: a.adminPassword, newFamilyPassword: 'brand new' })).status, 200);
    assert.equal((await server.call('/api/recipes', { token: phone })).status, 401);
    assert.equal((await server.call('/api/recipes', { token: a.token })).status, 200, 'the device that made the change stays signed in');
    assert.equal((await server.call('/api/family-links/join', { method: 'POST', body: { token: link.token } })).status, 404);
    assert.equal((await login(server, 'alpha', a.password)).status, 401);
    assert.equal((await login(server, 'alpha', 'brand new')).status, 200);
});

test('password guessing is slowed down', async () => {
    const tries = new Map();
    const LOGIN_LIMITER = { async limit({ key }) { tries.set(key, (tries.get(key) || 0) + 1); return { success: tries.get(key) <= 10 }; } };
    const server = await createServer({ env: { LOGIN_LIMITER } });
    const a = await server.register('alpha');
    const from = (ip, password) => server.call('/api/auth/login', { method: 'POST', body: { familyName: 'alpha', password }, headers: { 'CF-Connecting-IP': ip } });
    for (let i = 0; i < 10; i++) assert.equal((await from('1.1.1.1', `guess ${i}`)).status, 401);
    assert.equal((await from('1.1.1.1', a.password)).status, 429);
    assert.equal((await from('2.2.2.2', a.password)).status, 200);
});

test('the app no longer keeps the family password on the device', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    assert.deepEqual(await device.db.authenticate('alpha', a.password), { success: true });
    await settle();
    for (const value of device.items.values()) assert.ok(!value.includes(a.password));
    assert.deepEqual(await device.db.authenticate('alpha', 'wrong'), { success: false, error: 'Family name or password is incorrect' });
});

const oldStorage = (family, token) => ({
    family_auth_token: token, current_family_id: family.id, current_family_name: family.name,
    family_sessions: JSON.stringify([{ id: family.id, name: family.name, token, password: family.password, isAdmin: false }])
});

test('a password saved by an older version is deleted, and used once if the sign-in had stopped working', async () => {
    const server = await createServer();
    const family = addFamily(server, 'Old Family', sha256);
    server.exec('INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?,?,1,1)', 'still-good', family.id);

    let device = await createDevice(server, { storage: oldStorage(family, 'still-good') });
    await device.db.upgradeSavedSessions();
    assert.equal(device.session(family.id).token, 'still-good');
    assert.equal(device.session(family.id).password, undefined);

    device = await createDevice(server, { storage: oldStorage(family, 'stopped-working') });
    device.online = false;
    await device.db.upgradeSavedSessions();
    assert.equal(device.session(family.id).password, family.password, 'kept while the server is out of reach');
    device.online = true;
    await device.db.upgradeSavedSessions();
    assert.notEqual(device.session(family.id).token, 'stopped-working');
    assert.equal(device.session(family.id).password, undefined);
    await device.db.syncDown();
    assert.equal((await device.db.getAllRecipes()).length, 1);
});

test('after a password change the app keeps the recipes and asks to sign in again', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    const saved = await device.db.upsertRecipe(sampleRecipe());
    await admin(server, a.token, { action: 'update_passwords', adminPassword: a.adminPassword, newFamilyPassword: 'brand new' });

    await device.db.syncDown();
    assert.deepEqual(device.db.getExpiredSessions().map((s) => s.name), ['alpha']);
    assert.equal((await device.db.getAllRecipes()).length, 1);
    await device.db.upsertRecipe({ ...saved, name: 'Edited while signed out' });

    await device.db.authenticate('alpha', 'brand new');
    await settle();
    assert.deepEqual(device.db.getExpiredSessions(), []);
    assert.equal((await server.call('/api/recipes', { token: a.token })).data[0].name, 'Edited while signed out');
});
