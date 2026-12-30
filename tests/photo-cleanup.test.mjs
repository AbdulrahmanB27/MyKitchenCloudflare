import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

let serial = 0;
async function addPhoto(server, token, scope = 'family') {
    const form = new FormData();
    form.append('file', new File([Uint8Array.from([0xFF, 0xD8, 0xFF, ++serial, serial])], 'a.jpg', { type: 'image/jpeg' }));
    if (scope) form.append('scope', scope);
    return (await (await server.fetch('/api/images', { method: 'POST', token, raw: form })).json()).key;
}
const makeOld = (server) => server.exec('UPDATE image_owners SET created_at = 1');
const admin = (server, family, action, body = {}) => server.call('/api/admin', { method: 'POST', token: family.token, body: { action, adminPassword: family.adminPassword, ...body } });
const unused = async (server, family) => (await admin(server, family, 'image_stats')).data.unusedImages.map((i) => i.key).sort();
const save = (server, family, recipe) => server.call('/api/recipes', { method: 'POST', token: family.token, body: recipe });
const url = (key) => `/api/images?key=${key}`;

test('clean-up only lists this family\'s own photos that nothing uses', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const [cover, step, place, shared, spare] = await Promise.all([1, 2, 3, 4, 5].map(() => addPhoto(server, a.token)));
    const othersSpare = await addPhoto(server, b.token);
    const onDevice = await addPhoto(server, a.token, 'device');
    const fromOldApp = await addPhoto(server, a.token, null);
    await server.env.IMAGES.put('no-owner.jpg', Uint8Array.from([1]), {});
    server.exec("INSERT INTO images (key, content_type, size, created_at) VALUES ('no-owner.jpg', 'image/jpeg', 1, 1)");

    await save(server, a, sampleRecipe({ image: url(cover), instructions: [{ id: 's', text: 'Stir', image: url(step) }] }));
    await server.call('/api/restaurants', { method: 'POST', token: a.token, body: { id: 'p', name: 'Noodles', image: url(place) } });
    const loose = sampleRecipe({ shareToFamily: false, image: url(shared) });
    await server.call(`/api/recipes/${loose.id}/share`, { method: 'POST', token: a.token, body: loose });

    assert.deepEqual(await unused(server, a), [], 'new photos are left alone for 30 days');
    makeOld(server);
    assert.deepEqual(await unused(server, a), [spare]);

    // Asking for everything still only deletes the unused one
    const all = [cover, step, place, shared, spare, othersSpare, onDevice, fromOldApp, 'no-owner.jpg'];
    assert.equal((await admin(server, a, 'cleanup_images', { keys: all })).data.deletedCount, 1);
    assert.deepEqual(all.filter((key) => !server.env.IMAGES.objects.has(key)), [spare]);
});

test('an older app that cleans without a list deletes nothing', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    await addPhoto(server, a.token);
    makeOld(server);
    assert.equal((await admin(server, a, 'cleanup_images')).status, 400);
    assert.equal(server.env.IMAGES.objects.size, 1);
});

test('a photo stays when its recipe moves from the family to one device', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    const key = await addPhoto(server, a.token);
    const recipe = await device.db.upsertRecipe(sampleRecipe({ image: url(key) }));
    await device.db.deleteRecipe(recipe.id, { keepReviews: true });
    await device.db.upsertRecipe({ ...recipe, shareToFamily: false, familyId: undefined });
    await settle();
    makeOld(server);
    assert.deepEqual(await unused(server, a), []);
    assert.ok((await device.db.getImageKeysOnDevice()).has(key));
});

test('a photo stays while another family still uses it', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const key = await addPhoto(server, a.token);
    await save(server, b, sampleRecipe({ image: url(key) }));
    makeOld(server);
    assert.deepEqual(await unused(server, a), []);
});
