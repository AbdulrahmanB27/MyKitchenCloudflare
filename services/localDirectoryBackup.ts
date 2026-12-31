import { Recipe, AppSettings, Review, MealPlan, ShoppingItem } from '../types';
import * as db from './db';
import * as idb from './idb';
import { STORE_SHOPPING } from '../constants';

const FS_DB_NAME = 'mykitchen_fs_storage';
const FS_STORE_NAME = 'handles';
const HANDLE_KEY = 'backup_dir_handle';

/**
 * Check if the current browser environment supports the W3C File System Access API
 */
export const isNativeFileSystemSupported = (): boolean => {
    return (
        typeof window !== 'undefined' &&
        'showDirectoryPicker' in window &&
        typeof (window as any).showDirectoryPicker === 'function'
    );
};

/**
 * Open isolated IndexedDB for storing the FileSystemDirectoryHandle
 */
const openHandleDB = (): Promise<IDBDatabase> => {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            return reject(new Error('IndexedDB not available'));
        }
        const request = indexedDB.open(FS_DB_NAME, 1);
        request.onupgradeneeded = (e) => {
            const database = (e.target as IDBOpenDBRequest).result;
            if (!database.objectStoreNames.contains(FS_STORE_NAME)) {
                database.createObjectStore(FS_STORE_NAME);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
};

/**
 * Save directory handle to IndexedDB
 */
export const saveDirectoryHandle = async (handle: any): Promise<void> => {
    try {
        const database = await openHandleDB();
        return new Promise((resolve, reject) => {
            const tx = database.transaction(FS_STORE_NAME, 'readwrite');
            const store = tx.objectStore(FS_STORE_NAME);
            const req = store.put(handle, HANDLE_KEY);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch (e) {
        console.warn('Failed to save directory handle in IndexedDB:', e);
    }
};

/**
 * Retrieve directory handle from IndexedDB
 */
export const getDirectoryHandle = async (): Promise<any | null> => {
    try {
        const database = await openHandleDB();
        return new Promise((resolve, reject) => {
            const tx = database.transaction(FS_STORE_NAME, 'readonly');
            const store = tx.objectStore(FS_STORE_NAME);
            const req = store.get(HANDLE_KEY);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch {
        return null;
    }
};

/**
 * Clear directory handle from IndexedDB
 */
export const clearDirectoryHandle = async (): Promise<void> => {
    try {
        const database = await openHandleDB();
        return new Promise((resolve, reject) => {
            const tx = database.transaction(FS_STORE_NAME, 'readwrite');
            const store = tx.objectStore(FS_STORE_NAME);
            const req = store.delete(HANDLE_KEY);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    } catch {
        // ignore
    }
};

/**
 * Verify or query permission for the handle
 */
export const verifyDirectoryPermission = async (
    handle: any,
    promptIfNecessary: boolean = false
): Promise<boolean> => {
    if (!handle) return false;
    try {
        const options = { mode: 'readwrite' };
        if (typeof handle.queryPermission === 'function') {
            const status = await handle.queryPermission(options);
            if (status === 'granted') {
                return true;
            }
        }
        if (promptIfNecessary && typeof handle.requestPermission === 'function') {
            const status = await handle.requestPermission(options);
            return status === 'granted';
        }
        return false;
    } catch (e) {
        console.warn('Permission query/request error:', e);
        return false;
    }
};

/**
 * Prompts user to pick a folder on their computer / mounted drive.
 */
export const requestDirectoryPicker = async (): Promise<{ handle: any; folderName: string }> => {
    if (!isNativeFileSystemSupported()) {
        throw new Error('File System Access API is not supported in this browser.');
    }

    const handle = await (window as any).showDirectoryPicker({
        mode: 'readwrite',
        startIn: 'documents',
    });

    await saveDirectoryHandle(handle);
    return {
        handle,
        folderName: handle.name || 'Selected Folder',
    };
};

/**
 * Filter recipes based on selected family scope
 */
export const filterRecipesByScope = (recipes: Recipe[], scope?: string): Recipe[] => {
    if (!scope || scope === 'all') return recipes;
    if (scope === 'private') {
        return recipes.filter(r => !r.familyId || r.familyId === 'private');
    }
    return recipes.filter(r => r.familyId === scope || r.tenantIds?.includes(scope));
};

/**
 * Prune old automatic backups when the backup limit is reached.
 * CRITICAL RULE:
 * - ONLY prunes files matching "mykitchen_auto_backup_"
 * - NEVER deletes "mykitchen_manual_backup_" (manual backups stay forever unless deleted by the user)
 * - NEVER deletes "mykitchen_backup_latest.json"
 */
const pruneAutomaticBackups = async (handle: any, limitCount: number) => {
    if (!limitCount || limitCount <= 0 || !handle.values) return;
    try {
        const autoFiles: string[] = [];
        for await (const entry of handle.values()) {
            if (
                entry.kind === 'file' &&
                entry.name.startsWith('mykitchen_auto_backup_') &&
                entry.name.endsWith('.json')
            ) {
                autoFiles.push(entry.name);
            }
        }

        if (autoFiles.length > limitCount) {
            // Sort ascending (earliest timestamp first)
            autoFiles.sort();
            const removeCount = autoFiles.length - limitCount;
            const toRemove = autoFiles.slice(0, removeCount);
            for (const filename of toRemove) {
                try {
                    await handle.removeEntry(filename);
                } catch {
                    // ignore non-fatal deletion failure
                }
            }
        }
    } catch (err) {
        console.warn('Could not prune automatic backups:', err);
    }
};

/**
 * Packages and writes backup files to the connected directory.
 * Distinguishes between automatic backups and manual backups.
 */
export const writeBackupToDirectory = async (
    allRecipes: Recipe[],
    settings: AppSettings,
    isManual: boolean = false,
    reviews?: Review[]
): Promise<{ success: boolean; filename: string; count: number; backupType: 'auto' | 'manual'; error?: string }> => {
    try {
        const handle = await getDirectoryHandle();
        if (!handle) {
            return { 
                success: false, 
                filename: '', 
                count: 0, 
                backupType: isManual ? 'manual' : 'auto', 
                error: 'No directory handle found' 
            };
        }

        // Verify permission
        const hasPermission = await verifyDirectoryPermission(handle, isManual);
        if (!hasPermission) {
            return { 
                success: false, 
                filename: '', 
                count: 0, 
                backupType: isManual ? 'manual' : 'auto',
                error: 'Directory permission not granted. Open Settings to grant access.' 
            };
        }

        const config = settings.directoryBackup;
        const scope = config?.familyScope || 'all';
        const targetRecipes = filterRecipesByScope(allRecipes, scope);

        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const timePart = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
        const timestamp = now.getTime();

        // Optional reviews
        let targetReviews: Review[] = [];
        if (config?.includeReviews !== false) {
            targetReviews = reviews || (await db.getAllReviews().catch(() => []));
        }

        // Optional meal plans & shopping list
        let mealPlans: MealPlan[] = [];
        let shoppingItems: ShoppingItem[] = [];
        if (config?.includePlansAndShopping !== false) {
            mealPlans = await db.getMealPlans().catch(() => []);
            shoppingItems = await idb.getAll<ShoppingItem>(STORE_SHOPPING).catch(() => []);
        }

        // Prepare backup payload
        const payload = {
            version: 1,
            format: 'mykitchen_native_backup',
            backupType: isManual ? 'manual' : 'auto',
            timestamp,
            date: now.toISOString(),
            scope,
            scopeName: config?.familyScopeName || (scope === 'all' ? 'All Recipes' : scope === 'private' ? 'Personal Vault' : 'Specific Family'),
            totalRecipes: targetRecipes.length,
            recipes: targetRecipes,
            reviews: targetReviews,
            mealPlans,
            shoppingItems,
            settings: {
                theme: settings.theme,
                compactMobileView: settings.compactMobileView,
                enableRecipeSwipe: settings.enableRecipeSwipe,
                enableRestaurants: settings.enableRestaurants,
            },
        };

        const jsonString = JSON.stringify(payload, null, 2);

        // Name distinguishes manual vs automatic
        const targetFilename = isManual 
            ? `mykitchen_manual_backup_${datePart}_${timePart}.json`
            : `mykitchen_auto_backup_${datePart}_${timePart}.json`;

        // 1. Write the backup file
        const fileHandle = await handle.getFileHandle(targetFilename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(jsonString);
        await writable.close();

        // 2. Also update 'mykitchen_backup_latest.json'
        try {
            const latestFileHandle = await handle.getFileHandle('mykitchen_backup_latest.json', { create: true });
            const latestWritable = await latestFileHandle.createWritable();
            await latestWritable.write(jsonString);
            await latestWritable.close();
        } catch {
            // non-fatal
        }

        // 3. If automatic backup and limit is set, prune earliest automatic backups
        // (Manual backups are never pruned)
        if (!isManual && config?.limitEnabled !== false) {
            const limit = config?.limitCount ?? 10;
            if (limit > 0) {
                await pruneAutomaticBackups(handle, limit);
            }
        }

        return {
            success: true,
            filename: targetFilename,
            count: targetRecipes.length,
            backupType: isManual ? 'manual' : 'auto',
        };
    } catch (err: any) {
        console.error('Failed to write backup to directory:', err);
        return {
            success: false,
            filename: '',
            count: 0,
            backupType: isManual ? 'manual' : 'auto',
            error: err?.message || 'Unknown write error',
        };
    }
};

/**
 * Checks if a scheduled backup is due and runs it quietly
 */
export const checkAndRunAutoDirectoryBackup = async (
    recipes: Recipe[],
    settings: AppSettings,
    onUpdateSettings: (s: AppSettings) => void
): Promise<boolean> => {
    const config = settings.directoryBackup;
    if (!config || !config.enabled || !isNativeFileSystemSupported()) {
        return false;
    }

    const frequency = config.frequency || 'daily';
    if (frequency === 'manual') {
        return false;
    }

    const now = Date.now();
    const lastBackup = config.lastBackupTime || 0;

    let intervalMs = 24 * 60 * 60 * 1000; // daily default
    if (frequency === 'hourly') {
        intervalMs = 60 * 60 * 1000;
    } else if (frequency === '6hours') {
        intervalMs = 6 * 60 * 60 * 1000;
    } else if (frequency === '12hours') {
        intervalMs = 12 * 60 * 60 * 1000;
    } else if (frequency === 'weekly') {
        intervalMs = 7 * 24 * 60 * 60 * 1000;
    } else if (frequency === 'monthly') {
        intervalMs = 30 * 24 * 60 * 60 * 1000;
    } else if (frequency === 'onChange') {
        intervalMs = 60 * 1000; // 1 min debounce
    }

    if (now - lastBackup < intervalMs) {
        return false; // Not due yet
    }

    // Run as automatic backup
    const result = await writeBackupToDirectory(recipes, settings, false);
    if (result.success) {
        onUpdateSettings({
            ...settings,
            directoryBackup: {
                ...config,
                lastBackupTime: now,
                lastBackupStatus: 'success',
                lastErrorMessage: undefined,
                lastBackupCount: result.count,
                lastBackupType: 'auto',
            },
        });
        return true;
    } else {
        onUpdateSettings({
            ...settings,
            directoryBackup: {
                ...config,
                lastBackupStatus: 'error',
                lastErrorMessage: result.error,
            },
        });
        return false;
    }
};
