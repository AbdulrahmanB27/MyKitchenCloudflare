// The AI services: whose key is used, and what happens when a service is slow, busy, used up or refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from './helpers/server.mjs';
import { askedGemini, GEMINI, gemini, geminiError, mockInternet, reading, youtube } from './helpers/internet.mjs';
import { applyTidiedList } from '../utils/shopping.ts';

const KEY = { 'x-gemini-api-key': 'own-key' };
const MEALS = ['/api/ai/suggest-meals', { availableIngredients: ['rice'] }];
const VIDEO = ['/api/import/social', { url: 'https://www.youtube.com/watch?v=abcdefghijk' }];
const FEATURES = [
    MEALS, VIDEO,
    ['/api/ai/scan-fridge', { imageBase64: 'AAAA', mimeType: 'image/jpeg' }],
    ['/api/ai/normalize-ingredients', { items: [{ text: 'Milk' }] }],
    ['/api/ai/video-recipe', { textContent: 'Boil the pasta' }],
    ['/api/ai/video-recipe', { mediaBase64: 'AAAA', mimeType: 'video/mp4' }]
];
const post = (server, [path, body], headers = KEY) => server.call(path, { method: 'POST', body, headers });
const modelsAsked = (requests) => askedGemini(requests).map(({ url }) => url.match(/models\/([^:]+)/)[1]);
async function ask(t, answers, feature = MEALS, headers = KEY) {
    const requests = mockInternet(t, answers);
    const { status, data } = await post(await createServer(), feature, headers);
    return { ...data, status, requests };
}

test('without a key every AI feature says where to add one, and nothing is sent to an AI service', async (t) => {
    // AI Studio puts a key of its own in the environment. It isn't the person's, so it isn't used.
    const names = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
    const keys = Object.fromEntries(names.map(name => [name, 'site-key']));
    Object.assign(process.env, keys);
    t.after(() => names.forEach(name => delete process.env[name]));

    const requests = mockInternet(t, { ...youtube('Butter chicken', '1 kg chicken\n2 cups cream\n3 tomatoes'), [GEMINI]: gemini({}) });
    const server = await createServer({ env: keys });
    for (const feature of FEATURES) {
        const { data } = await post(server, feature, {});
        assert.equal(data.code, 'no_key', feature[0]);
        assert.match(data.error, /Add one in Settings/, feature[0]);
    }
    assert.equal(requests.filter(({ url }) => !url.includes('youtube.com')).length, 0);
    assert.doesNotMatch(JSON.stringify((await server.call('/api/ai/status')).data), /key/i);
});

test("a person's key goes to the AI service and nowhere else", async (t) => {
    const logged = [];
    for (const name of ['log', 'info', 'error']) t.mock.method(console, name, (...words) => logged.push(words.map(String).join(' ')));
    const requests = mockInternet(t, { ...youtube('Rice', 'Rice\n1 cup rice\n2 cups water\n1 tsp salt\nBoil the rice in the water with the salt.'), [GEMINI]: (_, count) => count === 1 ? geminiError(500, 'broken') : gemini(reading([['1 cup rice', 'rice', 1, 'cup'], ['2 cups water', 'water', 2, 'cups'], ['1 tsp salt', 'salt', 1, 'tsp']], [['Boil the rice in the water with the salt.']])) });
    console.warn.mock.restore();
    t.mock.method(console, 'warn', (...words) => logged.push(words.map(String).join(' ')));
    const server = await createServer();
    const { data } = await post(server, VIDEO);
    assert.equal(data.recipe.ingredients.length, 3);

    for (const { url, headers, body } of requests) {
        assert.doesNotMatch(url + JSON.stringify(body), /own-key/);
        assert.equal([...headers.values()].includes('own-key'), url.includes(GEMINI), url);
    }
    const tables = server.sql("SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => server.sql(`SELECT * FROM "${name}"`));
    assert.ok(server.sql('SELECT * FROM social_recipe_cache').length === 1 && logged.length > 0);
    assert.doesNotMatch(JSON.stringify([data, tables, logged]), /own-key/);
});

test('importing links without a key is limited, and with a key it is not', async (t) => {
    mockInternet(t, {});
    const server = await createServer({ env: { LOGIN_LIMITER: { limit: async () => ({ success: false }) } } });
    const link = ['/api/import/social', { url: 'https://recipes.example/soup' }];
    assert.equal((await post(server, link, {})).status, 429);
    assert.equal((await post(server, link)).status, 200);
});

for (const [name, answer, code, message, requests] of [
    ['a wrong key', () => geminiError(400, 'API key not valid. Please pass a valid API key.', [{ reason: 'API_KEY_INVALID' }]), 'bad_key', /didn't accept your API key/, 1],
    ['a key that Google blocked because it leaked', () => geminiError(403, 'Your API key was reported as leaked. Please use another API key.'), 'bad_key', /has blocked this Gemini key/, 1],
    ["a country without Gemini", () => geminiError(400, 'User location is not supported for the API use.'), 'place', /Pick another service/, 1],
    ["today's free requests used up on every model", () => geminiError(429, 'Quota exceeded', [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }]), 'limit', /used up today's free Gemini requests/, 3],
    ['a service that stays busy', () => geminiError(503, 'The model is overloaded'), 'busy', /busy right now/, 6],
    ['an answer that was cut off', () => gemini('{"suggestions": [{"title": "Fri', 'MAX_TOKENS'), 'unreadable', /was cut off/, 3],
    ["an answer that isn't readable", () => gemini('Sure! Here are some ideas'), 'unreadable', /couldn't be read/, 3],
    ['an answer that was blocked', () => gemini('', 'SAFETY'), 'blocked', /wouldn't copy this/, 3]
]) {
    test(`${name} is explained in plain words`, async (t) => {
        const result = await ask(t, { [GEMINI]: answer });
        assert.deepEqual([result.status, result.code], [502, code]);
        assert.match(result.error, message);
        assert.equal(askedGemini(result.requests).length, requests);
    });
}

test('another model steps in when one is used up, retired or busy', async (t) => {
    const problems = [geminiError(429, 'Quota exceeded', [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }]), geminiError(404, 'is no longer available')];
    const result = await ask(t, { [GEMINI]: (_, count) => problems[count - 1] ?? gemini({ suggestions: [{ title: 'Fried rice' }] }) });
    assert.equal(result.suggestions[0].title, 'Fried rice');
    assert.equal(new Set(modelsAsked(result.requests)).size, 3);
});

test("Google's newest model is used when all the app's own are gone", async (t) => {
    const result = await ask(t, { [GEMINI]: ({ url }) => url.includes('gemini-flash-latest') ? gemini({ suggestions: [{ title: 'Fried rice' }] }) : geminiError(404, 'not found') });
    assert.equal(result.suggestions[0].title, 'Fried rice');
});

test('a limit per minute is waited out when it is short', async (t) => {
    const result = await ask(t, { [GEMINI]: (_, count) => count <= 3 ? geminiError(429, 'Quota exceeded', [{ retryDelay: '0.1s' }]) : gemini({ suggestions: [{ title: 'Fried rice' }] }) });
    assert.equal(result.suggestions[0].title, 'Fried rice');
});

test('a slow video keeps the connection open, stops in time and is never guessed', async (t) => {
    const requests = mockInternet(t, { ...youtube('Butter chicken', 'My best one yet!'), [GEMINI]: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
    const server = await createServer();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const response = await server.fetch(VIDEO[0], { method: 'POST', body: VIDEO[1], headers: KEY });
    let text = '', isDone = false, seconds = 0;
    const reader = response.body.getReader();
    const read = (async () => { for (let part; !(part = await reader.read()).done;) text += new TextDecoder().decode(part.value); isDone = true; })();
    while (!isDone && seconds < 1000) {
        for (let i = 0; i < 20; i++) await new Promise(setImmediate);
        t.mock.timers.tick(1000);
        seconds++;
    }
    await read;
    assert.ok(seconds < 190, `took ${seconds} seconds`);
    assert.match(text, /^ {10,}\{/); // A space every few seconds
    const data = JSON.parse(text);
    assert.deepEqual([data.code, data.recipe], ['timeout', undefined]);
    assert.ok(askedGemini(requests).length >= 2); // Another model got a try too
});

test('Gemini gets the question the way its newest models want it', async (t) => {
    const { requests } = await ask(t, { [GEMINI]: gemini({ said: [] }) }, ['/api/ai/video-recipe', { mediaBase64: 'AAAA', mimeType: 'video/mp4' }]);
    const { generationConfig, contents, systemInstruction } = askedGemini(requests)[0].body;
    assert.deepEqual(contents[0].parts[0].inlineData, { mimeType: 'video/mp4', data: 'AAAA' });
    assert.equal(generationConfig.responseMimeType, 'application/json');
    assert.ok(generationConfig.responseJsonSchema.required.includes('said'));
    assert.equal(generationConfig.temperature, undefined);
    assert.match(systemInstruction.parts[0].text, /Write only what you can hear, read or see/);
});

test("OpenAI and Claude work with the person's own key, but can't watch videos", async (t) => {
    const openai = { 'x-ai-provider': 'openai', 'x-openai-api-key': 'own-openai' };
    const claude = { 'x-ai-provider': 'claude', 'x-claude-api-key': 'own-claude' };
    const meals = JSON.stringify({ suggestions: [{ title: 'Fried rice' }] });

    const first = await ask(t, { 'api.openai.com': Response.json({ choices: [{ finish_reason: 'stop', message: { content: meals } }] }) }, MEALS, openai);
    assert.equal(first.suggestions[0].title, 'Fried rice');
    assert.equal(first.requests[0].headers.get('authorization'), 'Bearer own-openai');
    assert.equal(first.requests[0].body.response_format.json_schema.strict, true);
    t.mock.restoreAll();

    const second = await ask(t, { 'api.anthropic.com': Response.json({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: meals }] }) }, MEALS, claude);
    assert.equal(second.suggestions[0].title, 'Fried rice');
    assert.equal(second.requests[0].headers.get('x-api-key'), 'own-claude');
    t.mock.restoreAll();

    const broke = await ask(t, { 'api.openai.com': Response.json({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }, { status: 429 }) }, MEALS, openai);
    assert.equal(broke.code, 'no_credit');
    t.mock.restoreAll();

    const clip = await ask(t, {}, ['/api/ai/video-recipe', { mediaBase64: 'AAAA', mimeType: 'video/mp4' }], openai);
    assert.deepEqual([clip.code, clip.requests.length], ['no_key', 0]);
    assert.match(clip.error, /Only Gemini can watch a video/);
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

test('tidying the shopping list never loses an item or adds one', () => {
    const list = ['2 cups milk', 'chicken breasts', 'chicken thighs', 'حليب'].map((text, i) => ({ id: String(i), text, isChecked: false }));
    const tidied = applyTidiedList(list, [{ text: '2 cups milk' }, { text: '4 chicken breasts' }, { text: 'Paper towels' }]);
    assert.deepEqual(tidied.map(item => item.text), ['2 cups milk', '4 chicken breasts', 'chicken thighs', 'حليب']);
});

test('no API key is in the code, because anyone can read it on GitHub', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(file => /\.(tsx?|m?js|json|html|md|py|sql|toml|example|java|xml|yml|sh)$/.test(file));
    for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /AIza[\w-]{30,}|sk-(?:ant-|proj-)?[\w-]{30,}/, file);
});
