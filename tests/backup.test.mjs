import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice, settle } from './helpers/app.mjs';

test('a backup brings everything back on an empty device', async () => {
    const server = await createServer();
    const old = await createDevice(server);
    const { db } = old;
    await db.upsertRecipe(sampleRecipe({ id: 'r1', shareToFamily: false }));
    await db.addReview({ id: 'v1', targetId: 'r1', targetType: 'recipe', rating: 8, date: 1 });
    await db.upsertMealPlan({ id: '2026-03-01_dinner', date: '2026-03-01', slot: 'dinner', recipeId: 'r1' });
    await db.upsertShoppingItem({ id: 'i1', text: '2 eggs', isChecked: true });
    await db.upsertRestaurant({ id: 'p1', familyId: 'private', name: 'Noodles', cuisineTags: [] }, { localOnly: true });
    await db.saveSettings({ theme: 'dark', autoSync: true, compactMobileView: true });
    db.saveAvailableIngredients(['rice']);
    db.safeSetItem('user_mistakes_r1', JSON.stringify([{ text: 'Less salt' }]));
    db.safeSetItem('archived_restaurants', '["p1"]');
    assert.deepEqual(await db.backup.describeDeviceOnlyData(), [
        "1 recipe that's only on this device", '1 planned meal', '1 shopping list item', '1 rating', '1 recipe with cooking notes', '1 place in Eat Out'
    ]);
    const file = JSON.stringify(await db.backup.createBackup());

    const fresh = await createDevice(server);
    const result = await fresh.db.backup.restoreBackup(file);
    assert.deepEqual([result.recipes, result.alreadyHere, result.other, result.settings.theme], [1, 0, 4, 'dark']);
    const { timestamp: t1, recipes: r1, ...before } = JSON.parse(file);
    const { timestamp: t2, recipes: r2, ...after } = JSON.parse(JSON.stringify(await fresh.db.backup.createBackup()));
    assert.deepEqual(after, before);
    assert.equal(r2[0].averageRating, 8);

    const again = await fresh.db.backup.restoreBackup(file);
    assert.deepEqual([again.recipes, again.alreadyHere, again.other], [0, 1, 0]);
});

test('backups from the older version can be imported', async () => {
    const server = await createServer();
    const device = await createDevice(server);
    const recipe = sampleRecipe({ id: 'old', mergedIds: ['old', 'twin'], reviews: [{ rating: 6, date: 1 }], tenantIds: ['gone'], familyId: 'gone' });
    const result = await device.db.backup.restoreBackup(JSON.stringify({ version: 1, recipes: [recipe], reviews: [], settings: { theme: 'light' } }));
    assert.equal(result.recipes, 1);
    const [saved] = await device.db.getAllRecipes();
    assert.equal(saved.shareToFamily, false, 'a recipe from a family this device is not in stays on the device');
    assert.equal(saved.mergedIds, undefined);
    assert.equal((await device.db.getReviewsForTarget('old')).length, 1);
    await assert.rejects(device.db.backup.restoreBackup('{"hello":1}'), /no recipes/);
});

test('importing puts family recipes back in the family, and never replaces a newer one', async () => {
    const server = await createServer();
    const a = await server.register('alpha');
    const device = await createDevice(server);
    await device.db.authenticate('alpha', a.password);
    await settle();
    const kept = await device.db.upsertRecipe(sampleRecipe({ id: 'kept' }));
    await device.db.upsertRecipe(sampleRecipe({ id: 'deleted-later', name: 'Bread' }));
    const file = JSON.stringify(await device.db.backup.createBackup());
    await device.db.deleteRecipe('deleted-later');
    await device.db.upsertRecipe({ ...kept, name: 'Newer name' });

    const result = await device.db.backup.restoreBackup(file);
    assert.deepEqual([result.recipes, result.alreadyHere], [1, 1]);
    const onServer = (await server.call('/api/recipes', { token: a.token })).data.map((r) => [r.name, r.deleted]).sort();
    assert.deepEqual(onServer, [['Bread', undefined], ['Newer name', undefined]]);
});

test("API keys stay out of a backup, and importing one doesn't remove them", async () => {
    const server = await createServer();
    const device = await createDevice(server);
    const features = { videoExtraction: true, fridgeScanning: false, ingredientNormalization: true, recipeSuggestions: true, voiceAssistant: true };
    await device.db.saveSettings({ theme: 'dark', ai: { enabled: true, apiKey: 'my-secret-key', instagramCookie: 'my-secret-cookie', features }, directoryBackup: { enabled: true, frequency: 'daily', folderName: 'Backups' } });
    const file = JSON.stringify(await device.db.backup.createBackup());
    assert.doesNotMatch(file, /my-secret|Backups/);
    assert.deepEqual(JSON.parse(file).settings.ai, { enabled: true, features });

    const { settings } = await device.db.backup.restoreBackup(file);
    assert.equal(settings.ai.apiKey, 'my-secret-key');
    assert.equal(settings.directoryBackup.folderName, 'Backups');
});
