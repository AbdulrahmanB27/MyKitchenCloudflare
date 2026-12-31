import { v4 as uuidv4 } from 'uuid';
import type { Ingredient, MealPlan, Recipe, ShoppingItem } from '../types';
import { formatFraction } from './format.ts';
import { checkIngredientMatch, coreName, isSeasoning } from './ingredients.ts';
import { parseIngredientLine } from './recipeText.ts';

// A recipe by its ID, also when identical recipes from several families are shown as one
export const findRecipeById = (recipes: Recipe[], id: string | undefined): Recipe | undefined =>
    recipes.find(r => r.id === id) || recipes.find(r => !!id && !!r.mergedIds?.includes(id));

const isRecipe = (recipe: Recipe, id: string | undefined) => recipe.id === id || (!!id && !!recipe.mergedIds?.includes(id));

export const getAllIngredients = (recipe: Recipe): Ingredient[] =>
    [...recipe.ingredients, ...(recipe.components || []).flatMap(c => c.ingredients)];

// "1/3 cup Sugar", "Eggs (x5)", or just the name when there's no amount
export const formatListItem = (amount: number, unit: string, item: string): string => {
    const shown = formatFraction(amount);
    if (!shown) return item;
    if (unit) return `${shown} ${unit} ${item}`;
    return amount === 1 ? item : `${item} (x${shown})`;
};

export const describeListItem = (item: ShoppingItem): string =>
    item.structured ? formatListItem(item.structured.amount, item.structured.unit, item.structured.item) : item.text;

export const toListItem = (ing: Ingredient, recipe: Recipe, { scale = 1, planId }: { scale?: number, planId?: string } = {}): ShoppingItem => {
    const structured = { amount: (ing.amount || 0) * scale, unit: ing.unit || '', item: ing.item };
    return {
        id: uuidv4(),
        text: formatListItem(structured.amount, structured.unit, structured.item),
        structured,
        isChecked: false,
        recipeId: recipe.id,
        recipeName: recipe.name,
        ...(planId ? { planId } : {})
    };
};

const listedName = (item: ShoppingItem) => coreName(item.structured?.item || item.text);

// What a planned recipe still needs: not at home, not a basic seasoning, and not on the list yet
export const findMissingIngredients = (recipe: Recipe, available: Set<string>, list: ShoppingItem[]): Ingredient[] => {
    const listed = new Set(list.filter(item => !item.recipeId || isRecipe(recipe, item.recipeId)).map(listedName));
    return getAllIngredients(recipe).filter(ing =>
        !ing.optional && !isSeasoning(ing.item) && !checkIngredientMatch(ing.item, available) && !listed.has(coreName(ing.item)));
};

// Works out what to add for the planned meals. A meal whose ingredients are already on the list isn't added again.
// Items added from the recipe itself, or by an older version, don't say which meal they're for: the first meal that needs them gets them.
export const planWeekItems = (plans: MealPlan[], recipes: Recipe[], list: ShoppingItem[]): { toAdd: ShoppingItem[], claimed: ShoppingItem[], meals: number, alreadyListed: number } => {
    const toAdd: ShoppingItem[] = [];
    const claimed: ShoppingItem[] = [];
    const used = new Set<string>();
    let meals = 0, alreadyListed = 0;

    const order = ['breakfast', 'lunch', 'dinner'];
    const sorted = [...plans].sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.slot) - order.indexOf(b.slot));
    for (const plan of sorted) {
        const recipe = findRecipeById(recipes, plan.recipeId);
        if (!recipe) continue;
        meals++;
        const fromRecipe = list.filter(item => isRecipe(recipe, item.recipeId));
        for (const ing of getAllIngredients(recipe)) {
            const name = coreName(ing.item);
            const find = (planId: string | undefined) => fromRecipe.find(item => item.planId === planId && !used.has(item.id) && listedName(item) === name);
            const listed = find(plan.id) || find(undefined);
            if (!listed) {
                toAdd.push(toListItem(ing, recipe, { planId: plan.id }));
                continue;
            }
            used.add(listed.id);
            alreadyListed++;
            if (!listed.planId) claimed.push({ ...listed, planId: plan.id });
        }
    }
    return { toAdd, claimed, meals, alreadyListed };
};

const words = (text: string): string[] => (text.toLowerCase().match(/\p{L}[\p{L}\p{M}]+/gu) ?? []).map(word => word.replace(/(?<=..)(?:es|s)$/, ''));

// The list after the AI tidied it. An item it left alone keeps its recipe and its planned meal, so planning the week doesn't add it twice.
// What it dropped stays on the list, and what it came up with doesn't get on it.
export const applyTidiedList = (list: ShoppingItem[], tidied: { text: string, isChecked?: boolean, category?: string }[]): ShoppingItem[] => {
    const left = [...list];
    const known = new Set(list.flatMap(item => words(describeListItem(item))));
    const kept = tidied.filter(item => item.text?.trim() && words(item.text).some(word => known.has(word)));
    const forgotten = list.filter(item => {
        const name = words(coreName(item.structured?.item || item.text));
        return !kept.some(({ text }) => text.trim().toLowerCase() === describeListItem(item).toLowerCase() || (name.length > 0 && name.every(word => words(text).includes(word))));
    });
    return [...kept.map(({ text, isChecked, category }) => {
        const index = left.findIndex(item => describeListItem(item).toLowerCase() === text.trim().toLowerCase());
        if (index >= 0) return { ...left.splice(index, 1)[0], category };
        const { amount, unit, item } = parseIngredientLine(text.trim());
        return { id: uuidv4(), text: text.trim(), structured: { amount, unit, item }, isChecked: !!isChecked, category };
    }), ...forgotten];
};
