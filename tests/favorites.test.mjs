import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, sampleRecipe } from './helpers/server.mjs';
import { createDevice } from './helpers/app.mjs';

test("a favorite stays on this device and doesn't hide a family member's edit", async () => {
    const server = await createServer();
    const family = await server.register('alpha');
    const recipe = sampleRecipe();
    await server.call('/api/recipes', { method: 'POST', token: family.token, body: recipe });

    const mine = await createDevice(server);
    await mine.db.authenticate('alpha', family.password);
    await mine.db.syncDown();
    const before = await mine.db.getRecipe(recipe.id);

    // The other person's edit reaches the server, then I tap the heart and rate it before my next sync
    const edited = { ...before, name: 'Red Lentil Soup', updatedAt: Date.now() + 1 };
    await server.call('/api/recipes', { method: 'POST', token: family.token, body: edited });
    await new Promise(resolve => setTimeout(resolve, 5));
    await mine.db.upsertRecipe({ ...before, favorite: true }, { localOnly: true });
    await mine.db.addReview({ id: 'r1', targetId: recipe.id, targetType: 'recipe', rating: 4, date: Date.now() });
    await mine.db.syncDown();

    const after = await mine.db.getRecipe(recipe.id);
    assert.equal(after.name, 'Red Lentil Soup');
    assert.equal(after.favorite, true);
    assert.equal(after.averageRating, 4);
    assert.equal(after.reviewCount, 1);
});
