import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

const save = (server, family, recipe) => server.call('/api/recipes', { method: 'POST', token: family.token, body: recipe });
const share = (server, token, recipe) => server.call(`/api/recipes/${recipe.id}/share`, { method: 'POST', token, body: recipe });
const open = (server, id, token) => server.call(token ? `/api/share/recipe?recipeId=${id}&token=${token}` : `/api/share?id=${id}`);

test('a recipe can only be read by its ID alone when somebody shared it', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe();
    await save(server, a, recipe);
    assert.equal((await open(server, recipe.id)).status, 404);

    const { data: link } = await share(server, a.token, recipe);
    assert.equal((await open(server, recipe.id, link.token)).data.name, 'Lentil Soup');
    assert.equal((await open(server, recipe.id)).data.name, 'Lentil Soup', 'links from February 2026 keep working');
    assert.equal((await open(server, recipe.id, 'made-up')).status, 404);
});

test('share links made by the older version keep working', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    // Shared without signing in: stored under "public"
    const loose = sampleRecipe({ name: 'Shared by a visitor' });
    server.exec("INSERT INTO recipes (id, family_id, name, share_to_family, data, updated_at) VALUES (?, 'public', ?, 0, ?, 1)", loose.id, loose.name, JSON.stringify(loose));
    server.exec("INSERT INTO recipe_share_links (token, family_id, recipe_id, created_at) VALUES ('t1', 'public', ?, 1)", loose.id);
    assert.equal((await open(server, loose.id, 't1')).data.name, 'Shared by a visitor');
    assert.equal((await open(server, loose.id)).data.name, 'Shared by a visitor');

    // Shared before signing in, then added to the family by the older version under the same ID
    const moved = sampleRecipe({ name: 'Now a family recipe' });
    server.exec("INSERT INTO recipe_share_links (token, family_id, recipe_id, created_at) VALUES ('t2', 'public', ?, 1)", moved.id);
    await save(server, a, moved);
    assert.equal((await open(server, moved.id, 't2')).data.name, 'Now a family recipe');
});

test('a shared recipe leaves out the family\'s own details', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe({ familyId: a.familyId, tenantIds: [a.familyId], favorite: true, lastCookedAt: 5 });
    await save(server, a, recipe);
    const { data: link } = await share(server, a.token, recipe);
    const { data } = await open(server, recipe.id, link.token);
    assert.ok(!JSON.stringify(data).includes(a.familyId));
    assert.equal(data.favorite, undefined);
    assert.equal(data.ingredients.length, 1);
});

test('a deleted recipe says it is gone', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe();
    await save(server, a, recipe);
    const { data: link } = await share(server, a.token, recipe);
    await server.call(`/api/recipes?id=${recipe.id}`, { method: 'DELETE', token: a.token });
    const res = await open(server, recipe.id, link.token);
    assert.equal(res.status, 404);
    assert.match(res.data.error, /deleted/);
});

test('a recipe can be shared and opened without signing in', async () => {
    const server = await createServer();
    const device = await createDevice(server);
    const recipe = await device.db.upsertRecipe(sampleRecipe({ shareToFamily: false }));
    const token = await device.db.shareRecipe(recipe.id);
    const shared = await device.db.getSharedRecipe(recipe.id, token);
    assert.equal(shared.name, 'Lentil Soup');
    assert.equal(shared.shareKey, undefined, 'the device\'s key is not passed on');

    // Sharing again shows the newest version, under the same link
    await device.db.upsertRecipe({ ...recipe, name: 'Better Soup' });
    assert.equal(await device.db.shareRecipe(recipe.id), token);
    assert.equal((await device.db.getSharedRecipe(recipe.id, token)).name, 'Better Soup');

    // Somebody who opened the link can't change what it shows
    for (const shareKey of [undefined, 'another device']) {
        const { data } = await share(server, undefined, { ...recipe, name: 'Prank', shareKey });
        assert.notEqual(data.token, token);
        assert.equal((await open(server, recipe.id, data.token)).data.name, 'Prank');
    }
    assert.equal((await device.db.getSharedRecipe(recipe.id, token)).name, 'Better Soup');
    assert.equal((await device.db.getSharedRecipe(recipe.id)).name, 'Better Soup');
    assert.equal(server.sql('SELECT COUNT(*) AS n FROM recipes')[0].n, 0, 'shared copies stay out of every family\'s recipes');
});

test('sharing without a sign-in leaves a family\'s recipe with the same ID alone', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe({ name: 'Secret sauce' });
    await save(server, a, recipe);
    assert.equal((await server.call(`/api/recipes/${recipe.id}/share`, { method: 'POST' })).status, 404);
    const { data: link } = await share(server, undefined, { ...recipe, name: 'Copycat' });
    assert.equal((await open(server, recipe.id, link.token)).data.name, 'Copycat');
    assert.equal((await server.call('/api/recipes', { token: a.token })).data[0].name, 'Secret sauce');
});

test('a device-only recipe stays out of the family\'s recipes when it is shared', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe({ shareToFamily: false });
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    await device.db.upsertRecipe({ ...recipe });
    const token = await device.db.shareRecipe(recipe.id);
    assert.equal((await device.db.getSharedRecipe(recipe.id, token)).name, 'Lentil Soup');
    assert.deepEqual((await server.call('/api/recipes', { token: a.token })).data, []);

    await device.db.upsertRecipe({ ...recipe, name: 'Better Soup' });
    assert.equal(await device.db.shareRecipe(recipe.id), token);
    assert.equal((await device.db.getSharedRecipe(recipe.id, token)).name, 'Better Soup');
});

test('a family cannot make a link to another family\'s recipe', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const recipe = sampleRecipe({ name: 'Secret sauce' });
    await save(server, a, recipe);
    assert.equal((await server.call(`/api/recipes/${recipe.id}/share`, { method: 'POST', token: b.token })).status, 404);
    // Sending their own recipe under that ID only shares their own
    const { data: link } = await share(server, b.token, { ...recipe, name: 'Copycat' });
    assert.equal((await open(server, recipe.id, link.token)).data.name, 'Copycat');
    assert.equal((await server.call('/api/recipes', { token: a.token })).data[0].name, 'Secret sauce');
});

test('a huge recipe is refused', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    assert.equal((await share(server, a.token, sampleRecipe({ image: 'x'.repeat(1_950_000) }))).status, 413);
    assert.equal((await share(server, undefined, sampleRecipe({ image: 'x'.repeat(1_500_000) }))).status, 200, 'a few photos kept inside the recipe fit');
});

const upload = (server, token, bytes, name, type) => {
    const form = new FormData();
    form.append('file', new File([bytes], name, { type }));
    return server.fetch('/api/images', { method: 'POST', token, raw: form });
};
const PNG = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);

test('only real photos can be uploaded, whatever the file calls itself', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const page = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    assert.equal((await upload(server, a.token, page, 'photo.png', 'image/png')).status, 415);
    assert.equal((await upload(server, a.token, new TextEncoder().encode('<svg/>'), 'a.svg', 'image/svg+xml')).status, 415);
    assert.equal((await upload(server, a.token, new Uint8Array(5 * 1024 * 1024 + 1), 'big.png', 'image/png')).status, 413);
    assert.equal((await upload(server, undefined, PNG, 'a.png', 'image/png')).status, 401);

    const res = await upload(server, a.token, PNG, 'page.html', 'text/html');
    const { key } = await res.json();
    assert.match(key, /^[a-f0-9]{64}\.png$/);

    for (const from of ['photo storage', 'the database']) {
        const image = await server.fetch(`/api/images?key=${key}`);
        assert.equal(image.headers.get('Content-Type'), 'image/png', from);
        assert.equal(image.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.deepEqual(new Uint8Array(await image.arrayBuffer()), PNG, from);
        await server.env.IMAGES.delete(key);
    }
});

test('a web page uploaded by an older version cannot run on the site', async () => {
    const server = await createServer();
    await server.env.IMAGES.put('old.html', new TextEncoder().encode('<script>1</script>'), { httpMetadata: { contentType: 'text/html' } });
    const res = await server.fetch('/api/images?key=old.html');
    assert.equal(res.headers.get('Content-Disposition'), 'attachment');
    assert.match(res.headers.get('Content-Security-Policy'), /sandbox/);
});

test('only the host can end a vote, and votes are checked', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const start = { method: 'POST', body: { restaurants: [{ id: 'r1', name: 'Noodles' }] } };
    assert.equal((await server.call('/api/vote_sessions', start)).status, 200, 'starting one takes no sign-in');
    const { data: vote } = await server.call('/api/vote_sessions', { ...start, token: a.token });
    assert.match(vote.accessCode, /^[A-Z]{4}$/);

    const cast = (body) => server.call('/api/votes', { method: 'POST', body: { sessionId: vote.id, deviceId: 'd1', restaurantId: 'r1', voteValue: 1, ...body } });
    assert.equal((await cast({})).status, 200);
    assert.equal((await cast({ voteValue: 100 })).status, 400);
    assert.equal((await cast({ restaurantId: 'nope' })).status, 400);

    const joined = await server.call(`/api/vote_sessions?code=${vote.accessCode}`);
    assert.equal(joined.data.votes.length, 1);
    assert.ok(!JSON.stringify(joined.data).includes(vote.hostKey), 'the host key is only told to the host');

    assert.equal((await server.call(`/api/vote_sessions?id=${vote.id}`, { method: 'DELETE' })).status, 403);
    server.exec('UPDATE vote_sessions SET created_at = 1 WHERE id = ?', vote.id);
    assert.equal((await server.call(`/api/vote_sessions?code=${vote.accessCode}`)).status, 404, 'a vote ends after a day');
    assert.equal((await server.call(`/api/vote_sessions?id=${vote.id}&hostKey=${vote.hostKey}`, { method: 'DELETE' })).status, 200);
});
