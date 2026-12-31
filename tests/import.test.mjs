// Imports hold only what the post, video, page or photo says. The AI's answers here are made up on purpose, to see what gets through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './helpers/server.mjs';
import { askedGemini, GEMINI, gemini, instagram, mockInternet, reading, youtube, notes } from './helpers/internet.mjs';

const KEY = { 'x-gemini-api-key': 'own-key' };
const REEL = 'https://www.instagram.com/reel/ABCDEFG/';
const VIDEO = 'https://www.youtube.com/watch?v=abcdefghijk';

async function importFrom(t, answers, body, headers = KEY) {
    const requests = mockInternet(t, answers);
    const server = await createServer();
    const { data } = await server.call('url' in body ? '/api/import/social' : '/api/ai/video-recipe', { method: 'POST', body, headers });
    return { ...data, requests, server };
}
const lines = ({ recipe }) => recipe.ingredients.map(({ amount, unit, item }) => [amount, unit, item].filter(Boolean).join(' '));
const steps = ({ recipe }) => recipe.instructions.map(step => step.text);

const FULL = `Garlic lemon chicken 🍋

Ingredients:
4 chicken thighs
2 tbsp olive oil
3 cloves garlic, minced
1/2 lemon
Salt to taste

Method:
1. Season the chicken with salt.
2. Fry it in the olive oil for 6 minutes on each side.
3. Add the garlic and cook for 1 minute.
4. Squeeze the lemon over it and serve.

Serves 2 #chicken #easydinner`;
const FULL_READING = reading(
    [['4 chicken thighs', 'chicken thighs', 4], ['2 tbsp olive oil', 'olive oil', 2, 'tbsp'], ['3 cloves garlic, minced', 'garlic, minced', 3, 'cloves'], ['1/2 lemon', 'lemon', 0.5], ['Salt to taste', 'Salt to taste']],
    [['Season the chicken with salt.'], ['Fry it in the olive oil for 6 minutes on each side.'], ['Add the garlic and cook for 1 minute.'], ['Squeeze the lemon over it and serve.']],
    { name: 'Garlic lemon chicken', servings: 2, servingsQuote: 'Serves 2' }
);

test('a full recipe comes through whole', async (t) => {
    const result = await importFrom(t, { ...instagram(FULL), [GEMINI]: gemini(FULL_READING) }, { url: REEL });
    assert.deepEqual(lines(result), ['4 chicken thighs', '2 tbsp olive oil', '3 cloves garlic, minced', '0.5 lemon', 'Salt to taste']);
    assert.deepEqual(steps(result), ['Season the chicken with salt.', 'Fry it in the olive oil for 6 minutes on each side.', 'Add the garlic and cook for 1 minute.', 'Squeeze the lemon over it and serve.']);
    assert.deepEqual([result.recipe.name, result.recipe.servings, result.leftOut, result.basis, result.needsClip], ['Garlic lemon chicken', 2, 0, 'text', undefined]);
    assert.equal(result.recipe.source.author, 'cook');
});

test("steps and ingredients that aren't in the source are left out", async (t) => {
    const answer = structuredClone(FULL_READING);
    answer.ingredients.push({ quote: '1 tsp smoked paprika', item: 'smoked paprika', amount: 1, unit: 'tsp', section: null });
    answer.steps.splice(1, 0, { quote: 'Preheat the oven to 400°F.', text: 'Preheat the oven to 400°F.', section: null });
    answer.steps.push({ quote: 'Rest for 10 minutes under foil.', text: 'Rest for 10 minutes under foil.', section: null });
    const result = await importFrom(t, { ...instagram(FULL), [GEMINI]: gemini(answer) }, { url: REEL });
    assert.equal(lines(result).length, 5);
    assert.equal(steps(result).length, 4);
    assert.doesNotMatch(JSON.stringify(result.recipe), /paprika|oven|foil/i);
    assert.equal(result.leftOut, 3);
});

test("made-up times, servings and amounts aren't taken over", async (t) => {
    const answer = structuredClone(FULL_READING);
    Object.assign(answer, { prepTime: 10, prepTimeQuote: null, cookTime: 25, cookTimeQuote: 'cook for 25 minutes', servings: 4, servingsQuote: 'Serves 2' });
    answer.ingredients[1].amount = 3; // The caption says 2
    answer.ingredients[4] = { quote: 'Salt to taste', item: 'Salt', amount: 1, unit: 'tsp', section: null };
    answer.steps[1].text = 'Fry it in the olive oil for 8 minutes on each side until golden and crisp.';
    const result = await importFrom(t, { ...instagram(FULL), [GEMINI]: gemini(answer) }, { url: REEL });
    const { prepTime, cookTime, servings, nutrition } = result.recipe;
    assert.deepEqual([prepTime, cookTime, servings, nutrition], [undefined, undefined, undefined, undefined]);
    assert.deepEqual(lines(result), ['4 chicken thighs', '2 tbsp olive oil', '3 cloves garlic, minced', '0.5 lemon', 'Salt']);
    assert.equal(steps(result)[1], 'Fry it in the olive oil for 6 minutes on each side.');
    assert.ok(result.missingDetails.includes('How many it serves'));
});

test("lines come out the way the source writes them", async (t) => {
    const caption = 'SPICED RICE BOWL!\nIngredients:\n2/3 cup rice\n6 garlic cloves, sliced\nzest of ½ lemon\nSalt to taste\nPinch of saffron\n1 NOS CUCUMBER\nFor the dressing:\n3 tbsp yogurt\nSalt to taste\nBoil the rice with the garlic, then stir in the yogurt, the zest and the salt.';
    const answer = reading([['2/3 cup rice', 'rice', 0.66, 'cup'], ['6 garlic cloves, sliced', 'garlic cloves, sliced', 6, 'cloves'], ['zest of ½ lemon', 'zest of ½ lemon', 0.5, 'lemon'], ['Salt to taste', 'Salt'], ['pinch of saffron', 'saffron', 1, 'pinch'], ['1 NOS CUCUMBER', 'CUCUMBER', 1, 'NOS'], ['3 tbsp yogurt', '3 tbsp yogurt', 3, 'tbsp'], ['Salt to taste', 'Salt']], [['Boil the rice with the garlic, then stir in the yogurt, the zest and the salt.']], { name: 'SPICED RICE BOWL!' });
    answer.ingredients.forEach((line, i) => { line.section = i < 6 ? 'Ingredients:' : 'For the dressing:'; });
    const result = await importFrom(t, { ...instagram(caption), [GEMINI]: gemini([answer]) }, { url: REEL });
    assert.deepEqual(lines(result), ['0.667 cup rice', '6 garlic cloves, sliced', 'zest of ½ lemon', 'Salt', '1 pinch saffron', '1 CUCUMBER', '3 tbsp yogurt', 'Salt']);
    assert.deepEqual(result.recipe.ingredients.map(line => line.section), [undefined, undefined, undefined, undefined, undefined, undefined, 'For the dressing', 'For the dressing']);
    assert.equal(result.recipe.name, 'Spiced Rice Bowl');
    assert.ok(result.missingDetails.includes('How much: Salt'));
});

test("a caption that only names a dish has no recipe, and the AI isn't asked", async (t) => {
    const result = await importFrom(t, { ...instagram('Creamy garlic chicken pasta 😍🔥'), [GEMINI]: gemini(FULL_READING) }, { url: REEL });
    assert.deepEqual([result.hasRecipe, result.recipe, result.needsClip], [false, null, true]);
    assert.match(result.rejectionReason, /upload it here, or paste the text/);
    assert.equal(askedGemini(result.requests).length, 0);
});

test('a longer caption without a recipe has none either, whatever the AI says', async (t) => {
    const caption = 'You NEED to make this creamy garlic chicken pasta tonight, my husband asked for seconds 😍 Comment PASTA and I send you the recipe!';
    const invented = reading([['creamy garlic chicken pasta', 'chicken breast', 2], ['garlic', 'garlic', 4, 'cloves'], ['pasta', 'pasta', 12, 'oz'], ['creamy', 'heavy cream', 1, 'cup']], [['make this creamy garlic chicken pasta', 'Boil the pasta until al dente, then sear the chicken for 6 minutes per side.']]);
    const result = await importFrom(t, { ...instagram(caption), [GEMINI]: gemini(invented) }, { url: REEL });
    assert.equal(result.hasRecipe, false);
    assert.equal(result.needsClip, true);
});

test("a caption with ingredients but no steps keeps the ingredients and says that the steps are missing", async (t) => {
    const caption = 'Banana oat pancakes!\n2 bananas\n1 cup oats\n2 eggs\n1 tsp cinnamon\nSo easy, watch till the end!';
    const answer = reading([['2 bananas', 'bananas', 2], ['1 cup oats', 'oats', 1, 'cup'], ['2 eggs', 'eggs', 2], ['1 tsp cinnamon', 'cinnamon', 1, 'tsp']], [['Blend everything until smooth.'], ['Cook on medium heat for 2 minutes per side.']]);
    const result = await importFrom(t, { ...instagram(caption), [GEMINI]: gemini(answer) }, { url: REEL });
    assert.deepEqual(lines(result), ['2 bananas', '1 cup oats', '2 eggs', '1 tsp cinnamon']);
    assert.deepEqual([steps(result), result.leftOut, result.needsClip], [[], 2, true]);
    assert.ok(result.missingDetails.includes('The steps'));
    assert.equal(result.server.sql('SELECT * FROM social_recipe_cache').length, 0); // Half a recipe isn't kept for the next person
});

test("a post that isn't about food is turned down", async (t) => {
    const caption = 'Our cat Biscuit turned 3 today! He got 2 new toys and 1 very long nap in the sun. Thank you all for the birthday wishes.';
    const result = await importFrom(t, { ...instagram(caption), [GEMINI]: gemini(reading([], [], { found: 'not_food' })) }, { url: REEL });
    assert.deepEqual([result.hasRecipe, result.rejectionReason, result.needsClip], [false, "This isn't about food.", undefined]);
});

test('a description with 8 ingredients and only the baking time is completed from the video', async (t) => {
    const description = 'Meat sauce\n1 lb ground beef\n1 onion, diced\n2 tablespoons tomato paste\n1 (28 oz) can crushed tomatoes\nFilling\n15 oz ricotta cheese\n1 egg\nAssembly\n12 lasagna noodles\n4 cups mozzarella\nBake at 375°F, covered, for 35 minutes. Allow to rest for 15 minutes.';
    const ingredients = [['1 lb ground beef', 'ground beef', 1, 'lb'], ['1 onion, diced', 'onion, diced', 1], ['2 tablespoons tomato paste', 'tomato paste', 2, 'tablespoons'], ['1 (28 oz) can crushed tomatoes', 'crushed tomatoes', 28, 'oz'], ['15 oz ricotta cheese', 'ricotta cheese', 15, 'oz'], ['1 egg', 'egg', 1], ['12 lasagna noodles', 'lasagna noodles', 12], ['4 cups mozzarella', 'mozzarella', 4, 'cups']];
    const bake = ['Bake at 375°F, covered, for 35 minutes.'];
    const fromText = reading(ingredients, [['Prepare the meat sauce by cooking the ground beef with the onion.'], ['Layer the noodles, sauce, ricotta and mozzarella.'], bake, ['Allow to rest for 15 minutes.']], { prepTime: 10, cookTime: 55, servings: 8 });
    const fromVideo = {
        ...notes({ said: ['0:12 brown the ground beef with the onion', '1:40 stir in the tomato paste and the crushed tomatoes and let it simmer', '4:02 mix the ricotta with the egg and some parsley', '6:30 layer the noodles, the sauce, the ricotta and the mozzarella', '9:10 bake it for 35 minutes'], shown: ['0:14 put ground beef in the pan', '8:30 cover the dish with foil'] }),
        ...reading([['brown the ground beef with the onion', 'ground beef'], ['mix the ricotta with the egg and some parsley', 'fresh parsley'], ['mix the ricotta with the egg and some parsley', 'ricotta']], [['brown the ground beef with the onion', 'Brown the ground beef with the onion.'], ['stir in the tomato paste and the crushed tomatoes and let it simmer', 'Stir in the tomato paste and the crushed tomatoes and let it simmer.'], ['mix the ricotta with the egg and some parsley', 'Mix the ricotta with the egg and some parsley.'], ['layer the noodles, the sauce, the ricotta and the mozzarella', 'Layer the noodles, the sauce, the ricotta and the mozzarella.'], ['bake it for 35 minutes', 'Bake it for 35 minutes.']])
    };
    const result = await importFrom(t, { ...youtube('Homemade lasagna', description, 800), [GEMINI]: (request, count) => gemini(count === 1 ? fromText : fromVideo) }, { url: VIDEO });

    const asked = askedGemini(result.requests);
    assert.equal(asked.length, 3); // The description, the notes on the video and the recipe from those notes
    assert.equal(asked[1].body.contents[0].parts[0].fileData.fileUri, VIDEO);
    assert.match(asked[2].body.contents[0].parts[0].text, /4:02 said: mix the ricotta with the egg/);
    assert.match(asked[2].body.contents[0].parts[0].text, /8:30 shown: cover the dish/);
    assert.doesNotMatch(asked[2].body.contents[0].parts[0].text, /put ground beef in the pan/); // It was said too, and better
    assert.doesNotMatch(asked[2].body.contents[0].parts[0].text, /375°F/); // Or the AI copies the description's few steps again
    assert.deepEqual([lines(result).length, lines(result)[0], lines(result)[8]], [9, '1 lb ground beef', 'parsley']); // The description's lines with their amounts, and what only the video names
    assert.deepEqual(steps(result), ['Brown the ground beef with the onion.', 'Stir in the tomato paste and the crushed tomatoes and let it simmer.', 'Mix the ricotta with the egg and some parsley.', 'Layer the noodles, the sauce, the ricotta and the mozzarella.', 'Bake at 375°F, covered, for 35 minutes.', 'Allow to rest for 15 minutes.']);
    assert.deepEqual([result.basis, result.recipe.prepTime, result.recipe.servings], ['video', undefined, undefined]);
    assert.equal(result.evidence[result.recipe.instructions[2].id].at, '4:02');
});

test("a silent video's steps are taken from what it shows", async (t) => {
    const video = notes({ written: ['0:09 Boil', '0:11 Oil'], shown: ['0:09 boil the shrimp in a pot', '0:11 pour oil into a pan', '0:12 brown breadcrumbs in the oil', '0:21 add cheese to the pasta and the shrimp'] });
    const recipe = reading([['boil the shrimp in a pot', 'shrimp'], ['pour oil into a pan', 'oil', 2, 'tbsp'], ['brown breadcrumbs in the oil', 'breadcrumbs'], ['add cheese to the pasta and the shrimp', 'cheese'], ['pasta', 'pasta']],
        [['boil the shrimp in a pot', 'Boil the shrimp in a pot.'], ['pour oil into a pan', 'Pour oil into a pan.'], ['brown breadcrumbs in the oil', 'Brown the breadcrumbs in the oil.'], ['add cheese to the pasta and the shrimp', 'Add cheese to the pasta and the shrimp.'], ['Garnish with parsley.']]);
    const result = await importFrom(t, { ...youtube('30-second shrimp pasta', '', 28), [GEMINI]: (_, count) => gemini(count === 1 ? video : recipe) }, { url: VIDEO });
    assert.deepEqual(lines(result), ['shrimp', 'oil', 'breadcrumbs', 'cheese', 'pasta']); // Nobody said how much oil
    assert.deepEqual(steps(result), ['Boil the shrimp in a pot.', 'Pour oil into a pan.', 'Brown the breadcrumbs in the oil.', 'Add cheese to the pasta and the shrimp.']);
    assert.equal(result.leftOut, 1);
});

test("a video that can't be watched is never guessed from its title", async (t) => {
    const result = await importFrom(t, { ...youtube('How to make butter chicken', 'My favorite! Subscribe for more.'), [GEMINI]: () => Response.json({ error: { code: 403, message: 'The caller does not have permission' } }, { status: 403 }) }, { url: VIDEO });
    assert.equal(result.code, 'cant_open');
    assert.match(result.error, /Upload the clip or paste the recipe's text/);
    assert.equal(result.recipe, undefined);
});

test("lines from after a video's end aren't believed", async (t) => {
    const answer = { ...notes({ said: ['0:05 mash two bananas', '0:20 add one cup of oats and an egg', '3:10 bake for 20 minutes'] }),
        ...reading([['mash two bananas', 'bananas', 2], ['add one cup of oats and an egg', 'oats', 1, 'cup'], ['an egg', 'egg', 1]], [['mash two bananas', 'Mash the bananas.'], ['add one cup of oats and an egg', 'Add the oats and an egg.'], ['bake for 20 minutes', 'Bake for 20 minutes.']]) };
    const result = await importFrom(t, { ...youtube('Banana cookies', '', 45), [GEMINI]: gemini(answer) }, { url: VIDEO });
    assert.deepEqual(lines(result), ['2 bananas', '1 cup oats', '1 egg']);
    assert.deepEqual(steps(result), ['Mash the bananas.', 'Add the oats and an egg.']);
});

test("the source's language stays, and a translation is put back", async (t) => {
    const caption = 'كبسة دجاج\nالمقادير:\n١ دجاجة كاملة\n٢ كوب رز مغسول\n١ بصل مفروم\n٣ ملاعق زيت\nالطريقة:\nنحمس البصل في الزيت لين يذبل.\nنضيف الدجاج ونقلبه ١٥ دقيقة.\nنضيف الرز والماء ونطبخه ٢٠ دقيقة.';
    const answer = reading(
        [['١ دجاجة كاملة', 'whole chicken', 1], ['٢ كوب رز مغسول', 'رز مغسول', 2, 'كوب'], ['١ بصل مفروم', 'chopped onion', 1], ['٣ ملاعق زيت', 'زيت', 3, 'ملاعق'], ['ملعقة ملح', 'ملح', 1, 'ملعقة']],
        [['نحمس البصل في الزيت لين يذبل.', 'Fry the onion in the oil until it softens.'], ['نضيف الدجاج ونقلبه ١٥ دقيقة.'], ['نضيف الرز والماء ونطبخه ٢٠ دقيقة.'], ['نقدمه مع السلطة.']]);
    const result = await importFrom(t, { ...instagram(caption), [GEMINI]: gemini(answer) }, { url: REEL });
    assert.equal(result.recipe.ingredients.length, 4);
    assert.doesNotMatch(JSON.stringify([lines(result), steps(result)]), /[a-z]/i);
    assert.deepEqual(result.recipe.ingredients.map(i => i.amount), [1, 2, 1, 3]);
    assert.deepEqual(steps(result), ['نحمس البصل في الزيت لين يذبل.', 'نضيف الدجاج ونقلبه ١٥ دقيقة.', 'نضيف الرز والماء ونطبخه ٢٠ دقيقة.']);
    assert.equal(result.leftOut, 2); // The salt and the salad
});

test('pasted text and photos go through the same check', async (t) => {
    const answer = structuredClone(FULL_READING);
    answer.steps.push({ quote: 'Garnish with parsley.', text: 'Garnish with parsley.', section: null });
    const pasted = await importFrom(t, { [GEMINI]: gemini(answer) }, { textContent: FULL });
    assert.deepEqual([steps(pasted).length, pasted.leftOut, pasted.basis], [4, 1, 'text']);
    t.mock.restoreAll();

    const card = { ...notes({ written: ['Scones', '225g flour', '55g butter', 'Rub the butter into the flour.'] }), ...reading([['225g flour', 'flour', 225, 'g'], ['55g butter', 'butter', 55, 'g'], ['1 egg', 'egg', 1]], [['Rub the butter into the flour.'], ['Bake until golden.']], { name: 'Scones' }) };
    const photo = await importFrom(t, { [GEMINI]: gemini(card) }, { mediaBase64: 'AAAA', mimeType: 'image/jpeg' });
    assert.deepEqual([lines(photo), steps(photo), photo.basis], [['225 g flour', '55 g butter'], ['Rub the butter into the flour.'], 'photo']);
    t.mock.restoreAll();

    const dish = { ...notes({ shown: ['a plate of spaghetti with tomato sauce and basil'] }), ...reading([['spaghetti', 'spaghetti', 400, 'g'], ['tomato sauce', 'tomato sauce', 2, 'cups'], ['basil', 'basil']], [['a plate of spaghetti with tomato sauce', 'Boil the spaghetti for 10 minutes and toss with the sauce.']], { found: 'dish_name_only' }) };
    const plate = await importFrom(t, { [GEMINI]: gemini(dish) }, { mediaBase64: 'AAAA', mimeType: 'image/jpeg' });
    assert.equal(plate.hasRecipe, false);
    assert.equal(plate.rejectionReason, 'The photo shows a dish, not a written recipe.');
});

const page = (data, body = '') => new Response(`<html><head><title>Page</title><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Recipe', ...data })}</script></head><body>${body}</body></html>`, { headers: { 'Content-Type': 'text/html' } });

test("a recipe website's own data is taken over as it is, without a key, and only read once", async (t) => {
    const soup = page({ name: 'Lentil Soup', description: 'Warm', prepTime: 'PT10M', cookTime: 'PT1H5M', recipeYield: ['6', '6 servings'], recipeIngredient: ['1 1/2 cups lentils', '½ onion', '1&frac14; cups stock', 'Salt'], recipeInstructions: [{ '@type': 'HowToStep', text: 'Simmer.' }, { '@type': 'HowToStep', text: 'Serve.' }] });
    const result = await importFrom(t, { 'recipes.example': soup }, { url: 'https://recipes.example/lentil-soup?utm_source=x' }, {});
    assert.equal(result.recipe.name, 'Lentil Soup');
    assert.deepEqual([result.recipe.prepTime, result.recipe.cookTime, result.recipe.servings], [10, 65, 6]);
    assert.deepEqual(lines(result), ['1.5 cups lentils', '0.5 onion', '1.25 cups stock', 'Salt']);
    assert.deepEqual(steps(result), ['Simmer.', 'Serve.']);
    assert.equal(result.basis, 'page');

    const read = result.requests.length;
    const { data: again } = await result.server.call('/api/import/social', { method: 'POST', body: { url: 'https://recipes.example/lentil-soup' } });
    assert.deepEqual([again.cached, again.recipe.ingredients[0].amount, result.requests.length], [true, 1.5, read]);
});

test("a page's missing amounts come from the page, and missing times stay missing", async (t) => {
    const body = '<ul><li><span>▢ </span><span>1½</span> <span>cups</span> <a href="#">cooked chickpeas</a>, drained</li><li>▢ <b>⅓</b> cup tahini</li><li>▢ 1 garlic clove</li></ul>';
    const result = await importFrom(t, { 'recipes.example': page({ name: 'Hummus', recipeIngredient: ['cups cooked chickpeas, drained', 'cup tahini', 'garlic clove', 'Paprika, for garnish'], recipeInstructions: ['Blend.'] }, body) }, { url: 'https://recipes.example/hummus' }, {});
    assert.deepEqual(result.recipe.ingredients.map(i => Math.round(i.amount * 100) / 100), [1.5, 0.33, 1, 0]);
    assert.deepEqual([result.recipe.prepTime, result.recipe.cookTime, result.recipe.servings], [undefined, undefined, undefined]);
    assert.ok(result.missingDetails.includes('How many it serves'));
});

test('guesses that an older version saved are read again', async (t) => {
    const requests = mockInternet(t, { ...instagram(FULL), [GEMINI]: gemini(FULL_READING) });
    const server = await createServer();
    server.exec("INSERT INTO social_recipe_cache (source_key, platform, source_id, source_url, recipe_json, extraction_method, extractor_version, confidence, created_at, updated_at) VALUES ('instagram:ABCDEFG', 'instagram', 'ABCDEFG', ?, ?, 'culinary_reconstruction', 3, 0.9, 1, 1)", REEL, JSON.stringify({ name: 'Guess', ingredients: [{ item: 'cream' }], instructions: [{ text: 'Guess the rest.' }] }));
    const ask = () => server.call('/api/import/social', { method: 'POST', body: { url: REEL }, headers: KEY });
    assert.equal((await ask()).data.recipe.name, 'Garlic lemon chicken');
    assert.equal(askedGemini(requests).length, 1);
    assert.equal((await ask()).data.cached, true); // The checked one took its place
    assert.equal(askedGemini(requests).length, 1);
});

test("a link in the caption only counts when it's about the same dish", async (t) => {
    const linked = (name) => ({ 'shop.example': page({ name, recipeIngredient: ['1 cup rice'], recipeInstructions: ['Cook the rice.'] }) });
    const right = await importFrom(t, { ...instagram('Creamy Tuscan pasta 🍝\nFull recipe: https://shop.example/pasta'), ...linked('Creamy Tuscan Pasta (Quick Recipe)') }, { url: REEL }, {});
    assert.deepEqual([right.basis, right.recipe.name], ['page', 'Creamy Tuscan Pasta (Quick Recipe)']);
    t.mock.restoreAll();
    const wrong = await importFrom(t, { ...instagram('Creamy Tuscan pasta 🍝\nMy pan: https://shop.example/pan'), ...linked('Perfect Rice') }, { url: REEL }, {});
    assert.equal(wrong.recipe, undefined);
});

test("a post the site doesn't show asks for the clip or the text", async (t) => {
    const result = await importFrom(t, {}, { url: 'https://www.tiktok.com/@cook/video/7272773198771506475' });
    assert.deepEqual([result.hasRecipe, result.needsClip], [false, true]);
    assert.match(result.rejectionReason, /TikTok didn't let the app read this post/);
});
