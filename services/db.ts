
import { Recipe, AppSettings, ShoppingItem, MealPlan, SyncQueueItem, Restaurant, VoteSession, Vote, Review } from '../types';
import * as idb from './idb';
import { STORE_RECIPES, STORE_SHOPPING, STORE_PLANS, STORE_SETTINGS, STORE_RESTAURANTS, ENABLE_RESTAURANTS, ENABLE_RECIPE_SWIPE, STORE_REVIEWS } from '../constants';
import { config } from '../config';
import { v4 as uuidv4 } from 'uuid';
import { Capacitor } from '@capacitor/core';
import { parseAmount } from '../utils/amounts';


// Detect Capacitor environments / localhost non-web hosts
export const isCapacitorActive = (): boolean => {
    if (typeof window === 'undefined' || !window.location) return false;
    try {
        if (Capacitor.isNativePlatform()) return true;
    } catch (e) {}

    // Check for native Capacitor global variable, custom protocols, or localhost without dev server port
    const isCap = !!(window as any).Capacitor 
        || window.location.protocol === 'capacitor:' 
        || window.location.protocol === 'app:'
        || window.location.protocol === 'file:'
        || ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') && window.location.port === '');
    return isCap;
};

// True only inside the installed Android/iOS app. isCapacitorActive() above can't tell, because
// @capacitor/core also sets window.Capacitor in a normal browser.
export const isNativeApp = (): boolean => {
    try {
        if (Capacitor.isNativePlatform()) return true;
    } catch (e) {}
    return typeof window !== 'undefined' && !!window.location && ['capacitor:', 'app:', 'file:'].includes(window.location.protocol);
};

// Older versions let a link set the server address and saved it. The address now only comes from
// the app itself, so a link can't send a family's password somewhere else.
try {
    window.localStorage.removeItem('backend_server_url');
} catch (e) {}

// The server's address for the installed app and for copies of the site hosted elsewhere
const getConfiguredServer = (): string => {
    const envUrl = (import.meta as any).env?.VITE_API_BASE_URL;
    const url = (typeof envUrl === 'string' && envUrl.trim()) || config.defaultBackendUrl || '';
    return url.trim().replace(/\/+$/, '');
};

// Returns the backend URL base for standard requests
export const getApiBase = (): string => {
    const server = getConfiguredServer();
    if (!isNativeApp() && typeof window !== 'undefined' && window.location) {
        // A local copy uses the local server and its own database, never the live one
        const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
        if (isLocal || !server || window.location.origin === server) return '/api';
    }
    return `${server}/api`;
};

// The address to put in links that other people open
export const getShareOrigin = (): string => {
    const base = getApiBase();
    return base.startsWith('http') ? base.replace(/\/api$/, '') : window.location.origin;
};

// Function to resolve relative URL or relative image URL (like /api/images?key=...) to an absolute URL
export const resolveImageUrl = (url?: string): string => {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';

    // Data URLs
    if (trimmed.startsWith('data:')) return trimmed;

    // Blob URLs (current session)
    if (trimmed.startsWith('blob:')) return trimmed;

    // Backend image key or endpoint: rewrite any older host to the current server
    const serverOrigin = getApiBase().replace(/\/api$/, '');
    if (trimmed.includes('/api/images')) {
        const match = trimmed.match(/\/api\/images(?:\?[^#\s]*)?/);
        if (match) return `${serverOrigin}${match[0]}`;
    }

    // Direct image hash key (e.g. "a1b2c3d4...jpg")
    if (/^[a-f0-9]{32,64}\.[a-z0-9]+$/i.test(trimmed)) {
        return `${serverOrigin}/api/images?key=${trimmed}`;
    }

    // Upgrade insecure http:// on https pages (avoids browser Mixed Content blocking)
    if (trimmed.startsWith('http://') && typeof window !== 'undefined' && window.location.protocol === 'https:' && !trimmed.includes('localhost')) {
        return trimmed.replace(/^http:\/\//i, 'https://');
    }

    // External absolute URL
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        return trimmed;
    }

    // Standard relative URL
    const cleanPath = trimmed.startsWith('/') ? trimmed : '/' + trimmed;
    return isNativeApp() ? `${serverOrigin}${cleanPath}` : cleanPath;
};

const STORAGE_KEY_TOKEN = 'family_auth_token';
const STORAGE_KEY_SESSIONS = 'family_sessions';
const STORAGE_KEY_DEVICE_ID = 'device_id';
const STORAGE_KEY_SHARE_KEY = 'share_key';
const STORAGE_KEY_FAMILY_ID = 'current_family_id';
const STORAGE_KEY_FAMILY_NAME = 'current_family_name';

// --- Safe Storage Helpers ---
// Fallback to memory if localStorage is blocked (e.g. SecurityError in private browsing)
const memoryStorage: Record<string, string> = {};
let isLocalStorageAvailable = false;

try {
    const testKey = '__storage_test__';
    window.localStorage.setItem(testKey, testKey);
    window.localStorage.removeItem(testKey);
    isLocalStorageAvailable = true;
} catch (e) {
    console.warn("LocalStorage unavailable, using memory fallback", e);
    isLocalStorageAvailable = false;
}

export const safeGetItem = (key: string): string | null => {
    if (!isLocalStorageAvailable) return memoryStorage[key] || null;
    try {
        return window.localStorage.getItem(key);
    } catch (e) {
        return memoryStorage[key] || null;
    }
};

// Returns whether the value will still be there after a reload
export const safeSetItem = (key: string, value: string): boolean => {
    if (!isLocalStorageAvailable) {
        memoryStorage[key] = value;
        return false;
    }
    try {
        window.localStorage.setItem(key, value);
        return true;
    } catch (e) {
        memoryStorage[key] = value;
        return false;
    }
};

export const safeRemoveItem = (key: string): void => {
    if (!isLocalStorageAvailable) {
        delete memoryStorage[key];
        return;
    }
    try {
        window.localStorage.removeItem(key);
    } catch (e) {
        delete memoryStorage[key];
    }
};

export const safeClear = (): void => {
    try {
        if (isLocalStorageAvailable) window.localStorage.clear();
    } catch (e) {
        // ignore
    }
    for (const k in memoryStorage) delete memoryStorage[k];
};

// --- Auth & Session State ---

export interface SavedSession {
    id: string;
    name: string;
    token: string;
    isAdmin?: boolean;
    expired?: boolean; // The server no longer accepts this sign-in. Recipes stay on the device until the person signs in again.
    password?: string; // Only on devices last used with an older version. See upgradeSavedSessions.
}

export function getSavedSessions(): SavedSession[] {
    try {
        return JSON.parse(safeGetItem(STORAGE_KEY_SESSIONS) || '[]');
    } catch { return []; }
}

export function getDeviceId(): string {
    let id = safeGetItem(STORAGE_KEY_DEVICE_ID);
    if (!id) {
        id = uuidv4();
        safeSetItem(STORAGE_KEY_DEVICE_ID, id);
    }
    return id;
}

// Ensure once a device or browser is logged in, it does not lose its session or auto log out
export function ensureActiveSession(): void {
    try {
        const token = safeGetItem(STORAGE_KEY_TOKEN);
        const currentFamilyId = safeGetItem(STORAGE_KEY_FAMILY_ID);
        const sessions = getSavedSessions();
        if (sessions.length > 0) {
            const active = (currentFamilyId && currentFamilyId !== 'private')
                ? sessions.find(s => s.id === currentFamilyId)
                : sessions[0];

            if (active && active.token) {
                if (!token || token !== active.token) {
                    safeSetItem(STORAGE_KEY_TOKEN, active.token);
                }
                if (!currentFamilyId || currentFamilyId === 'private') {
                    safeSetItem(STORAGE_KEY_FAMILY_ID, active.id);
                    safeSetItem(STORAGE_KEY_FAMILY_NAME, active.name);
                }
            }
        }
    } catch (e) {
        console.warn("Could not ensure active session", e);
    }
}

// Initialize active session immediately on script load
ensureActiveSession();

export function hasAuthToken(): boolean {
    const token = safeGetItem(STORAGE_KEY_TOKEN);
    if (token) return true;

    // Check if there is an existing saved session to recover the token
    const sessions = getSavedSessions();
    const familyId = getCurrentFamilyId();
    if (familyId && familyId !== 'private') {
        const session = sessions.find(s => s.id === familyId);
        if (session?.token) {
            safeSetItem(STORAGE_KEY_TOKEN, session.token);
            return true;
        }
    } else if (sessions.length > 0 && familyId !== 'private') {
        const session = sessions[0];
        if (session?.token) {
            safeSetItem(STORAGE_KEY_TOKEN, session.token);
            safeSetItem(STORAGE_KEY_FAMILY_ID, session.id);
            safeSetItem(STORAGE_KEY_FAMILY_NAME, session.name);
            return true;
        }
    }
    return false;
}

export function isUserLoggedIn(): boolean {
    const familyId = getCurrentFamilyId();
    if (familyId === 'private') return false;
    return hasAuthToken();
}

export function getCurrentFamilyId(): string | null {
    return safeGetItem(STORAGE_KEY_FAMILY_ID);
}

export function getCurrentFamilyName(): string {
    return safeGetItem(STORAGE_KEY_FAMILY_NAME) || 'My Kitchen';
}

export const getRestaurants = async (): Promise<Restaurant[]> => {
    const allRestaurants = await idb.getAll<Restaurant>(STORE_RESTAURANTS);
    const sessions = getSavedSessions();
    const allowedTenants = sessions.map(s => s.id);

    return allRestaurants.filter(r => {
        // Keep private restaurants (not shared)
        if (!r.familyId || r.familyId === 'private') return true;
        
        // Keep restaurants that belong to ANY logged-in family
        if (allowedTenants.includes(r.familyId)) return true;
        
        return false;
    });
};

export function getSettings(): Promise<AppSettings> {
    return idb.getOne<AppSettings>(STORE_SETTINGS, 'config').then(s => ({
        theme: 'system', 
        autoSync: true, 
        enableRecipeSwipe: ENABLE_RECIPE_SWIPE, 
        enableRestaurants: ENABLE_RESTAURANTS, 
        compactMobileView: false,
        ...s
    }));
}

export function saveSettings(settings: AppSettings): Promise<void> {
    return idb.put(STORE_SETTINGS, { id: 'config', ...settings });
}

export const getPinnedFamilyId = (): string | null => {
    // For now, same as current
    return getCurrentFamilyId();
};

export const getAvailableIngredients = (): string[] => {
    try {
        const item = safeGetItem('available_ingredients');
        return item ? JSON.parse(item) : [];
    } catch { return []; }
};

export const saveAvailableIngredients = (ingredients: string[]) => {
    safeSetItem('available_ingredients', JSON.stringify(ingredients));
    window.dispatchEvent(new CustomEvent('available-updated'));
};

let authCallback: (() => void) | null = null;
export const setAuthCallback = (cb: () => void) => {
    authCallback = cb;
};

// --- API Helper ---

export const apiCall = async (endpoint: string, method: string = 'GET', body?: any, options?: { skipAuthRedirect?: boolean, customToken?: string }) => {
    const token = options?.customToken || safeGetItem(STORAGE_KEY_TOKEN);

    const headers: HeadersInit = {
        'Content-Type': 'application/json'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000); // 15s timeout to prevent stuck loading

    const apiBase = getApiBase();

    try {
        const res = await fetch(`${apiBase}${endpoint}`, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!res.ok) {
            const text = await res.text();
            let err;
            try {
                err = JSON.parse(text);
            } catch {
                err = { error: text || 'Unknown error' };
            }
            const error: any = new Error(err.error || res.statusText);
            error.status = res.status;
            error.code = err.code;
            // A sign-in only ends on this device when the person logs out. When the server stops
            // accepting it (for example when the family was deleted), it's marked so the app can ask to sign in again.
            if (res.status === 401 && token && !endpoint.startsWith('/auth/')) markSessionExpired(token);
            throw error;
        }

        if (res.status === 204) return null;
        
        const text = await res.text();
        try {
            return text ? JSON.parse(text) : {};
        } catch (e) {
            console.error("API Response was not JSON:", text);
            throw new Error("Unexpected end of JSON input");
        }
    } catch (e: any) {
        clearTimeout(timeoutId);
        if (e.name === 'AbortError') {
             throw new Error("Request timed out (server unreachable)");
        }
        if (e.message && (e.message.includes('Failed to fetch') || e.message.includes('NetworkError') || e.message.includes('Load failed'))) {
            throw new Error("Can't reach the server. Check your internet connection and try again.");
        }
        throw e;
    }
};

// --- Session upkeep ---

// The list stays behind, empty, after a sign-out. A first-time visitor has none.
export const hasSignedInBefore = (): boolean => safeGetItem(STORAGE_KEY_SESSIONS) !== null;

const saveSessions = (sessions: SavedSession[]) => safeSetItem(STORAGE_KEY_SESSIONS, JSON.stringify(sessions));

const markSessionExpired = (token: string) => {
    const sessions = getSavedSessions();
    const session = sessions.find(s => s.token === token);
    if (!session || session.expired) return;
    session.expired = true;
    saveSessions(sessions);
    window.dispatchEvent(new CustomEvent('auth-changed'));
};

export const getExpiredSessions = (): SavedSession[] => getSavedSessions().filter(s => s.expired);

// Older versions had a built-in test family that never reached the server. What someone saved in it becomes private.
const leaveBuiltInTestFamily = async () => {
    const testId = 'test-family-id';
    if (!getSavedSessions().some(s => s.id === testId)) return;
    for (const recipe of await idb.getAll<Recipe>(STORE_RECIPES)) {
        const families = recipe.tenantIds?.length ? recipe.tenantIds : [recipe.familyId];
        if (!families.includes(testId)) continue;
        const others = families.filter((id): id is string => !!id && id !== testId);
        await idb.put(STORE_RECIPES, others.length > 0
            ? { ...recipe, familyId: recipe.familyId === testId ? others[0] : recipe.familyId, tenantIds: others }
            : { ...recipe, shareToFamily: false, familyId: undefined, tenantId: undefined, tenantIds: [] });
    }
    for (const place of await idb.getAll<Restaurant>(STORE_RESTAURANTS)) {
        if (place.familyId === testId) await idb.put(STORE_RESTAURANTS, { ...place, familyId: 'private' });
    }
    await logout(testId);
    window.dispatchEvent(new Event('recipes-updated'));
};

// Older versions kept the family password on the device. It's used one last time if the saved
// sign-in stopped working, then deleted. If the server can't be reached it's kept for the next start.
export const upgradeSavedSessions = async (): Promise<void> => {
    await leaveBuiltInTestFamily();
    for (const { id, name, token, password } of getSavedSessions()) {
        if (!password) continue;
        try {
            let newToken: string | undefined;
            const check = await fetch(`${getApiBase()}/auth/session`, { headers: { 'Authorization': `Bearer ${token}` } });
            if (check.status === 401) {
                const login = await fetch(`${getApiBase()}/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ familyName: name, password })
                });
                if (login.ok) newToken = (await login.json()).token;
                else if (login.status !== 401) continue;
            } else if (!check.ok) {
                continue;
            }

            saveSessions(getSavedSessions().map(s => {
                if (s.id !== id) return s;
                const { password: _removed, ...kept } = s;
                return newToken ? { ...kept, token: newToken, expired: undefined } : { ...kept, expired: check.status === 401 || undefined };
            }));
            if (newToken && getCurrentFamilyId() === id) safeSetItem(STORAGE_KEY_TOKEN, newToken);
            if (check.status === 401) window.dispatchEvent(new CustomEvent('auth-changed'));
        } catch (e) {
            console.warn(`Could not check the saved sign-in for ${name}`, e);
        }
    }
};

// --- Sync Logic ---

let currentRetry: Promise<void> | null = null;

// Sends waiting changes. Only one run at a time, so a change is never sent twice.
export const retrySync = (): Promise<void> => {
    currentRetry ??= sendWaitingChanges().finally(() => { currentRetry = null; });
    return currentRetry;
};

const sendWaitingChanges = async () => {
    if (!navigator.onLine || !hasAuthToken()) return;
    
    const queue = await idb.getSyncQueue();
    if (queue.length === 0) return;

    for (const item of queue) {
        try {
            // If the item specifies a targetFamilyId, we need to use that family's token
            let customToken: string | undefined;
            if (item.targetFamilyId) {
                customToken = getFamilyToken(item.targetFamilyId);
                if (!customToken) {
                    // If we don't have the session anymore, we can't sync it. Remove it.
                    console.warn(`Removing sync item ${item.id} because target session ${item.targetFamilyId} is missing`);
                    await removeFromSyncQueue(item.id);
                    continue;
                }
            }
            const opts = { skipAuthRedirect: true, customToken };

            if (item.store === STORE_RECIPES) {
                if (item.action === 'upsert') await postRecipe(item.data, customToken);
                if (item.action === 'delete') await apiCall(`/recipes?id=${item.id}`, 'DELETE', undefined, opts);
            } else if (item.store === STORE_RESTAURANTS) {
                if (item.action === 'upsert') await apiCall('/restaurants', 'POST', item.data, opts);
                if (item.action === 'delete') await apiCall(`/restaurants?id=${item.id}`, 'DELETE', undefined, opts);
            } 
            // NOTE: Shopping sync removed
            // ... handle other stores
            // If the recipe was edited again while this was sending, the newer edit stays in the queue
            const waiting = (await idb.getSyncQueue()).find(q => q.id === item.id);
            if (!waiting || waiting.timestamp === item.timestamp) await removeFromSyncQueue(item.id);
        } catch (e: any) {
            console.error("Sync failed for item", item, e);
            // If the error is a client-side error (4xx) but NOT 401 (auth issue),
            // it means the data is likely bad or invalid (e.g. 400 Bad Request, 404 Not Found).
            // We should remove it from the queue so it doesn't block future syncs forever.
            if (e.status && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) {
                console.warn(`Removing invalid item ${item.id} from queue (Status: ${e.status})`);
                await removeFromSyncQueue(item.id);
            }
        }
    }
    // Trigger refresh of local state in case sync changed things (though usually sync updates server)
    // We might want to pull fresh data after pushing changes
    syncDown();
};

export const syncDown = async () => {
    if (!navigator.onLine) return;
    
    // 1. Get all active sessions to sync recipes from ALL families
    const sessions = getSavedSessions();
    
    // --- Recipes Sync (Multi-Tenant Merge) ---
    try {
        const allFetchedRecipes: Recipe[] = [];
        const successfulSessionIds = new Set<string>();
        
        // Fetch from all sessions in parallel
        await Promise.all(sessions.map(async (session) => {
            try {
                const headers: Record<string, string> = { 
                    'Content-Type': 'application/json', 
                    'Authorization': `Bearer ${session.token}` 
                };
                // Fetch all recipes (no 'since' for now to ensure full merge consistency)
                const res = await fetch(`${getApiBase()}/recipes?_t=${Date.now()}`, { headers });
                if (res.ok) {
                    const recipes = await res.json();
                    allFetchedRecipes.push(...recipes);
                    successfulSessionIds.add(session.id);
                } else if (res.status === 401) {
                    markSessionExpired(session.token);
                }
            } catch (e) {
                console.warn(`Failed to sync session ${session.name}`, e);
            }
        }));

        // Always process if we successfully fetched from ANY session or have data
        if (allFetchedRecipes.length > 0 || successfulSessionIds.size > 0) {
            // Group by ID to merge
            const grouped = new Map<string, Recipe[]>();
            for (const r of allFetchedRecipes) {
                if (!grouped.has(r.id)) grouped.set(r.id, []);
                grouped.get(r.id)!.push(r);
            }

            // Fetch local recipes to include in merge resolution
            const localRecipes = await idb.getAll<Recipe>(STORE_RECIPES);
            const localMap = new Map(localRecipes.map(r => [r.id, r]));

            // Changes that haven't reached the server yet: what the server says about these recipes is out of date
            const queue = await idb.getSyncQueue();
            const waitingToSave = new Set(queue.filter(q => q.action === 'upsert').map(q => q.id));
            const waitingToDelete = new Set(queue.filter(q => q.action === 'delete').map(q => q.id));

            // Process merges
            for (const [id, versions] of grouped) {
                if (waitingToDelete.has(id)) {
                    localMap.delete(id);
                    continue;
                }
                const local = localMap.get(id);
                if (local) {
                    versions.push(local);
                    localMap.delete(id); // mark as processed
                }

                const activeVersions = versions.filter(v => !v.deleted);
                const deletedVersions = versions.filter(v => v.deleted);
                
                // Trust the backend for tenantIds if we have active versions from backend
                const backendActive = allFetchedRecipes.filter(r => r.id === id && !r.deleted);
                const backendTenantIds = Array.from(new Set(backendActive.flatMap(v => v.tenantIds?.length ? v.tenantIds : (v.tenantId ? [v.tenantId] : [])).filter(Boolean))) as string[];

                // Find the absolute latest version (deleted or active)
                versions.sort((a, b) => b.updatedAt - a.updatedAt);
                const absoluteLatest = versions[0];
                
                // If the absolute latest version is a tombstone, or there are no active versions left globally
                if (absoluteLatest.deleted || (activeVersions.length === 0 && local?.deleted)) {
                    // It's deleted in the latest known state
                    await idb.remove(STORE_RECIPES, id);
                } else {
                    // Sort active versions by updatedAt desc to use latest data as base
                    activeVersions.sort((a, b) => b.updatedAt - a.updatedAt);
                    const latest = activeVersions[0];
                    
                    // If we have backend versions, use their combined tenantIds. 
                    // Otherwise keep whatever latest has (local edit overriding until sync).
                    const tenantIds = backendActive.length > 0 ? backendTenantIds : (latest.tenantIds || [latest.familyId].filter(Boolean));
                    
                    const merged: Recipe = {
                        ...latest,
                        tenantIds: tenantIds
                    };
                    if (local) {
                        // These belong to this device, whoever edited the recipe last
                        merged.favorite = local.favorite;
                        merged.averageRating = local.averageRating;
                        merged.reviewCount = local.reviewCount;
                    }
                    
                    await idb.put(STORE_RECIPES, merged);
                }
            }

            // Clean up hard-deleted/unlinked shared recipes
            for (const [id, localRecipe] of localMap) {
                if (localRecipe.shareToFamily && !waitingToSave.has(id)) {
                    const relevantTenants = localRecipe.tenantIds?.length ? localRecipe.tenantIds : [localRecipe.familyId];
                    // Which of the relevant tenants are we currently successfully connected to?
                    const myRelevantTenants = relevantTenants.filter(tid => !tid || successfulSessionIds.has(tid));
                    
                    // If we successfully checked >=1 tenant that this recipe claimed to belong to,
                    // AND none of them returned the recipe (because it's in localMap),
                    // it means it was deleted or unlinked remotely!
                    if (myRelevantTenants.length > 0) {
                        await idb.remove(STORE_RECIPES, id);
                    }
                }
            }

            window.dispatchEvent(new Event('recipes-updated'));
        }
    } catch (e) { console.warn("Failed to sync recipes", e); }

    // --- Other Stores (Current Session Only) ---
    // For Restaurants, we stick to the current session to avoid complexity for now
    if (!hasAuthToken()) return;

    // Restaurants
    const settings = await getSettings();
    if (ENABLE_RESTAURANTS && settings.enableRestaurants !== false) {
        try {
            const remoteRest = await apiCall(`/restaurants?_t=${Date.now()}`, 'GET', undefined, { skipAuthRedirect: true });
            if (remoteRest) {
                for (const r of remoteRest) {
                    if (r.deleted) {
                        await idb.remove(STORE_RESTAURANTS, r.id);
                    } else {
                        await idb.put(STORE_RESTAURANTS, r);
                    }
                }
                window.dispatchEvent(new Event('restaurants-updated'));
            }
        } catch (e) { console.warn("Failed to sync restaurants", e); }
    }
};

// --- Reviews ---

export const getReviewsForTarget = async (targetId: string): Promise<Review[]> => {
    return idb.getAllByIndex<Review>(STORE_REVIEWS, 'targetId', targetId);
};

export const addReview = async (review: Review) => {
    await idb.put(STORE_REVIEWS, review);
    
    // Update cache on target
    if (review.targetType === 'recipe') {
        const recipe = await getRecipe(review.targetId);
        if (recipe) {
            const reviews = await getReviewsForTarget(review.targetId);
            const avg = reviews.reduce((a, b) => a + b.rating, 0) / reviews.length;
            await upsertRecipe({ ...recipe, averageRating: avg, reviewCount: reviews.length }, { localOnly: true });
        }
    }
};

export const deleteReviewsForTarget = async (targetId: string) => {
    const reviews = await getReviewsForTarget(targetId);
    for (const r of reviews) {
        await idb.remove(STORE_REVIEWS, r.id);
    }
};

export const getAllReviews = async (): Promise<Review[]> => {
    return idb.getAll<Review>(STORE_REVIEWS);
};

// --- Recipes ---

export const normalizeRecipeStructure = (recipe: Recipe): Recipe => {
    if (!recipe || typeof recipe !== 'object') return recipe;
    const cleaned = { ...recipe };

    // Normalize category to valid RecipeCategory ('Entrees' | 'Sides' | 'Desserts')
    if (cleaned.category !== 'Entrees' && cleaned.category !== 'Sides' && cleaned.category !== 'Desserts') {
        const rawCat = String(cleaned.category || '').toLowerCase();
        if (rawCat.includes('dessert') || rawCat.includes('sweet') || rawCat.includes('bake')) {
            cleaned.category = 'Desserts';
        } else if (rawCat.includes('side') || rawCat.includes('appetizer') || rawCat.includes('snack') || rawCat.includes('salad') || rawCat.includes('drink')) {
            cleaned.category = 'Sides';
        } else {
            cleaned.category = 'Entrees';
        }
    }

    // Normalize ingredients (ensure item and amount are always populated even if saved with name/quantity)
    if (Array.isArray(cleaned.ingredients)) {
        cleaned.ingredients = cleaned.ingredients.map((ing: any, idx: number) => {
            if (typeof ing === 'string') {
                return { id: `ing-${idx}`, item: ing, amount: 0, unit: '' };
            }
            const itemText = String(ing.item || ing.name || '').trim();
            const rawUnit = String(ing.unit || '').trim();
            const cleanUnit = (rawUnit.toLowerCase() === 'unit' || rawUnit.toLowerCase() === 'none') ? '' : rawUnit;
            return {
                ...ing,
                id: ing.id || `ing-${idx}`,
                item: itemText,
                amount: parseAmount(ing.amount ?? ing.quantity),
                unit: cleanUnit,
            };
        });
    }

    // Normalize instructions (ensure id and text are populated)
    if (Array.isArray(cleaned.instructions)) {
        cleaned.instructions = cleaned.instructions.map((step: any, idx: number) => {
            if (typeof step === 'string') {
                return { id: `ins-${idx}`, text: step };
            }
            return {
                ...step,
                id: step.id || `ins-${idx}`,
                text: String(step.text || '').trim(),
            };
        });
    }

    return cleaned;
};

export const getAllRecipes = async (): Promise<Recipe[]> => {
    const allRecipes = (await idb.getAll<Recipe>(STORE_RECIPES)).map(normalizeRecipeStructure);
    const sessions = getSavedSessions();
    const allowedTenants = sessions.map(s => s.id);

    const recipes = allRecipes.filter(r => {
        // Keep private recipes (not shared)
        if (!r.shareToFamily) return true;
        
        // Keep recipes that belong to ANY logged-in family
        // 1. Check primary tenantId / familyId
        if (r.familyId && allowedTenants.includes(r.familyId)) return true;
        if (r.tenantId && allowedTenants.includes(r.tenantId)) return true;
        
        // 2. Check merged tenantIds (if recipe exists in multiple families)
        if (r.tenantIds && r.tenantIds.some(t => allowedTenants.includes(t))) return true;
        
        return false;
    });
    
    // Migration Check (One-time lazy migration)
    let migrationNeeded = false;
    for (const r of recipes) {
        if ((r as any).reviews && Array.isArray((r as any).reviews) && (r as any).reviews.length > 0) {
            migrationNeeded = true;
            break;
        }
    }
    
    if (migrationNeeded) {
        
        for (const r of recipes) {
            if ((r as any).reviews && Array.isArray((r as any).reviews) && (r as any).reviews.length > 0) {
                const oldReviews = (r as any).reviews as any[];
                for (const oldR of oldReviews) {
                    const newReview: Review = {
                        id: oldR.id || uuidv4(),
                        targetId: r.id,
                        targetType: 'recipe',
                        rating: oldR.rating,
                        date: oldR.date,
                        text: oldR.text
                    };
                    await idb.put(STORE_REVIEWS, newReview);
                }
                
                // Update recipe to remove reviews and set cache
                const reviews = await getReviewsForTarget(r.id);
                const avg = reviews.reduce((a, b) => a + b.rating, 0) / reviews.length;
                
                const updated = { ...r, averageRating: avg, reviewCount: reviews.length };
                delete (updated as any).reviews;
                await idb.put(STORE_RECIPES, updated);
            }
        }
        return (await idb.getAll<Recipe>(STORE_RECIPES)).map(normalizeRecipeStructure); // Return fresh data
    }

    return recipes;
};

export const getRecipe = async (id: string): Promise<Recipe | undefined> => {
    const raw = await idb.getOne<Recipe>(STORE_RECIPES, id);
    const r = raw ? normalizeRecipeStructure(raw) : undefined;
    if (r && (r as any).reviews && Array.isArray((r as any).reviews) && (r as any).reviews.length > 0) {
        // Migrate single recipe on read
        const oldReviews = (r as any).reviews as any[];
        for (const oldR of oldReviews) {
            const newReview: Review = {
                id: oldR.id || uuidv4(),
                targetId: r.id,
                targetType: 'recipe',
                rating: oldR.rating,
                date: oldR.date,
                text: oldR.text
            };
            await idb.put(STORE_REVIEWS, newReview);
        }
        
        const reviews = await getReviewsForTarget(r.id);
        const avg = reviews.reduce((a, b) => a + b.rating, 0) / reviews.length;
        
        const updated = { ...r, averageRating: avg, reviewCount: reviews.length };
        delete (updated as any).reviews;
        await idb.put(STORE_RECIPES, updated);
        return updated;
    }
    return r;
};

// Shows the server that a link made without signing in came from this device, so sharing again updates it
const getShareKey = (): string => {
    const saved = safeGetItem(STORAGE_KEY_SHARE_KEY);
    if (saved) return saved;
    const key = crypto.randomUUID();
    safeSetItem(STORAGE_KEY_SHARE_KEY, key);
    return key;
};

export const shareRecipe = async (recipeId: string): Promise<string> => {
    // The server only needs the recipe itself when it's just on this device
    const recipe = await idb.getOne<Recipe>(STORE_RECIPES, recipeId);
    const customToken = recipe?.shareToFamily ? getFamilyToken(recipe.familyId) : undefined;
    const res = await apiCall(`/recipes/${encodeURIComponent(recipeId)}/share`, 'POST', { ...recipe, shareKey: getShareKey() }, { customToken });
    return res.token;
};

// Reads a recipe behind a share link. Older links have no token.
export const getSharedRecipe = async (recipeId: string, token?: string | null): Promise<Recipe> => {
    const path = token
        ? `/share/recipe?recipeId=${encodeURIComponent(recipeId)}&token=${encodeURIComponent(token)}`
        : `/share?id=${encodeURIComponent(recipeId)}`;
    const res = await fetch(`${getApiBase()}${path}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "This recipe can't be opened right now. Try again in a minute.");
    return normalizeRecipeStructure(data);
};

export const normalizeRecipeImages = (recipe: Recipe): Recipe => {
    const cleaned = normalizeRecipeStructure(recipe);
    if (cleaned.image && typeof cleaned.image === 'string') {
        const m = cleaned.image.match(/\/api\/images\?key=([a-zA-Z0-9._-]+)/);
        if (m) {
            cleaned.image = `/api/images?key=${m[1]}`;
        }
    }
    if (Array.isArray(cleaned.instructions)) {
        cleaned.instructions = cleaned.instructions.map(step => {
            if (step && step.image && typeof step.image === 'string') {
                const m = step.image.match(/\/api\/images\?key=([a-zA-Z0-9._-]+)/);
                if (m) {
                    return { ...step, image: `/api/images?key=${m[1]}` };
                }
            }
            return step;
        });
    }
    return cleaned;
};

const getFamilyToken = (familyId?: string | null): string | undefined => {
    if (!familyId) return undefined;
    return getSavedSessions().find(s => s.id === familyId)?.token;
};

// Moves everything on this device that points at a recipe over to its new ID
const moveRecipeReferences = async (oldId: string, newId: string) => {
    for (const review of await getReviewsForTarget(oldId)) {
        await idb.put(STORE_REVIEWS, { ...review, targetId: newId });
    }
    for (const plan of await idb.getAll<MealPlan>(STORE_PLANS)) {
        if (plan.recipeId === oldId) await idb.put(STORE_PLANS, { ...plan, recipeId: newId });
    }
    for (const item of await idb.getAll<ShoppingItem>(STORE_SHOPPING)) {
        if (item.recipeId === oldId) await idb.put(STORE_SHOPPING, { ...item, recipeId: newId });
    }
    const cookNotes = safeGetItem(`user_mistakes_${oldId}`);
    if (cookNotes) {
        safeSetItem(`user_mistakes_${newId}`, cookNotes);
        safeRemoveItem(`user_mistakes_${oldId}`);
    }
};

// Sends a recipe to a family's kitchen. If the server says another family already uses this ID
// (for example a recipe that was shared by link before joining a family), our copy gets a new ID.
const postRecipe = async (recipe: Recipe, customToken?: string): Promise<Recipe> => {
    const options = { skipAuthRedirect: true, customToken };
    try {
        await apiCall('/recipes', 'POST', recipe, options);
        return recipe;
    } catch (e: any) {
        if (e.code !== 'id_taken') throw e;
    }

    const copy: Recipe = { ...recipe, id: uuidv4() };
    const local = await idb.getOne<Recipe>(STORE_RECIPES, recipe.id);
    if (local) {
        await idb.put(STORE_RECIPES, { ...local, id: copy.id });
        await moveRecipeReferences(recipe.id, copy.id);
        await idb.remove(STORE_RECIPES, recipe.id);
        window.dispatchEvent(new CustomEvent('recipe-id-changed', { detail: { from: recipe.id, to: copy.id } }));
        window.dispatchEvent(new Event('recipes-updated'));
    }
    try {
        await apiCall('/recipes', 'POST', copy, options);
    } catch (e: any) {
        await addToSyncQueue({ id: copy.id, action: 'upsert', data: copy, store: STORE_RECIPES, timestamp: Date.now(), targetFamilyId: copy.familyId });
    }
    return copy;
};

// Saves a recipe. Returns it as saved, because its ID can change while it's sent to the family.
export const upsertRecipe = async (recipe: Recipe, options?: { localOnly?: boolean }): Promise<Recipe> => {
    // Normalize image URLs to portable canonical paths
    recipe = normalizeRecipeImages(recipe);

    // If sharing to family, tag with current family ID locally immediately so it shows up in "Family" tab
    const currentFamilyId = getCurrentFamilyId();
    if (recipe.shareToFamily && currentFamilyId && !recipe.familyId && !options?.localOnly) {
        recipe.familyId = currentFamilyId;
    }

    // Always ensure the local recipe has the latest timestamp when saving. A favorite or a rating stays on this device,
    // so it doesn't count: with a new timestamp, this copy would hide a family member's later edit.
    recipe.updatedAt = options?.localOnly && recipe.updatedAt ? recipe.updatedAt : Date.now();

    await idb.put(STORE_RECIPES, recipe);
    
    if (options?.localOnly) return recipe;

    // A family recipe that becomes private keeps its photos: tell the server they're still in use
    if (!recipe.shareToFamily) {
        const keys = findImageKeys(recipe);
        for (const session of keys.length > 0 ? getSavedSessions().filter(s => !s.expired) : []) {
            apiCall('/images/keep', 'POST', { keys }, { customToken: session.token }).catch(() => {});
        }
    }

    if (hasAuthToken() && recipe.shareToFamily) {
        const targetFamilyId = recipe.familyId || currentFamilyId || undefined;
        try {
            return await postRecipe(recipe, getFamilyToken(targetFamilyId));
        } catch (e) {
            // Queue for sync
            await addToSyncQueue({ id: recipe.id, action: 'upsert', data: recipe, store: STORE_RECIPES, timestamp: Date.now(), targetFamilyId });
        }
    }
    return recipe;
};

export const deleteRecipe = async (id: string, options?: { keepReviews?: boolean }) => {
    if (!options?.keepReviews) {
        await deleteReviewsForTarget(id);
    }
    
    const recipe = await getRecipe(id);
    const targetFamilyId = recipe?.familyId || getCurrentFamilyId();
    
    await idb.remove(STORE_RECIPES, id);
    
    if (hasAuthToken() && recipe?.shareToFamily) {
        try {
            await apiCall(`/recipes?id=${id}`, 'DELETE', undefined, { skipAuthRedirect: true, customToken: getFamilyToken(targetFamilyId) });
        } catch (e) {
            await addToSyncQueue({ id, action: 'delete', store: STORE_RECIPES, timestamp: Date.now(), targetFamilyId: targetFamilyId || undefined });
        }
    }
};

export const crossDeleteRecipe = async (recipeId: string, targetFamilyId: string) => {
    const customToken = getFamilyToken(targetFamilyId);
    if (!customToken) {
        console.warn(`Skipping cross-delete to ${targetFamilyId}: Not authenticated`);
        return;
    }

    try {
        await apiCall(`/recipes?id=${recipeId}`, 'DELETE', undefined, { skipAuthRedirect: true, customToken });
    } catch (e) {
        await addToSyncQueue({ id: recipeId, action: 'delete', store: STORE_RECIPES, timestamp: Date.now(), targetFamilyId });
    }
};

// --- Shopping ---

export const getShoppingList = async (): Promise<ShoppingItem[]> => {
    return idb.getAll<ShoppingItem>(STORE_SHOPPING);
};

export const upsertShoppingItem = async (item: ShoppingItem) => {
    await idb.put(STORE_SHOPPING, item);
    window.dispatchEvent(new Event('shopping-updated'));
    // Local only - no sync
};

// Several at once, so the app only reloads once
export const upsertShoppingItems = async (items: ShoppingItem[]) => {
    for (const item of items) await idb.put(STORE_SHOPPING, item);
    window.dispatchEvent(new Event('shopping-updated'));
};

export const deleteShoppingItem = async (id: string) => {
    await idb.remove(STORE_SHOPPING, id);
    window.dispatchEvent(new Event('shopping-updated'));
};

export const clearShoppingList = async (purchasedOnly: boolean) => {
    if (purchasedOnly) {
        const all = await idb.getAll<ShoppingItem>(STORE_SHOPPING);
        const toDelete = all.filter(i => i.isChecked);
        for(const item of toDelete) await idb.remove(STORE_SHOPPING, item.id);
    } else {
        const all = await idb.getAll<ShoppingItem>(STORE_SHOPPING);
        for(const item of all) await idb.remove(STORE_SHOPPING, item.id);
    }
    window.dispatchEvent(new Event('shopping-updated'));
};

// --- Meal Plans ---

export const getMealPlans = async (): Promise<MealPlan[]> => {
    return idb.getAll<MealPlan>(STORE_PLANS);
};

export const upsertMealPlan = async (plan: MealPlan) => {
    await idb.put(STORE_PLANS, plan);
    window.dispatchEvent(new Event('plans-updated'));
};

export const deleteMealPlan = async (id: string) => {
    await idb.remove(STORE_PLANS, id);
    window.dispatchEvent(new Event('plans-updated'));
};

// --- Sync Queue ---

export const getSyncQueue = async () => {
    return idb.getSyncQueue();
};

export const addToSyncQueue = async (item: SyncQueueItem) => {
    await idb.addToSyncQueue(item);
    window.dispatchEvent(new Event('queue-updated'));
};

export const removeFromSyncQueue = async (id: string) => {
    await idb.removeFromSyncQueue(id);
    window.dispatchEvent(new Event('queue-updated'));
};

// --- Unsaved recipe drafts ---

export const recipeDraftKey = (recipeId?: string) => recipeId ? `mykitchen_recipe_draft_${recipeId}` : 'mykitchen_recipe_draft_new';

// --- Images ---

// The photos on our own server that something mentions
export const findImageKeys = (value: unknown): string[] =>
    Array.from(new Set((JSON.stringify(value) || '').match(/[a-f0-9]{64}\.[a-z0-9]+/gi) || []));

// Everything on this device that shows a photo, including recipes the server doesn't know about and unsaved drafts
export const getImageKeysOnDevice = async (): Promise<Set<string>> => {
    const stored = await Promise.all([idb.getAll(STORE_RECIPES), idb.getAll(STORE_RESTAURANTS), idb.getSyncQueue()]);
    const drafts = isLocalStorageAvailable ? Object.keys(window.localStorage).filter(k => k.includes('_draft_')).map(safeGetItem) : [];
    return new Set(findImageKeys([stored, drafts]));
};

// Uploads a photo. Pass the family whose recipe or place it's for, or 'private' for one that stays on this device.
export const uploadImage = async (blob: Blob, forFamilyId: string = 'private'): Promise<string> => {
    const token = getFamilyToken(forFamilyId) || safeGetItem(STORAGE_KEY_TOKEN);
    // Signed out: the photo stays on this device, inside the recipe
    if (!token) {
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
        });
    }

    const formData = new FormData();
    formData.append('file', blob);
    formData.append('scope', forFamilyId === 'private' ? 'device' : 'family');

    const headers: any = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${getApiBase()}/images`, {
        method: 'POST',
        headers,
        body: formData
    });

    if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: '' }));
        throw new Error(error || `Upload failed (${res.status})`);
    }
    const data = await res.json();
    
    // Return canonical relative path
    if (data.key) {
        return `/api/images?key=${data.key}`;
    }
    if (data.url && typeof data.url === 'string') {
        const m = data.url.match(/\/api\/images\?key=([a-zA-Z0-9._-]+)/);
        if (m) return `/api/images?key=${m[1]}`;
        return data.url;
    }
    throw new Error("Invalid server image response");
};

// --- Auth ---

export const authenticate = async (familyName: string, password: string): Promise<{ success: boolean, error?: string }> => {
    try {
        const res = await apiCall('/auth/login', 'POST', { familyName, password });
        if (res.token) {
            handleLoginSuccess(res.token, res.familyId, res.name, res.isAdmin);
            return { success: true };
        }
        return { success: false, error: 'Invalid response' };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};

export const registerFamily = async (familyName: string, password: string, adminPassword: string): Promise<{ success: boolean, error?: string }> => {
    try {
        const res = await apiCall('/auth/register', 'POST', { familyName, password, adminPassword });
        if (res.token) {
            handleLoginSuccess(res.token, res.familyId, res.name, res.isAdmin);
            return { success: true };
        }
        return { success: false, error: 'Invalid response' };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};

export interface FamilyLink {
    token: string;
    type: 'temporary' | 'view' | 'permanent';
    createdAt: number;
    expiresAt: number | null;
}

export const getFamilyLinkUrl = (link: Pick<FamilyLink, 'token' | 'type'>): string =>
    `${getShareOrigin()}/?${link.type === 'view' ? 'view_family' : 'temp_join'}=${link.token}`;

export const generateFamilyLink = async (type: FamilyLink['type'], customToken?: string): Promise<{ success: boolean; url?: string; error?: string }> => {
    try {
        const res = await apiCall('/family-links/generate', 'POST', { type }, { customToken });
        return { success: true, url: getFamilyLinkUrl({ token: res.token, type }) };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};

export const listFamilyLinks = async (customToken?: string): Promise<FamilyLink[]> => {
    return apiCall('/family-links', 'GET', undefined, { customToken });
};

export const cancelFamilyLink = async (token: string, customToken?: string): Promise<void> => {
    await apiCall(`/family-links?token=${encodeURIComponent(token)}`, 'DELETE', undefined, { customToken });
};

export const useFamilyJoinLink = async (token: string): Promise<{ success: boolean; error?: string }> => {
    try {
        const res = await apiCall('/family-links/join', 'POST', { token });
        if (res.token) {
            handleLoginSuccess(res.token, res.familyId, res.name);
            return { success: true };
        }
        return { success: false, error: 'Invalid response' };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};

export const fetchPublicFamily = async (token: string): Promise<{ familyName: string, recipes: Recipe[] } | null> => {
    try {
        // Unauthenticated fetch, avoiding apiCall
        const res = await fetch(`${getApiBase()}/family-links/view/${token}`);
        if (!res.ok) throw new Error("Link invalid or expired");
        return await res.json();
    } catch (e) {
        console.error(e);
        return null;
    }
};

const handleLoginSuccess = (token: string, familyId: string, name: string, isAdmin?: boolean) => {
    safeSetItem(STORAGE_KEY_TOKEN, token);
    safeSetItem(STORAGE_KEY_FAMILY_ID, familyId);
    safeSetItem(STORAGE_KEY_FAMILY_NAME, name);
    
    // Save session
    const sessions = getSavedSessions();
    if (!sessions.find(s => s.id === familyId)) {
        saveSessions([...sessions, { id: familyId, name, token, isAdmin }]);
    } else {
        saveSessions(sessions.map(s => s.id === familyId ? { id: s.id, name, token, isAdmin: isAdmin ?? s.isAdmin } : s));
    }
    
    window.dispatchEvent(new CustomEvent('auth-changed'));

    // Send waiting changes first, so the sync after it doesn't bring back older versions
    retrySync().catch(() => {}).then(() => syncDown());
};

export const isCurrentFamilyAdmin = (): boolean => {
    const familyId = getCurrentFamilyId();
    if (!familyId || familyId === 'private') return true; // private is always admin
    const session = getSavedSessions().find(s => s.id === familyId);
    return !!session?.isAdmin;
};

export const switchFamily = (familyId: string) => {
    if (familyId === 'private') {
        safeRemoveItem(STORAGE_KEY_TOKEN);
        safeRemoveItem(STORAGE_KEY_FAMILY_ID);
        safeRemoveItem(STORAGE_KEY_FAMILY_NAME);
        window.dispatchEvent(new CustomEvent('auth-changed'));
        return;
    }

    const sessions = getSavedSessions();
    const session = sessions.find(s => s.id === familyId);
    if (session) {
        safeSetItem(STORAGE_KEY_TOKEN, session.token);
        safeSetItem(STORAGE_KEY_FAMILY_ID, session.id);
        safeSetItem(STORAGE_KEY_FAMILY_NAME, session.name);
    }
    window.dispatchEvent(new CustomEvent('auth-changed'));
};

export const logout = async (familyId?: string) => {
    if (familyId) {
        const sessions = getSavedSessions().filter(s => s.id !== familyId);
        safeSetItem(STORAGE_KEY_SESSIONS, JSON.stringify(sessions));
        if (getCurrentFamilyId() === familyId) {
            safeRemoveItem(STORAGE_KEY_TOKEN);
            safeRemoveItem(STORAGE_KEY_FAMILY_ID);
            safeRemoveItem(STORAGE_KEY_FAMILY_NAME);
            
            // Pick next available
            if (sessions.length > 0) {
                switchFamily(sessions[0].id);
            }
        }
        window.dispatchEvent(new CustomEvent('auth-changed'));
    } else {
        safeClear(); 
        saveSessions([]);
        await idb.clearAllStores();
        if (typeof caches !== 'undefined') await caches.delete('mykitchen-media').catch(() => {}); // Photos saved for offline use, see pwa/sw.js
        window.location.reload();
    }
};

// Generic admin action handler
export const adminAction = async (action: 'update_passwords' | 'delete_family' | 'rename_family' | 'verify' | 'image_stats' | 'cleanup_images' | string, data: any, customToken?: string) => {
    try {
        const res = await apiCall('/admin', 'POST', { action, ...data }, { customToken });
        return { success: true, ...res };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
};


// --- Restaurants & Voting ---

export const upsertRestaurant = async (r: Restaurant, options?: { localOnly?: boolean }) => {
    // If sharing to family, tag with current family ID locally immediately
    const currentFamilyId = getCurrentFamilyId();
    if (r.familyId === 'current' && currentFamilyId) {
        r.familyId = currentFamilyId;
    }

    await idb.put(STORE_RESTAURANTS, r);
    
    if (options?.localOnly) return;

    if (hasAuthToken() && r.familyId && r.familyId !== 'private') {
        try {
            await apiCall('/restaurants', 'POST', r);
        } catch (e: any) {
            if (e.code === 'id_taken') {
                // Another family has this ID, for example after moving a place between families: ours gets a new one
                const oldId = r.id;
                r = { ...r, id: uuidv4() };
                await idb.put(STORE_RESTAURANTS, r);
                for (const review of await getReviewsForTarget(oldId)) await idb.put(STORE_REVIEWS, { ...review, targetId: r.id });
                await idb.remove(STORE_RESTAURANTS, oldId);
            }
            // Queue for sync
            await addToSyncQueue({ id: r.id, action: 'upsert', data: r, store: STORE_RESTAURANTS, timestamp: Date.now() });
        }
    }
};

export const deleteRestaurant = async (id: string) => {
    const place = await idb.getOne<Restaurant>(STORE_RESTAURANTS, id);
    await deleteReviewsForTarget(id);
    await idb.remove(STORE_RESTAURANTS, id);
    if (hasAuthToken() && place?.familyId !== 'private') {
        try {
            await apiCall(`/restaurants?id=${id}`, 'DELETE');
        } catch (e) {
            await addToSyncQueue({ id, action: 'delete', store: STORE_RESTAURANTS, timestamp: Date.now() });
        }
    }
};

// A place kept in several families has its own ID in each, so one family's copy never overwrites another's
const restaurantIdInFamily = (restaurantId: string, familyId: string) => `${restaurantId}:${familyId}`;

export const crossPostRestaurant = async (restaurant: Restaurant, targetFamilyId: string) => {
    const customToken = getFamilyToken(targetFamilyId);
    if (!customToken) throw new Error("Not authenticated with target family");
    
    const id = restaurant.familyId === targetFamilyId ? restaurant.id : restaurantIdInFamily(restaurant.id, targetFamilyId);
    const sharedRestaurant = { ...restaurant, id, familyId: targetFamilyId };

    try {
        await apiCall('/restaurants', 'POST', sharedRestaurant, { skipAuthRedirect: true, customToken });
    } catch (e) {
        // Queue for sync using the target family's token
        await addToSyncQueue({ id, action: 'upsert', data: sharedRestaurant, store: STORE_RESTAURANTS, timestamp: Date.now(), targetFamilyId });
    }
};

export const crossDeleteRestaurant = async (restaurantId: string, targetFamilyId: string) => {
    const customToken = getFamilyToken(targetFamilyId);
    if (!customToken) throw new Error("Not authenticated with target family");

    for (const id of [restaurantId, restaurantIdInFamily(restaurantId, targetFamilyId)]) {
        await apiCall(`/restaurants?id=${encodeURIComponent(id)}`, 'DELETE', undefined, { skipAuthRedirect: true, customToken });
    }
};

export const createVoteSession = async (subset?: Restaurant[], mode: 'list' | 'swipe' = 'list'): Promise<VoteSession | null> => {
    const settings = await getSettings();
    if (!ENABLE_RESTAURANTS || settings.enableRestaurants === false) return null;
    const restaurants = subset || await getRestaurants();
    try {
        const { hostKey, ...session } = await apiCall('/vote_sessions', 'POST', { deviceId: getDeviceId(), restaurants, mode });
        safeSetItem(`vote_host_${session.id}`, hostKey); // Proves this device started the vote
        return session;
    } catch (e) { console.error(e); return null; }
};

export const joinSession = async (code: string): Promise<{ session: VoteSession, votes: Vote[], restaurants: Restaurant[] } | null> => {
    try {
        const res = await apiCall(`/vote_sessions?code=${code}`);
        return res;
    } catch (e) { console.error(e); return null; }
};

export const submitVote = async (sessionId: string, restaurantId: string, voteValue: number) => {
    try {
        await apiCall('/votes', 'POST', { sessionId, restaurantId, voteValue, deviceId: getDeviceId() });
    } catch (e) { console.error(e); }
};

export const endSession = async (sessionId: string) => {
    try {
        const hostKey = safeGetItem(`vote_host_${sessionId}`) || '';
        await apiCall(`/vote_sessions?id=${sessionId}&hostKey=${encodeURIComponent(hostKey)}`, 'DELETE');
        safeRemoveItem(`vote_host_${sessionId}`);
    } catch (e) { console.error(e); }
};
