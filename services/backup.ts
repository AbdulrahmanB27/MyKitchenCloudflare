import { v4 as uuidv4 } from 'uuid';
import { AppSettings, MealPlan, Recipe, Restaurant, Review, ShoppingItem } from '../types';
import { STORE_PLANS, STORE_RECIPES, STORE_RESTAURANTS, STORE_REVIEWS, STORE_SETTINGS, STORE_SHOPPING } from '../constants';
import * as db from './db';
import * as idb from './idb';
import { toLocalDateKey } from '../utils/dates';

const COOK_NOTES_PREFIX = 'user_mistakes_';
const ARCHIVED_PLACES_KEY = 'archived_restaurants';

export interface Backup {
    version: 2;
    timestamp: number;
    recipes: Recipe[];
    reviews: Review[];
    mealPlans: MealPlan[];
    shoppingList: ShoppingItem[];
    restaurants: Restaurant[];
    archivedRestaurants: string[];
    availableIngredients: string[];
    cookNotes: Record<string, unknown>; // By recipe ID
    settings: AppSettings;
}

export interface RestoreResult {
    recipes: number;
    alreadyHere: number;
    other: number; // Ratings, planned meals, list items and places
    settings?: AppSettings;
}

const readJson = <T>(text: string | null, fallback: T): T => {
    try {
        return text ? JSON.parse(text) : fallback;
    } catch {
        return fallback;
    }
};

// Everything on this device, ready to save as a file
// People send backups to each other, so their API keys stay out, and so does the folder on this computer
const withoutSecrets = (settings: AppSettings): AppSettings => {
    const { ai, directoryBackup, ...rest } = settings;
    if (!ai) return rest;
    const { apiKey, openaiApiKey, claudeApiKey, instagramCookie, ...choices } = ai;
    return { ...rest, ai: choices };
};

export const createBackup = async (): Promise<Backup> => {
    const [recipes, reviews, mealPlans, shoppingList, restaurants, settings] = await Promise.all([
        db.getAllRecipes(), db.getAllReviews(), db.getMealPlans(), db.getShoppingList(), db.getRestaurants(), db.getSettings()
    ]);
    const cookNotes: Backup['cookNotes'] = {};
    for (const { id } of recipes) {
        const notes = readJson<unknown>(db.safeGetItem(COOK_NOTES_PREFIX + id), null);
        if (notes) cookNotes[id] = notes;
    }
    return {
        version: 2, timestamp: Date.now(), recipes, reviews, mealPlans, shoppingList, restaurants, settings: withoutSecrets(settings), cookNotes,
        archivedRestaurants: readJson(db.safeGetItem(ARCHIVED_PLACES_KEY), []),
        availableIngredients: db.getAvailableIngredients()
    };
};

export const downloadBackup = async (): Promise<Backup> => {
    const backup = await createBackup();
    const file = new File([JSON.stringify(backup, null, 2)], `mykitchen_backup_${toLocalDateKey(new Date())}.json`, { type: 'application/json' });
    if (db.isNativeApp() && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] }); // The installed app has no downloads, so it offers the share sheet
        return backup;
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return backup;
};

const isRecipe = (r: any): boolean => !!r && typeof r.name === 'string' && Array.isArray(r.ingredients) && Array.isArray(r.instructions);

// Adds what's missing on this device. Reads backups from every version, a list of recipes, or one recipe.
// Something that's already here stays as it is, so an old backup can't undo newer changes.
export const restoreBackup = async (text: string): Promise<RestoreResult> => {
    const file = JSON.parse(text);
    const recipes: any[] = (Array.isArray(file) ? file : Array.isArray(file?.recipes) ? file.recipes : [file]).filter(isRecipe);
    const lists = Array.isArray(file) ? {} : file;
    if (recipes.length === 0 && !lists.mealPlans && !lists.shoppingList && !lists.restaurants && !lists.reviews) {
        throw new Error("This file has no recipes or MyKitchen data in it.");
    }

    const result: RestoreResult = { recipes: 0, alreadyHere: 0, other: 0 };
    const joinedFamilies = new Set(db.getSavedSessions().map(s => s.id));

    const addMissing = async <T extends { id: string }>(store: string, items: unknown, isValid: (item: any) => boolean = () => true) => {
        for (const item of Array.isArray(items) ? items as T[] : []) {
            if (!item?.id || !isValid(item) || await idb.getOne(store, item.id)) continue;
            await idb.put(store, item);
            result.other++;
        }
    };

    // Ratings go first, so they follow along if a recipe gets a new ID on its way to the family
    await addMissing<Review>(STORE_REVIEWS, lists.reviews, r => !!r.targetId && typeof r.rating === 'number');
    await addMissing<MealPlan>(STORE_PLANS, lists.mealPlans, p => !!p.date && !!p.slot);
    await addMissing<ShoppingItem>(STORE_SHOPPING, lists.shoppingList, i => typeof i.text === 'string');
    for (const [recipeId, notes] of Object.entries(lists.cookNotes || {})) {
        if (!db.safeGetItem(COOK_NOTES_PREFIX + recipeId)) db.safeSetItem(COOK_NOTES_PREFIX + recipeId, JSON.stringify(notes));
    }

    for (const { reviews: oldReviews, mergedIds: _merged, ...saved } of recipes) {
        const recipe: Recipe = {
            description: '', category: 'Entrees', favorite: false, archived: false, createdAt: Date.now(), ...saved,
            id: saved.id || uuidv4(), tags: saved.tags || [], components: saved.components || []
        };
        if (await idb.getOne(STORE_RECIPES, recipe.id)) {
            result.alreadyHere++;
            continue;
        }
        // Backups from the first versions keep the ratings inside the recipe
        for (const old of Array.isArray(oldReviews) ? oldReviews : []) {
            await addMissing<Review>(STORE_REVIEWS, [{ id: old.id || uuidv4(), targetId: recipe.id, targetType: 'recipe', rating: old.rating, date: old.date, text: old.text }]);
        }
        // A recipe from a family this device isn't in comes back as a recipe on this device
        const familyId = [recipe.familyId, recipe.tenantId, ...(recipe.tenantIds || [])].find(id => id && joinedFamilies.has(id));
        await db.upsertRecipe(recipe.shareToFamily && familyId
            ? { ...recipe, familyId, tenantIds: (recipe.tenantIds || [familyId]).filter(id => joinedFamilies.has(id)) }
            : { ...recipe, shareToFamily: false, familyId: undefined, tenantId: undefined, tenantIds: [] });
        result.recipes++;
    }

    for (const place of Array.isArray(lists.restaurants) ? lists.restaurants : []) {
        if (!place?.id || !place.name || await idb.getOne(STORE_RESTAURANTS, place.id)) continue;
        const isJoined = joinedFamilies.has(place.familyId);
        await db.upsertRestaurant({ ...place, familyId: isJoined ? place.familyId : 'private' }, { localOnly: !isJoined });
        result.other++;
    }
    if (Array.isArray(lists.archivedRestaurants)) {
        const archived = readJson<string[]>(db.safeGetItem(ARCHIVED_PLACES_KEY), []);
        db.safeSetItem(ARCHIVED_PLACES_KEY, JSON.stringify([...new Set([...archived, ...lists.archivedRestaurants])]));
    }
    if (Array.isArray(lists.availableIngredients)) {
        db.saveAvailableIngredients([...new Set([...db.getAvailableIngredients(), ...lists.availableIngredients])]);
    }
    if (lists.settings && typeof lists.settings === 'object') {
        // Only settings someone chose, so the defaults can still change later
        const current = await idb.getOne<AppSettings>(STORE_SETTINGS, 'config');
        result.settings = { ...current, ...lists.settings } as AppSettings;
        if (current?.ai && lists.settings.ai) result.settings.ai = { ...current.ai, ...lists.settings.ai }; // The keys aren't in a backup
        await db.saveSettings(result.settings);
    }
    for (const event of ['recipes-updated', 'shopping-updated', 'plans-updated', 'restaurants-updated']) window.dispatchEvent(new Event(event));
    return result;
};

// What "Log Out All" would erase for good. Recipes the family has are safe on the server.
export const describeDeviceOnlyData = async (): Promise<string[]> => {
    const [{ recipes, mealPlans, shoppingList, reviews, restaurants, cookNotes }, waiting] = await Promise.all([createBackup(), db.getSyncQueue()]);
    const count = (n: number, one: string, many: string) => n > 0 ? [`${n} ${n === 1 ? one : many}`] : [];
    return [
        ...count(recipes.filter(r => !r.shareToFamily).length, "recipe that's only on this device", "recipes that are only on this device"),
        ...count(waiting.length, "change that hasn't reached your family yet", "changes that haven't reached your family yet"),
        ...count(mealPlans.length, 'planned meal', 'planned meals'),
        ...count(shoppingList.length, 'shopping list item', 'shopping list items'),
        ...count(reviews.length, 'rating', 'ratings'),
        ...count(Object.keys(cookNotes).length, 'recipe with cooking notes', 'recipes with cooking notes'),
        ...count(restaurants.length, 'place in Eat Out', 'places in Eat Out')
    ];
};
