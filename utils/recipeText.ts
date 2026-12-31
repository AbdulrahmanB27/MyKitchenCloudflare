import { v4 as uuidv4 } from 'uuid';
import type { Ingredient, Instruction, Recipe } from '../types';
import { parseAmount, parseMinutes, spellOutFractions } from './amounts.ts';

// A heading only counts when it's the whole line, so "Mix the dry ingredients" stays a step
const INGREDIENTS_HEADING = /^(?:the\s+|main\s+)?ingredients?(?:\s+list)?$/;
const STEPS_HEADING = /^(?:(?:main|cooking|baking)\s+)?(?:instructions?|directions?|method|preparation|procedure|steps?|how to make(?:\s+it)?|what to do)$/;
const NOTES_HEADING = /^(?:recipe\s+)?(?:notes?|tips?)$/;

const UNITS = 'cups?|c|tablespoons?|tbsps?|tbs|teaspoons?|tsps?|grams?|gr?|kilograms?|kgs?|ounces?|oz|pounds?|lbs?|milliliters?|millilitres?|ml|liters?|litres?|l|fl\\.?\\s*oz|pints?|pts?|quarts?|qts?|gallons?|gal|cans?|jars?|packages?|packets?|pkgs?|bunch(?:es)?|cloves?|slices?|sticks?|pinch(?:es)?|dash(?:es)?|handfuls?|heads?|stalks?|sprigs?|pieces?';
const NUMBER = String.raw`(?:\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?|\.\d+)`;
const AMOUNT = new RegExp(String.raw`^(${NUMBER})(?:\s*(?:-|–|to)\s*(${NUMBER}))?`, 'i');
const UNIT = new RegExp(String.raw`^\s*(${UNITS})\b\.?\s+(?=\S)`, 'i');

const toHeading = (line: string) => line.toLowerCase().replace(/[#*_]/g, '').replace(/\([^)]*\)/g, '').replace(/[:.\s]+$/, '').trim();
const removeBullet = (line: string) => line.replace(/^[\u2022\u00b7\u25aa\u25cf\u2610\-–*]\s*/, '').trim();

export const parseIngredientLine = (line: string, section?: string): Ingredient => {
    let text = spellOutFractions(removeBullet(line)).trim().replace(/^(\d+)-(\d\/\d)/, '$1 $2'); // "2-1/2 cups"
    const ingredient: Ingredient = { id: uuidv4(), amount: 0, unit: '', item: text };
    const notes: string[] = [];

    const amount = text.match(AMOUNT);
    if (amount) {
        ingredient.amount = parseAmount(amount[1]);
        if (amount[2]) notes.push(`up to ${amount[2]}`);
        text = text.slice(amount[0].length);
        const unit = text.match(UNIT);
        if (unit) {
            ingredient.unit = unit[1];
            text = text.slice(unit[0].length);
        }
        text = text.trim();
    }

    // "garlic (minced)". Many recipe sites also write "spaghetti ((300g))" and "tomatoes (chopped (75g))".
    const trailingNote = text.match(/^(.*?[^\s(])\s*\(((?:[^()]|\([^()]*\))+)\)$/);
    if (trailingNote) {
        text = trailingNote[1];
        notes.push(trailingNote[2].replace(/^\(([^()]*)\)$/, '$1').trim());
    }
    ingredient.item = text.replace(/^of\s+/i, '');
    if (notes.length > 0) ingredient.notes = notes.join(', ');
    if (section) ingredient.section = section;
    return ingredient;
};

// Reads a recipe copied as plain text. Returns only what it found.
export const parseRecipeText = (text: string): Partial<Recipe> | null => {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return null;

    const recipe: Partial<Recipe> = {};
    const ingredients: Ingredient[] = [];
    const instructions: Instruction[] = [];
    const description: string[] = [];
    const notes: string[] = [];
    let mode: 'meta' | 'ingredients' | 'instructions' | 'notes' = 'meta';
    let section: string | undefined;

    for (const line of lines) {
        const heading = toHeading(line);
        if (INGREDIENTS_HEADING.test(heading)) { mode = 'ingredients'; section = undefined; continue; }
        if (STEPS_HEADING.test(heading)) { mode = 'instructions'; section = undefined; continue; }
        if (mode !== 'meta' && NOTES_HEADING.test(heading)) { mode = 'notes'; continue; }
        if (/^shared via mykitchen/i.test(line)) continue;

        if (mode === 'meta') {
            if (!recipe.name) {
                recipe.name = line.replace(/^#+\s*/, '');
                continue;
            }
            const prep = line.match(/\bprep(?:aration)?(?:\s+time)?\s*:?\s*(\d[^|,;]*)/i);
            const cook = line.match(/\bcook(?:ing)?(?:\s+time)?\s*:?\s*(\d[^|,;]*)/i);
            const servings = line.match(/\b(?:servings?|serves|yields?|makes)\s*:?\s*(\d+)/i) || line.match(/\b(\d+)\s+servings?\b/i);
            if (prep) recipe.prepTime = parseMinutes(prep[1]);
            if (cook) recipe.cookTime = parseMinutes(cook[1]);
            if (servings) recipe.servings = parseInt(servings[1]);
            if (!prep && !cook && !servings && !/^total(\s+time)?\s*:/i.test(line)) description.push(line);
        } else if (mode === 'ingredients') {
            // "For the sauce:" starts a group
            if (/:$/.test(line) && !AMOUNT.test(spellOutFractions(removeBullet(line)))) section = removeBullet(line).replace(/:$/, '');
            else ingredients.push(parseIngredientLine(line, section));
        } else if (mode === 'instructions') {
            const step = removeBullet(line).replace(/^(?:step\s*)?\d+\s*[.):]\s*/i, '').replace(/^step\s+\d+\s*/i, '').trim();
            if (/^[^.]{1,60}:$/.test(line) && !/^\d/.test(line)) section = line.replace(/:$/, '');
            else if (step) instructions.push({ id: uuidv4(), text: step, ...(section ? { section } : {}) });
        } else {
            notes.push(removeBullet(line));
        }
    }

    if (description.length > 0) recipe.description = description.join('\n');
    if (ingredients.length > 0) recipe.ingredients = ingredients;
    if (instructions.length > 0) recipe.instructions = instructions;
    if (notes.length > 0) recipe.storageNotes = notes.join('\n');
    return recipe;
};
