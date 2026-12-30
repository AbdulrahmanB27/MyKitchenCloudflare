import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice } from './helpers/app.mjs';

test('there is no built-in login', async () => {
    const device = await createDevice(await createServer());
    for (const password of ['test', 'testadmin']) assert.equal((await device.db.authenticate('test', password)).success, false);
    assert.equal(device.db.getSavedSessions().length, 0);
});

test('what someone saved in the old test family stays, as private recipes', async () => {
    const server = await createServer();
    const old = { id: 'test-family-id', name: 'Test Family', token: 'mock-test-token-isolated' };
    const device = await createDevice(server, { storage: {
        family_sessions: JSON.stringify([old]), family_auth_token: old.token, current_family_id: old.id, current_family_name: old.name
    } });
    const recipe = sampleRecipe({ familyId: old.id, tenantIds: [old.id] });
    await device.db.idb.put('recipes', recipe);

    await device.db.upgradeSavedSessions();
    await device.db.syncDown();

    const kept = await device.db.getRecipe(recipe.id);
    assert.equal(kept.name, 'Lentil Soup');
    assert.equal(kept.shareToFamily, false);
    assert.equal(kept.familyId, undefined);
    assert.equal(device.db.hasAuthToken(), false);
    assert.deepEqual(device.db.getSavedSessions(), []);
});
