import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, sampleRecipe } from './helpers/server.mjs';

const page = readFileSync('index.html', 'utf8');
const ORIGIN = 'https://mykitchen.test';

// Stands in for Cloudflare's own file server
const createSite = () => {
    const ASSETS = { requests: [], fetch: async (request) => {
        ASSETS.requests.push(request);
        return request.headers.has('If-None-Match') ? new Response(null, { status: 304 }) : new Response(page, { headers: { 'Content-Type': 'text/html' } });
    } };
    return createServer({ env: { ASSETS } });
};
const shareLink = async (server, family, recipe) => {
    await server.call('/api/recipes', { method: 'POST', token: family.token, body: recipe });
    const { data } = await server.call(`/api/recipes/${recipe.id}/share`, { method: 'POST', token: family.token, body: recipe });
    return `/?recipeId=${recipe.id}&share=${data.shareToken || data.token}`;
};
const open = async (server, path, headers) => (await server.fetch(path, { headers })).text();

test('a shared recipe has its own title, text and photo in the preview', async () => {
    const server = await createSite();
    const family = await server.register('alpha');
    const link = await shareLink(server, family, sampleRecipe({ name: 'Mom\'s "Best" <Soup>', description: 'Warm & quick', image: 'https://old.example/api/images?key=abc.jpg' }));
    const html = await open(server, link, { 'If-None-Match': '"1"' });

    assert.match(html, /<title>Mom's &quot;Best&quot; &lt;Soup&gt; \| MyKitchen<\/title>/);
    assert.match(html, /og:description" content="Warm &amp; quick"/);
    assert.ok(html.includes(`og:image" content="${ORIGIN}/api/images?key=abc.jpg"`));
    assert.match(html, /name="robots" content="noindex"/);
    assert.equal(html.match(/<title>/g).length, 1);
    assert.ok(html.includes('id="root"') && html.includes('/index.tsx'));
});

test('text with $ signs or no photo is fine', async () => {
    const server = await createSite();
    const family = await server.register('alpha');
    const html = await open(server, await shareLink(server, family, sampleRecipe({ name: "$1 Noodles $&", description: '', image: 'data:image/png;base64,AAAA' })));
    assert.ok(html.includes('<title>$1 Noodles $&amp; | MyKitchen</title>'));
    assert.ok(html.includes(`og:image" content="${ORIGIN}/og-image.jpg"`));
});

test('everything else gets the page as it is', async () => {
    const server = await createSite();
    const family = await server.register('alpha');
    const recipe = sampleRecipe();
    const link = await shareLink(server, family, recipe);

    assert.equal(await open(server, '/'), page);
    assert.equal(await open(server, `/?recipeId=${recipe.id}&share=wrong`), page);
    assert.equal(await open(server, '/?temp_join=abc'), page);
    assert.equal((await server.fetch('/', { headers: { 'If-None-Match': '"1"' } })).status, 304);

    await server.call(`/api/recipes?id=${recipe.id}`, { method: 'DELETE', token: family.token });
    assert.equal(await open(server, link), page);
});

test('the page opens when the database is down', async () => {
    const server = await createSite();
    server.env.DB = { prepare() { throw new Error('D1 is down'); }, batch() { throw new Error('D1 is down'); } };
    assert.equal(await open(server, '/'), page);
    assert.equal(await open(server, '/?recipeId=1&share=2'), page);
});

test('the page has a description and a preview image that exists', () => {
    assert.match(page, /<meta name="description" content=".{50,}"/);
    const image = new URL(page.match(/og:image" content="([^"]+)"/)[1]);
    assert.ok(readFileSync(`public${image.pathname}`).length > 10000);
});
