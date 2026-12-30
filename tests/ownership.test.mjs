import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

const recipesOf = async (server, family) => (await server.call('/api/recipes', { token: family.token })).data;

test('a family cannot overwrite another family\'s recipe', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const recipe = sampleRecipe();
    assert.equal((await server.call('/api/recipes', { method: 'POST', token: a.token, body: recipe })).status, 200);

    const attack = await server.call('/api/recipes', { method: 'POST', token: b.token, body: { ...recipe, name: 'Taken over' } });
    assert.equal(attack.status, 409);
    assert.equal(attack.data.code, 'id_taken');

    const [mine] = await recipesOf(server, a);
    assert.equal(mine.name, 'Lentil Soup');
    assert.equal(mine.familyId, a.familyId);
    assert.deepEqual(await recipesOf(server, b), []);
});

test('a family cannot delete another family\'s recipe', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const recipe = sampleRecipe();
    await server.call('/api/recipes', { method: 'POST', token: a.token, body: recipe });

    assert.equal((await server.call(`/api/recipes?id=${recipe.id}`, { method: 'DELETE', token: b.token })).status, 404);
    assert.equal((await recipesOf(server, a))[0].name, 'Lentil Soup');

    assert.equal((await server.call(`/api/recipes?id=${recipe.id}`, { method: 'DELETE', token: a.token })).status, 200);
    assert.equal((await recipesOf(server, a))[0].deleted, true);
});

test('a family can still edit its own recipe', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe();
    await server.call('/api/recipes', { method: 'POST', token: a.token, body: recipe });
    assert.equal((await server.call('/api/recipes', { method: 'POST', token: a.token, body: { ...recipe, name: 'Red Lentil Soup' } })).status, 200);
    const list = await recipesOf(server, a);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'Red Lentil Soup');
});

test('a recipe can move between two families, and old share links stop working', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const recipe = sampleRecipe();
    await server.call('/api/recipes', { method: 'POST', token: a.token, body: recipe });
    const { data: share } = await server.call(`/api/recipes/${recipe.id}/share`, { method: 'POST', token: a.token, body: recipe });
    await server.call(`/api/recipes?id=${recipe.id}`, { method: 'DELETE', token: a.token });

    assert.equal((await server.call('/api/recipes', { method: 'POST', token: b.token, body: recipe })).status, 200);
    assert.equal((await recipesOf(server, b))[0].name, 'Lentil Soup');
    assert.deepEqual(await recipesOf(server, a), []);
    assert.equal((await server.call(`/api/share/recipe?recipeId=${recipe.id}&token=${share.token}`)).status, 404);
});

test('two families can plan the same day without mixing up their meals', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const plan = { id: '2026-03-01_dinner', date: '2026-03-01', slot: 'dinner' };
    // A row saved by the older version, with no family in its ID
    server.exec('INSERT INTO meal_plans (id, family_id, date, slot, recipe_id, data, updated_at) VALUES (?,?,?,?,?,?,?)',
        plan.id, a.familyId, plan.date, plan.slot, 'old', JSON.stringify({ ...plan, recipeId: 'old' }), 1);

    await server.call('/api/plans', { method: 'POST', token: b.token, body: { ...plan, recipeId: 'from-b' } });
    assert.deepEqual((await server.call('/api/plans', { token: a.token })).data.map((p) => p.recipeId), ['old']);
    assert.deepEqual((await server.call('/api/plans', { token: b.token })).data.map((p) => p.recipeId), ['from-b']);

    await server.call('/api/plans', { method: 'POST', token: a.token, body: { ...plan, recipeId: 'new' } });
    assert.deepEqual((await server.call('/api/plans', { token: a.token })).data.map((p) => p.recipeId), ['new']);

    await server.call(`/api/plans?id=${plan.id}`, { method: 'DELETE', token: b.token });
    assert.equal((await server.call('/api/plans', { token: a.token })).data.length, 1);
    assert.equal((await server.call('/api/plans', { token: b.token })).data.length, 0);
});

test('a family cannot overwrite another family\'s place', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const b = await server.register('beta');
    const place = { id: 'place-1', name: 'Noodle Bar', cuisineTags: [] };
    await server.call('/api/restaurants', { method: 'POST', token: a.token, body: place });
    assert.equal((await server.call('/api/restaurants', { method: 'POST', token: b.token, body: { ...place, name: 'Taken over' } })).status, 409);
    assert.equal((await server.call('/api/restaurants', { token: a.token })).data[0].name, 'Noodle Bar');
});

test('a recipe shared before joining a family can be added to the family', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const recipe = sampleRecipe({ id: 'shared-before-joining', shareToFamily: false });
    server.exec("INSERT INTO recipes (id, family_id, name, tenant_id, data, updated_at) VALUES (?, 'public', ?, 'global', ?, 1)", recipe.id, recipe.name, JSON.stringify(recipe));

    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    await device.db.idb.put('recipes', recipe);
    await device.db.idb.put('meal_plans', { id: 'plan', date: '2026-03-01', slot: 'dinner', recipeId: recipe.id });
    await device.db.idb.put('reviews', { id: 'review', targetId: recipe.id, targetType: 'recipe', rating: 9, date: 1 });

    const saved = await device.db.upsertRecipe({ ...recipe, shareToFamily: true });
    assert.notEqual(saved.id, recipe.id);
    assert.deepEqual((await device.db.getAllRecipes()).map((r) => r.id), [saved.id]);
    assert.equal((await device.db.getMealPlans())[0].recipeId, saved.id);
    assert.equal((await device.db.getReviewsForTarget(saved.id)).length, 1);
    assert.deepEqual((await recipesOf(server, a)).map((r) => r.id), [saved.id]);
    assert.equal(server.sql("SELECT family_id FROM recipes WHERE id = ?", recipe.id)[0].family_id, 'public');
});

test('a recipe added offline is kept until it reaches the server', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();

    device.online = false;
    const recipe = sampleRecipe();
    await device.db.upsertRecipe({ ...recipe });
    device.online = true;
    await device.db.syncDown();
    assert.equal((await device.db.getAllRecipes()).length, 1, 'still on the device after a sync');

    await device.db.retrySync();
    await settle();
    assert.equal((await recipesOf(server, a)).length, 1);
    assert.equal((await device.db.getSyncQueue()).length, 0);
});

test('a recipe deleted offline does not come back', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    const saved = await device.db.upsertRecipe(sampleRecipe());

    device.online = false;
    await device.db.deleteRecipe(saved.id);
    device.online = true;
    await device.db.syncDown();
    assert.equal((await device.db.getAllRecipes()).length, 0);
    await device.db.retrySync();
    await settle();
    assert.equal((await recipesOf(server, a))[0].deleted, true);
});
