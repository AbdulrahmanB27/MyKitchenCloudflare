import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from './helpers/server.mjs';
import { applyTidiedList } from '../utils/shopping.ts';

const PAGE = `<html><head><title>Lentil Soup</title><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Recipe', name: 'Lentil Soup', description: 'Warm', prepTime: 'PT10M', cookTime: 'PT1H5M', recipeYield: '6 servings',
    recipeIngredient: ['1 1/2 cups lentils', '½ onion', 'Salt'], recipeInstructions: [{ '@type': 'HowToStep', text: 'Simmer.' }, { '@type': 'HowToStep', text: 'Serve.' }]
})}</script></head><body></body></html>`;

// Stands in for the internet and keeps what was asked of it
function mockFetch(t, answer) {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        requests.push({ url: String(url), headers: new Headers(options.headers), body: options.body ? JSON.parse(options.body) : null });
        return answer(String(url));
    });
    return requests;
}
const gemini = (answer) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
const post = (server, path, body, headers) => server.call(path, { method: 'POST', body, headers });

test('without a key the AI features say what to do, and nothing is sent anywhere', async (t) => {
    const requests = mockFetch(t, () => new Response('', { status: 500 }));
    const server = await createServer();
    assert.equal((await server.call('/api/ai/status')).data.hasPreinstalledKey, false);
    for (const [path, body] of [
        ['/api/ai/scan-fridge', { imageBase64: 'AAAA', mimeType: 'image/jpeg' }],
        ['/api/ai/normalize-ingredients', { items: [{ text: 'Milk' }] }],
        ['/api/ai/suggest-meals', { availableIngredients: ['rice'] }],
        ['/api/ai/video-recipe', { textContent: 'Boil the pasta' }],
        ['/api/import/social', { url: 'https://www.youtube.com/watch?v=abcdefghijk' }]
    ]) {
        const { status, data } = await post(server, path, body);
        assert.equal(status, 503, path);
        assert.match(data.error, /Gemini key in Settings/, path);
    }
    assert.equal(requests.length, 0);
});

test("the site's key and a person's own key", async (t) => {
    const requests = mockFetch(t, () => gemini({ suggestions: [{ title: 'Fried rice' }] }));
    const server = await createServer({ env: { GEMINI_API_KEY: 'site-key' } });
    assert.equal((await server.call('/api/ai/status')).data.hasPreinstalledKey, true);

    const { data } = await post(server, '/api/ai/suggest-meals', { availableIngredients: ['rice'] });
    assert.equal(data.suggestions[0].title, 'Fried rice');
    assert.equal(requests[0].headers.get('x-goog-api-key'), 'site-key');
    assert.doesNotMatch(requests[0].url, /key=/); // An address ends up in logs

    await post(server, '/api/ai/suggest-meals', { availableIngredients: ['rice'] }, { 'x-gemini-api-key': 'own-key' });
    assert.equal(requests[1].headers.get('x-goog-api-key'), 'own-key');
});

test("the site's key can't be used without limit, a person's own can", async (t) => {
    mockFetch(t, () => gemini({ suggestions: [] }));
    const server = await createServer({ env: { GEMINI_API_KEY: 'site-key', LOGIN_LIMITER: { limit: async () => ({ success: false }) } } });
    const ask = (headers) => post(server, '/api/ai/suggest-meals', { availableIngredients: ['rice'] }, headers);
    assert.equal((await ask()).status, 429);
    assert.equal((await ask({ 'x-gemini-api-key': 'own-key' })).status, 200);
    assert.equal((await post(server, '/api/import/social', { url: 'https://recipes.example/soup' })).status, 429);
});

test('a recipe website is imported without a key, and only read once', async (t) => {
    const requests = mockFetch(t, () => new Response(PAGE, { headers: { 'Content-Type': 'text/html' } }));
    const server = await createServer();
    const { status, data } = await post(server, '/api/import/social', { url: 'https://recipes.example/lentil-soup?utm_source=x' });
    assert.equal(status, 200);
    assert.equal(data.recipe.name, 'Lentil Soup');
    assert.deepEqual([data.recipe.prepTime, data.recipe.cookTime, data.recipe.servings], [10, 65, 6]);
    assert.deepEqual(data.recipe.ingredients.map(i => [i.amount, i.unit, i.item]), [[1.5, 'cups', 'lentils'], [0.5, '', 'onion'], [0, '', 'Salt']]);
    assert.deepEqual(data.recipe.instructions.map(i => i.text), ['Simmer.', 'Serve.']);

    const read = requests.length;
    const again = await post(server, '/api/import/social', { url: 'https://recipes.example/lentil-soup' });
    assert.equal(again.data.cached, true);
    assert.equal(again.data.recipe.ingredients[0].amount, 1.5);
    assert.equal(requests.length, read);
    assert.equal(server.sql('SELECT source_key FROM social_recipe_cache').length, 1);
});

test('an uploaded clip becomes a recipe, also when the amounts come as text', async (t) => {
    const requests = mockFetch(t, () => gemini({ hasRecipe: true, confidence: 'high', recipe: { name: 'Pancakes', ingredients: [{ amount: '1 1/2', unit: 'cups', item: 'flour' }, { unit: 'none', item: 'Eggs' }], instructions: [{ text: 'Mix.' }] } }));
    const server = await createServer({ env: { GEMINI_API_KEY: 'site-key' } });
    const { data } = await post(server, '/api/ai/video-recipe', { mediaBase64: 'A'.repeat(5000), mimeType: 'video/mp4' });
    assert.deepEqual(data.recipe.ingredients.map(i => [i.amount, i.unit, i.item]), [[1.5, 'cups', 'flour'], [0, '', 'Eggs']]);
    assert.equal(requests[0].body.contents[0].parts[0].inlineData.mimeType, 'video/mp4');
});

test('a clip without a recipe is turned down with the reason', async (t) => {
    mockFetch(t, () => gemini({ hasRecipe: false, rejectionReason: 'This is a music video.' }));
    const server = await createServer({ env: { GEMINI_API_KEY: 'site-key' } });
    const { status, data } = await post(server, '/api/ai/video-recipe', { mediaBase64: 'AAAA', mimeType: 'video/mp4' });
    assert.equal(status, 200);
    assert.deepEqual([data.hasRecipe, data.recipe, data.rejectionReason], [false, null, 'This is a music video.']);
});

test('a wrong key is explained in plain words', async (t) => {
    mockFetch(t, () => new Response('{"error":{"message":"API key not valid"}}', { status: 400 }));
    const server = await createServer();
    const { data } = await post(server, '/api/ai/suggest-meals', { availableIngredients: ['rice'] }, { 'x-gemini-api-key': 'wrong' });
    assert.equal(data.error, "Gemini didn't accept the API key. Check it in Settings.");
});

test('tidying the shopping list keeps the recipe and the meal of what it left alone', () => {
    const list = [
        { id: '1', text: '2 cups Milk', structured: { amount: 2, unit: 'cups', item: 'Milk' }, isChecked: true, recipeId: 'r1', recipeName: 'Soup', planId: 'p1' },
        { id: '2', text: 'eggs', isChecked: false }, { id: '3', text: '3 Egg', isChecked: false }
    ];
    const [milk, eggs, ...rest] = applyTidiedList(list, [{ text: '2 cups milk', isChecked: true, category: 'Dairy' }, { text: '4 Eggs', isChecked: false, category: 'Dairy' }, { text: ' ' }]);
    assert.deepEqual(milk, { ...list[0], category: 'Dairy' });
    assert.deepEqual([eggs.structured, eggs.recipeId], [{ amount: 4, unit: '', item: 'Eggs' }, undefined]);
    assert.equal(rest.length, 0);
});

test('no API key is in the code, because anyone can read it on GitHub', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(file => /\.(tsx?|m?js|json|html|md|py|sql|toml|example|java|xml|yml|sh)$/.test(file));
    for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /AIza[\w-]{30,}|sk-(?:ant-|proj-)?[\w-]{30,}/, file);
});
