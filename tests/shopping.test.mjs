import test from 'node:test';
import assert from 'node:assert/strict';
import { checkIngredientMatch } from '../utils/ingredients.ts';
import { describeListItem, findMissingIngredients, findRecipeById, formatListItem, planWeekItems, toListItem } from '../utils/shopping.ts';

const ing = (amount, unit, item, edits) => ({ id: item, amount, unit, item, ...edits });
const cake = { id: 'cake', name: 'Cake', ingredients: [ing(1 / 3, 'cup', 'Buttermilk'), ing(3, '', 'Eggs'), ing(0, '', 'Vanilla sugar'), ing(1, 'tsp', 'Salt')], components: [] };
const soup = { id: 'soup', name: 'Soup', mergedIds: ['soup', 'soup-b'], ingredients: [ing(2, '', 'Onions'), ing(1, 'cup', 'Lentils')], components: [] };
const recipes = [cake, soup];
const plan = (date, recipeId, slot = 'dinner') => ({ id: `${date}_${slot}`, date, slot, recipeId });
const names = (items) => items.map(i => i.structured.item);

test('amounts read the same everywhere', () => {
    assert.equal(formatListItem(1 / 3, 'cup', 'Sugar'), '1/3 cup Sugar');
    assert.equal(formatListItem(0, '', 'Vanilla sugar'), 'Vanilla sugar');
    assert.equal(formatListItem(3, '', 'Eggs'), 'Eggs (x3)');
    assert.equal(formatListItem(1, '', 'Lemon'), 'Lemon');
    assert.equal(formatListItem(0.5, '', 'Lemon'), 'Lemon (x1/2)');
    // An item saved by an older version
    assert.equal(describeListItem({ id: 'x', text: '0.3333333333333333 cup Sugar', structured: { amount: 1 / 3, unit: 'cup', item: 'Sugar' } }), '1/3 cup Sugar');
    assert.equal(describeListItem({ id: 'x', text: 'Paper towels' }), 'Paper towels');
});

test('having milk is not having buttermilk', () => {
    const has = (item, ...home) => checkIngredientMatch(item, new Set(home));
    assert.equal(has('Buttermilk', 'milk'), false);
    assert.equal(has('Coconut milk', 'milk'), false);
    assert.equal(has('Chicken stock', 'chicken'), false);
    assert.equal(has('Whole milk', 'milk'), true);
    assert.equal(has('Tomato', 'tomatoes'), true);
    assert.equal(has('Tomatoes, diced', 'tomatoes'), true);
    assert.equal(has('Boneless chicken breast', 'chicken breast'), true);
    assert.equal(has('Garlic cloves', 'garlic'), true);
});

test('adding the week twice adds nothing the second time', () => {
    const plans = [plan('2026-01-05', 'cake'), plan('2026-01-07', 'soup-b'), plan('2026-01-08', 'gone')];
    const first = planWeekItems(plans, recipes, []);
    assert.equal(first.meals, 2);
    assert.equal(first.toAdd.length, 6);
    const second = planWeekItems(plans, recipes, first.toAdd);
    assert.deepEqual([second.toAdd.length, second.claimed.length, second.alreadyListed], [0, 0, 6]);
});

test('the same recipe on two days is bought twice', () => {
    const plans = [plan('2026-01-05', 'soup'), plan('2026-01-07', 'soup')];
    const { toAdd } = planWeekItems(plans, recipes, []);
    assert.deepEqual(names(toAdd), ['Onions', 'Lentils', 'Onions', 'Lentils']);
    // One more planned meal only adds that meal
    assert.equal(planWeekItems([...plans, plan('2026-01-09', 'soup')], recipes, toAdd).toAdd.length, 2);
});

test('items added from the recipe count for its first planned meal', () => {
    const list = soup.ingredients.map(i => toListItem(i, soup));
    const once = planWeekItems([plan('2026-01-05', 'soup')], recipes, list);
    assert.deepEqual([once.toAdd.length, once.claimed.length], [0, 2]);
    const next = planWeekItems([plan('2026-01-12', 'soup')], recipes, once.claimed);
    assert.equal(next.toAdd.length, 2);
});

test('what is on the list or at home is not missing', () => {
    assert.deepEqual(findMissingIngredients(cake, new Set(), []).map(i => i.item), ['Buttermilk', 'Eggs', 'Vanilla sugar']);
    const list = [toListItem(cake.ingredients[0], cake), { id: 'm', text: 'Eggs', structured: { amount: 12, unit: '', item: 'Eggs' } }];
    assert.deepEqual(findMissingIngredients(cake, new Set(['vanilla sugar']), list), []);
    // Onions bought for another recipe are spoken for
    assert.equal(findMissingIngredients(soup, new Set(), [toListItem(ing(1, '', 'Onions'), cake)]).length, 2);
});

test('a recipe is found by any of its merged IDs', () => {
    assert.equal(findRecipeById(recipes, 'soup-b'), soup);
    assert.equal(findRecipeById(recipes, undefined), undefined);
});
