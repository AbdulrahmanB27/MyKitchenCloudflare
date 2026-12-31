import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRecipeText, parseIngredientLine } from '../utils/recipeText.ts';
import { parseAmount, parseMinutes, parseTimeRange } from '../utils/amounts.ts';

const short = ({ amount, unit, item, notes }) => [amount, unit, item, ...(notes ? [notes] : [])];

test('steps that mention ingredients or a method stay steps', () => {
    const recipe = parseRecipeText(`Banana Bread

Ingredients
2 cups flour
3 bananas

Instructions
1. Mix the dry ingredients.
2. Mash the bananas with the wet ingredients.
3. Use the same method for the glaze.
4) Bake for 1 hour.`);
    assert.equal(recipe.name, 'Banana Bread');
    assert.deepEqual(recipe.ingredients.map(short), [[2, 'cups', 'flour'], [3, '', 'bananas']]);
    assert.deepEqual(recipe.instructions.map((s) => s.text), [
        'Mix the dry ingredients.', 'Mash the bananas with the wet ingredients.', 'Use the same method for the glaze.', 'Bake for 1 hour.'
    ]);
});

test('amounts are read whole', () => {
    const cases = {
        '1 1/2 cups flour': [1.5, 'cups', 'flour'],
        '1½ cups flour': [1.5, 'cups', 'flour'],
        '½ tsp salt': [0.5, 'tsp', 'salt'],
        '3/4 cup sugar': [0.75, 'cup', 'sugar'],
        '2 3/4 lbs. chicken thighs': [2.75, 'lbs', 'chicken thighs'],
        '2-1/2 cups oats': [2.5, 'cups', 'oats'],
        '200g butter': [200, 'g', 'butter'],
        '1,5 l water': [1.5, 'l', 'water'],
        '• 0.5 cup milk (warm)': [0.5, 'cup', 'milk', 'warm'],
        '10.5 oz spaghetti ((300g))': [10.5, 'oz', 'spaghetti', '300g'],
        '2.5 oz sun-dried tomatoes (chopped (75g))': [2.5, 'oz', 'sun-dried tomatoes', 'chopped (75g)'],
        '1 cup stock (low salt) (warm)': [1, 'cup', 'stock (low salt)', 'warm'],
        '2-3 cloves garlic': [2, 'cloves', 'garlic', 'up to 3'],
        '- 2 eggs': [2, '', 'eggs'],
        '1 large onion': [1, '', 'large onion'],
        'Salt to taste': [0, '', 'Salt to taste'],
        '1 can of tomatoes': [1, 'can', 'tomatoes'],
        '4 lemons': [4, '', 'lemons']
    };
    for (const [line, expected] of Object.entries(cases)) assert.deepEqual(short(parseIngredientLine(line)), expected, line);
});

test('text copied from the app comes back the same', () => {
    const recipe = parseRecipeText(`Chicken Bowls
Quick weeknight dinner

Prep: 15m | Cook: 30m | Servings: 4

INGREDIENTS
• 1.5 cup rice (rinsed)
•   salt 

Sauce:
• 2 tbsp soy sauce 

INSTRUCTIONS
1. Cook the rice.

Sauce:
2. Stir everything.
`);
    assert.equal(recipe.description, 'Quick weeknight dinner');
    assert.deepEqual([recipe.prepTime, recipe.cookTime, recipe.servings], [15, 30, 4]);
    assert.deepEqual(recipe.ingredients.map((i) => [i.item, i.section]), [['rice', undefined], ['salt', undefined], ['soy sauce', 'Sauce']]);
    assert.deepEqual(recipe.instructions.map((s) => [s.text, s.section]), [['Cook the rice.', undefined], ['Stir everything.', 'Sauce']]);
});

test('headings work in the ways people write them', () => {
    for (const [first, second] of [['INGREDIENTS:', 'DIRECTIONS:'], ['## Ingredients', '## Method'], ['**Ingredients**', '**Preparation**'], ['Ingredients (serves 4)', 'Steps']]) {
        const recipe = parseRecipeText(`Soup\n${first}\n1 leek\n${second}\nSimmer.`);
        assert.equal(recipe.ingredients?.length, 1, first);
        assert.equal(recipe.instructions?.length, 1, second);
    }
});

test('nothing found is left out, so it cannot wipe what is already in the form', () => {
    assert.deepEqual(parseRecipeText('Just a name'), { name: 'Just a name' });
    assert.equal(parseRecipeText('  \n '), null);
});

test('typed amounts and times', () => {
    assert.equal(parseAmount('1 1/2'), 1.5);
    assert.equal(parseAmount('1/0'), 0);
    assert.equal(parseAmount('.5'), 0.5);
    assert.equal(parseAmount(''), 0);
    const minutes = { '45': 45, '45 min': 45, '1 hr 30 min': 90, '1h30': 90, '1:30': 90, '1.5 hours': 90, '1 1/2 hours': 90, '2 hours': 120, 'soon': undefined };
    for (const [text, expected] of Object.entries(minutes)) assert.equal(parseMinutes(text), expected, text);
    assert.deepEqual(parseTimeRange('15-20'), { min: 15, max: 20 });
    assert.deepEqual(parseTimeRange('1-2 hours'), { min: 60, max: 120 });
    assert.deepEqual(parseTimeRange('1 hr 30 min'), { min: 90 });
    assert.deepEqual(parseTimeRange(''), { min: 0 });
});
