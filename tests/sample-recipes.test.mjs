import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createSampleRecipes } from '../utils/sampleRecipes.ts';

test('the sample recipes are complete and stay private', () => {
    const recipes = createSampleRecipes();
    assert.equal(recipes.length, 5);
    for (const recipe of recipes) {
        assert.ok(existsSync(`public${recipe.image}`), recipe.image);
        assert.ok(recipe.ingredients.length >= 5 && recipe.instructions.length >= 5, recipe.name);
        assert.equal(recipe.shareToFamily, false);
        assert.equal(new Set([...recipe.ingredients, ...recipe.instructions].map(part => part.id)).size, recipe.ingredients.length + recipe.instructions.length);
    }
    assert.notEqual(createSampleRecipes()[0].id, recipes[0].id);
});
