
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import { Search, Plus, ChevronLeft, ChevronRight, Cloud, CloudOff, Users, User, RefreshCw, Loader2, UtensilsCrossed, AlertCircle, Check, BookOpen, Calendar, ShoppingCart, Menu, X as CloseIcon, Archive, Refrigerator, Settings, Link as LinkIcon, Play, ChefHat, Sparkles } from 'lucide-react';
import { Recipe, AppSettings, RecipeCategory, SortOption } from './types';
import * as db from './services/db';
import { downloadBackup, restoreBackup } from './services/backup';
import { ENABLE_RESTAURANTS, ENABLE_RECIPE_SWIPE, ENABLE_VOICE_EXPERIMENTAL } from './constants';
import { v4 as uuidv4 } from 'uuid';
import { sanitize } from './utils/validation';
import { addDays, toLocalDateKey } from './utils/dates';
import { findMissingIngredients, findRecipeById, toListItem } from './utils/shopping';
import RecipeCard from './components/RecipeCard';
import RecipeDetail from './components/RecipeDetail';
import RecipeForm from './components/RecipeForm';
import ShoppingList from './components/ShoppingList';
import MealPlanner from './components/MealPlanner';
import Recommendations from './components/Recommendations';
import RestaurantList from './components/RestaurantList';
import AuthModal from './components/AuthModal';
import PublicRecipeView from './components/PublicRecipeView';
import SortMenu from './components/SortMenu';
import DeleteConfirmationModal from './components/DeleteConfirmationModal';
import CustomModal from './components/CustomModal';
import SettingsModal from './components/SettingsModal';
import RecipeSwipeMode from './components/RecipeSwipeMode';
import GlobalTooltip from './components/GlobalTooltip';
import Checkbox from './components/Checkbox';
import MissingIngredientsBanner from './components/MissingIngredientsBanner';
import TimerBar from './components/TimerBar';
import { KitchenTimer } from './utils/timers';
import { createSampleRecipes } from './utils/sampleRecipes';
import { isDialogOpen } from './components/Dialog';
import { AIVideoImportModal } from './components/AIVideoImportModal';
import { clearRecipeTranslationCache } from './services/recipeTranslation';
import { checkAndRunAutoDirectoryBackup } from './services/localDirectoryBackup';

const getRecipeSignature = (r: Recipe) => {
    if (!r) return "";
    const signatureObj = {
        name: r.name || "",
        description: r.description || "",
        ingredients: r.ingredients || [],
        instructions: r.instructions || [],
        prepTime: r.prepTime,
        prepTimeMax: r.prepTimeMax,
        cookTime: r.cookTime,
        cookTimeMax: r.cookTimeMax,
        servings: r.servings,
        yieldUnit: r.yieldUnit,
        category: r.category,
        tags: r.tags || [],
        image: r.image,
        video: r.video,
        source: r.source,
        nutrition: r.nutrition,
        storageNotes: r.storageNotes,
        cookware: r.cookware || []
    };
    return JSON.stringify(signatureObj);
};

const mergeIdenticalRecipes = (recipesList: Recipe[]) => {
    const signatureMap = new Map<string, Recipe>();
    
    if (!Array.isArray(recipesList)) return [];

    for (const r of recipesList) {
        if (!r) continue;
        const sig = getRecipeSignature(r);
        if (!sig) continue;
        
        if (signatureMap.has(sig)) {
            const existing = signatureMap.get(sig)!;
            const allTenants = new Set([
                ...(existing.tenantIds || []), 
                ...(r.tenantIds || []),
                existing.familyId !== 'private' ? existing.familyId : null,
                r.familyId !== 'private' ? r.familyId : null
            ].filter(Boolean) as string[]);
            
            existing.favorite = existing.favorite || r.favorite;
            existing.tenantIds = Array.from(allTenants);
            
            if (!existing.mergedIds) existing.mergedIds = [existing.id];
            if (!existing.mergedIds.includes(r.id)) {
                existing.mergedIds.push(r.id);
            }
        } else {
            const copy = JSON.parse(JSON.stringify(r));
            copy.mergedIds = [copy.id];
            signatureMap.set(sig, copy);
        }
    }
    return Array.from(signatureMap.values());
};

const App: React.FC = () => {
  const NAV_BTN_BASE = "flex items-center gap-4 px-5 py-3 rounded-lg text-sm font-medium transition-all w-full border border-transparent";
  const NAV_BTN_INACTIVE = "text-text-secondary dark:text-text-secondary-dark hover:bg-gray-50 dark:hover:bg-white/5 hover:text-forest-green dark:hover:text-white";
  const NAV_BTN_ACTIVE = "bg-forest-green/10 text-forest-green border-forest-green/20 dark:bg-active-green dark:border-transparent dark:text-accent-herb font-bold shadow-sm hover:bg-forest-green/20 dark:hover:bg-active-green/90";

  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [pinnedTags, setPinnedTags] = useState<string[]>(['Dinner', 'Healthy', 'Quick']); // Defaults
  const [settings, setSettings] = useState<AppSettings>({ 
      theme: 'system', 
      autoSync: true,
      enableRestaurants: ENABLE_RESTAURANTS,
      enableRecipeSwipe: ENABLE_RECIPE_SWIPE,
      enableExperimentalVoice: ENABLE_VOICE_EXPERIMENTAL
  });
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [pendingSyncIds, setPendingSyncIds] = useState<Set<string>>(new Set());
  
  // View State
  const [currentView, setCurrentView] = useState<'recipes' | 'shopping' | 'planner' | 'settings' | 'recommendations' | 'restaurants'>('recipes');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sharedRecipeId, setSharedRecipeId] = useState<string | null>(null);
  const [shareToken, setShareToken] = useState<string | null>(null);

  // UI State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<RecipeCategory | 'All'>('All');
  
  // Filters
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [filterFavorites, setFilterFavorites] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [familyFilter, setFamilyFilter] = useState<'all' | 'mine' | 'family'>('all');
  const [selectedFamilyId, setSelectedFamilyId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortOption>('name');
  
  const [activeRecipeId, setActiveRecipeId] = useState<string | null>(null);
  const [isRecipeSwipeMode, setIsRecipeSwipeMode] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isCookMode, setIsCookMode] = useState(false);
  
  // Auth State
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState<boolean | 'ai'>(false);
  const openAISettings = () => setShowSettingsModal('ai'); // At the box for the person's AI key
  const [authModalView, setAuthModalView] = useState<'login' | 'register' | 'switch'>('login');
  const [authModalFamilyName, setAuthModalFamilyName] = useState('');
  const [authVersion, setAuthVersion] = useState(0);
  
  // Public Link State
  const [publicFamilyView, setPublicFamilyView] = useState<{ familyName: string, recipes: Recipe[] } | null>(null);
  const [isLoadingLink, setIsLoadingLink] = useState(false);

  
  // Delete Modal State
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [recipeToDelete, setRecipeToDelete] = useState<Recipe | null>(null);

  // AI Video Import State
  const [isAIVideoModalOpen, setIsAIVideoModalOpen] = useState(false);
  const [sharedVideoUrl, setSharedVideoUrl] = useState('');

  useEffect(() => {
    const handleIncomingSharedUrl = (raw: string) => {
      if (!raw || typeof raw !== 'string') return;
      const urlMatch = raw.match(/https?:\/\/[^\s]+/i);
      const url = urlMatch ? urlMatch[0] : (raw.startsWith('http') ? raw : '');
      if (url) {
        setSharedVideoUrl(url);
        setIsAIVideoModalOpen(true);
      }
    };

    try {
      const urlParams = new URLSearchParams(window.location.search);
      const shared = urlParams.get('url') || urlParams.get('text') || urlParams.get('share_url');
      if (shared) {
        handleIncomingSharedUrl(shared);
        // Clean URL search params without page reload
        window.history.replaceState({}, '', window.location.pathname);
      } else if ((window as any).__sharedUrl) {
        handleIncomingSharedUrl((window as any).__sharedUrl);
      }
    } catch {
      // ignore
    }

    const onShareEvent = (e: any) => {
      const detail = e.detail || (window as any).__sharedUrl;
      if (detail) handleIncomingSharedUrl(detail);
    };

    window.addEventListener('mykitchen:share_url', onShareEvent);
    return () => {
      window.removeEventListener('mykitchen:share_url', onShareEvent);
    };
  }, []);

  const handleAIVideoRecipeSave = async (recipe: Recipe) => {
    // For the family when signed in, and otherwise only on this device
    const familyId = db.getCurrentFamilyId();
    const isSignedIn = !!familyId && db.hasAuthToken();
    const id = uuidv4();
    await db.upsertRecipe({ ...recipe, id, familyId: isSignedIn ? familyId : 'private', shareToFamily: isSignedIn });
    await loadData();
    setActiveRecipeId(id);
    setIsAIVideoModalOpen(false);
    showToast(`"${recipe.name}" imported and added!`);
  };
  
  // Missing ingredients reminder
  const [upcomingMissingRecipes, setUpcomingMissingRecipes] = useState<Recipe[]>([]);
  const [isBannerDismissed, setIsBannerDismissed] = useState(false);
  
  // A recipe that is waiting for a sign-in to be saved, and how to tell the form what came of it
  const pendingSave = useRef<{ recipe: Recipe, finish: (saved: boolean) => void } | null>(null);

  // Toast State
  const [toast, setToast] = useState<{ message: string, visible: boolean, type?: 'success' | 'error' }>({ message: '', visible: false, type: 'success' });

  // Custom Modal State
  const [modalState, setModalState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type: 'alert' | 'confirm';
    onConfirm?: () => void;
    onCancel?: () => void;
  }>({ isOpen: false, title: '', message: '', type: 'alert' });

  const showAlert = (title: string, message: string, onConfirm?: () => void) => {
    setModalState({
      isOpen: true,
      title,
      message,
      type: 'alert',
      onConfirm: () => {
        setModalState(prev => ({ ...prev, isOpen: false }));
        onConfirm?.();
      }
    });
  };

  const showConfirm = (title: string, message: string, onConfirm: () => void, onCancel?: () => void) => {
    setModalState({
      isOpen: true,
      title,
      message,
      type: 'confirm',
      onConfirm: () => {
        setModalState(prev => ({ ...prev, isOpen: false }));
        onConfirm();
      },
      onCancel: () => {
        setModalState(prev => ({ ...prev, isOpen: false }));
        onCancel?.();
      }
    });
  };

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
      setToast({ message, visible: true, type });
      setTimeout(() => setToast(prev => ({ ...prev, visible: false })), 3000);
  };

  // --- Import Logic ---
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // So the same file can be picked again
    if (!file) return;
    try {
        const result = await restoreBackup(await file.text());
        if (result.settings) {
            setSettings(result.settings);
            applyTheme(result.settings.theme);
        }
        await loadData();
        const parts = [`Added ${result.recipes} ${result.recipes === 1 ? 'recipe' : 'recipes'}`];
        if (result.other > 0) parts.push(`${result.other} other items`);
        showToast(`${parts.join(' and ')}.${result.alreadyHere > 0 ? ` ${result.alreadyHere} ${result.alreadyHere === 1 ? 'was' : 'were'} already here.` : ''}`, 'success');
    } catch (err: any) {
        console.error(err);
        showToast(err instanceof SyntaxError ? "That file can't be read. Pick a backup saved from MyKitchen." : err.message, 'error');
    }
  };

  const handleExport = async () => {
    try {
        const backup = await downloadBackup();
        showToast(`Backup saved with ${backup.recipes.length} ${backup.recipes.length === 1 ? 'recipe' : 'recipes'}.`, 'success');
    } catch (err) {
        console.error(err);
        showToast("The backup couldn't be saved. Try again.", 'error');
    }
  };

  // --- Effects ---

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // An open dialog handles its own Escape key
      if (e.key === 'Escape' && !isDialogOpen()) {
        if (activeRecipeId) {
          setActiveRecipeId(null);
          return;
        }
        if (isMobileMenuOpen) {
          setIsMobileMenuOpen(false);
          return;
        }
        if (currentView !== 'recipes') {
          setCurrentView('recipes');
          return;
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [showDeleteModal, showAuthModal, isFormOpen, editingRecipe, activeRecipeId, isMobileMenuOpen, currentView]);

  // --- History Management for Hardware Back Button ---
  const isPoppingState = useRef(false);
  
  useEffect(() => {
      // Sync state to history whenever significant view state changes
      if (loading) return;
      if (isPoppingState.current) {
          isPoppingState.current = false;
          return;
      }

      const currentState = {
          view: currentView,
          recipeId: activeRecipeId,
          isForm: isFormOpen || !!editingRecipe,
          isCook: isCookMode
      };

      // Only push if different from current history state
      const histState = window.history.state;
      const isDifferent = !histState || 
          histState.view !== currentState.view || 
          histState.recipeId !== currentState.recipeId || 
          histState.isForm !== currentState.isForm || 
          histState.isCook !== currentState.isCook;

      if (isDifferent) {
          window.history.pushState(currentState, '');
      }
  }, [currentView, activeRecipeId, isFormOpen, editingRecipe, isCookMode, loading]);

  useEffect(() => {
      const handlePopState = (event: PopStateEvent) => {
          const state = event.state;
          isPoppingState.current = true;
          
          if (state) {
              setCurrentView(state.view || 'recipes');
              setActiveRecipeId(state.recipeId || null);
              if (!state.isForm) {
                  setIsFormOpen(false);
                  setEditingRecipe(null);
              }
              setIsCookMode(state.isCook || false);
          } else {
              // Level 0: Home
              setCurrentView('recipes');
              setActiveRecipeId(null);
              setIsFormOpen(false);
              setEditingRecipe(null);
              setIsCookMode(false);
          }
      };

      // Initialize history
      window.history.replaceState({ view: 'recipes', recipeId: null, isForm: false, isCook: false }, '');
      
      window.addEventListener('popstate', handlePopState);
      return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Tapping a running timer opens its recipe in cook mode
  const openTimer = (timer: KitchenTimer) => {
      const recipe = findRecipeById(recipes, timer.recipeId);
      if (!recipe) return;
      setActiveRecipeId(recipe.id);
      setIsCookMode(true);
  };

  const loadData = async () => {
    try {
      const [loadedRecipes, queue] = await Promise.all([
          db.getAllRecipes(),
          db.getSyncQueue()
      ]);
      const mergedRecipes = mergeIdenticalRecipes(loadedRecipes);
      setRecipes(mergedRecipes);
      // Track which IDs are pending sync
      const pendingIds = new Set(queue.map(q => q.id));
      setPendingSyncIds(pendingIds);
      
      // Check for missing ingredients
      checkMissingIngredients(mergedRecipes);
      
      return mergedRecipes;
    } catch (err) {
      console.error("Failed to load recipes", err);
      return [];
    }
  };

  const checkMissingIngredients = async (currentRecipes: Recipe[]) => {
      try {
          const [plans, shopping] = await Promise.all([db.getMealPlans(), db.getShoppingList()]);
          const availableSet = new Set(db.getAvailableIngredients());

          const today = new Date();
          const datesToCheck = [0, 1, 2].map(days => toLocalDateKey(addDays(today, days)));
          
          // Get all recipes planned for the next 3 days
          const upcomingPlans = plans.filter(p => datesToCheck.includes(p.date));
          const recipesWithMissing = new Set<string>();
          
          for (const plan of upcomingPlans) {
              const recipe = findRecipeById(currentRecipes, plan.recipeId);
              if (recipe && findMissingIngredients(recipe, availableSet, shopping).length > 0) recipesWithMissing.add(recipe.id);
          }
          
          const missing = currentRecipes.filter(r => recipesWithMissing.has(r.id));
          setUpcomingMissingRecipes(missing);
      } catch (err) {
          console.error("Error checking missing ingredients", err);
      }
  };

  const handleAddMissingIngredients = async () => {
    if (upcomingMissingRecipes.length === 0) return;

    try {
        const shopping = await db.getShoppingList();
        const availableSet = new Set(db.getAvailableIngredients());
        const missing = upcomingMissingRecipes.flatMap(recipe =>
            findMissingIngredients(recipe, availableSet, shopping).map(ing => toListItem(ing, recipe)));
        await db.upsertShoppingItems(missing);

        showToast(`Added ${missing.length} missing ${missing.length === 1 ? 'ingredient' : 'ingredients'} to list!`, 'success');
        // loadData will be triggered by the custom event 'shopping-updated' dispatched in db.ts
    } catch (e) {
        console.error("Failed to add missing ingredients", e);
        showToast("Failed to add ingredients", "error");
    }
  };

  useEffect(() => {
    const init = async () => {
        try {
            console.log("Initializing MyKitchen Dashboard...");
            const [loadedRecipes, loadedSettings] = await Promise.all([
                db.getAllRecipes().catch(err => { console.error("IDB Recipes load failed", err); return []; }),
                db.getSettings().catch(err => { console.error("IDB Settings load failed", err); return { theme: 'system', autoSync: true } as AppSettings; })
            ]);
            
            setSettings(loadedSettings);
            applyTheme(loadedSettings.theme);

            const mergedRecipes = await loadData();
            setRecipes(mergedRecipes);
            
            // Check queue initially
            const queue = await db.getSyncQueue();
            setPendingSyncIds(new Set(queue.map(q => q.id)));
            
            // Preload restaurants if enabled
            if (loadedSettings.enableRestaurants ?? ENABLE_RESTAURANTS) {
                db.getRestaurants(); 
            }

            // Sync in the background, so recipes on this device show right away
            const startSync = async () => {
                await db.upgradeSavedSessions();
                await db.retrySync();
                await db.syncDown();
            };
            if (navigator.onLine && db.hasAuthToken()) startSync().catch(err => console.warn("Background sync failed", err));

            // Copy the recipes to the chosen folder, when that's switched on
            if (loadedSettings.directoryBackup?.enabled && mergedRecipes.length > 0) {
                checkAndRunAutoDirectoryBackup(mergedRecipes, loadedSettings, handleUpdateSettings);
            }
        } catch (e) {
            console.error("CRITICAL: Initialization failed", e);
        } finally {
            console.log("Initialization complete.");
            setLoading(false);
        }
    };
    init();

    // Listen for auth requests from DB service
    db.setAuthCallback(() => {
        setAuthModalView('login');
        setShowAuthModal(true);
    });

    // Listen for background sync updates - NOW ONLY RELOADS LOCAL DATA
    const handleUpdates = () => loadData();
    window.addEventListener('recipes-updated', handleUpdates);
    window.addEventListener('plans-updated', handleUpdates);
    window.addEventListener('shopping-updated', handleUpdates);
    window.addEventListener('available-updated', handleUpdates);
    
    // Listen for queue updates separately to update status indicator instantly
    const handleQueueUpdate = async () => {
        const queue = await db.getSyncQueue();
        setPendingSyncIds(new Set(queue.map(q => q.id)));
    };
    window.addEventListener('queue-updated', handleQueueUpdate);
    
    // Listen for visibility change to sync when app comes to foreground
    const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && navigator.onLine && db.hasAuthToken()) {
            
            db.retrySync();
            db.syncDown();
        }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handleAuthChange = () => {
        setAuthVersion(v => v + 1);
        loadData();
    };
    window.addEventListener('auth-changed', handleAuthChange);

    // A recipe can get a new ID while it's sent to a family, so keep the open one open
    const handleRecipeIdChange = (e: Event) => {
        const { from, to } = (e as CustomEvent<{ from: string, to: string }>).detail;
        setActiveRecipeId(current => current === from ? to : current);
    };
    window.addEventListener('recipe-id-changed', handleRecipeIdChange);

    return () => {
        window.removeEventListener('recipe-id-changed', handleRecipeIdChange);
        window.removeEventListener('recipes-updated', handleUpdates);
        window.removeEventListener('queue-updated', handleQueueUpdate);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('auth-changed', handleAuthChange);
    };
  }, []);

  // Periodic background check for native local directory auto-backup
  useEffect(() => {
    const interval = setInterval(() => {
      if (recipes.length > 0 && settings.directoryBackup?.enabled) {
        checkAndRunAutoDirectoryBackup(recipes, settings, handleUpdateSettings);
      }
    }, 60 * 60 * 1000); // Check once an hour
    return () => clearInterval(interval);
  }, [recipes, settings]);

  // Check for shared recipe link and family links
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedIdParam = params.get('shared_recipe') || params.get('recipeId');
    const shareTokenParam = params.get('share');
    
    const joinFamilyNameParam = params.get('join_family');
    const tempJoinToken = params.get('temp_join');
    const viewFamilyToken = params.get('view_family');

    const handleLinks = async () => {
        if (joinFamilyNameParam) {
            setAuthModalFamilyName(joinFamilyNameParam);
            setAuthModalView('login');
            setShowAuthModal(true);
            window.history.replaceState({}, '', window.location.pathname);
        } else if (tempJoinToken) {
            setIsLoadingLink(true);
            const res = await db.useFamilyJoinLink(tempJoinToken);
            setIsLoadingLink(false);
            if (res.success) {
                showToast("Joined family successfully!", "success");
                window.location.replace(window.location.pathname); // Reload totally to reflect auth
            } else {
                showToast(res.error || "Failed to join", "error");
                window.history.replaceState({}, '', window.location.pathname);
            }
        } else if (viewFamilyToken) {
            setIsLoadingLink(true);
            const data = await db.fetchPublicFamily(viewFamilyToken);
            setIsLoadingLink(false);
            if (data) {
                setPublicFamilyView(data);
            } else {
                showToast("View link invalid or expired", "error");
            }
            window.history.replaceState({}, '', window.location.pathname);
        }
    };
    handleLinks();

    if (sharedIdParam && shareTokenParam) {
        setSharedRecipeId(sharedIdParam);
        setShareToken(shareTokenParam);
        window.history.replaceState({}, '', window.location.pathname);
    } else if (sharedIdParam) {
        setSharedRecipeId(sharedIdParam);
        window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // Monitor Online Status
  useEffect(() => {
    const handleOnline = () => {
        setIsOnline(true);
        if (db.hasAuthToken()) {
            db.retrySync();
            db.syncDown();
        }
    };
    const handleOffline = () => setIsOnline(false);
    
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    
    return () => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Apply theme change
  const applyTheme = (theme: 'light' | 'dark' | 'system') => {
    const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', isDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#192019' : '#FAFBF9');
    }
  };

  // React to system theme changes in real-time
  useEffect(() => {
    if (settings.theme !== 'system') return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => applyTheme('system');

    // Modern browsers use addEventListener, older ones use addListener
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleChange);
    } else {
      mediaQuery.addListener(handleChange);
    }

    return () => {
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', handleChange);
      } else {
        mediaQuery.removeListener(handleChange);
      }
    };
  }, [settings.theme]);

  const handleUpdateSettings = (newSettings: AppSettings) => {
    setSettings(newSettings);
    db.saveSettings(newSettings);
    applyTheme(newSettings.theme);
  };

  const toggleAutoSync = () => {
      const newSettings = { ...settings, autoSync: !settings.autoSync };
      setSettings(newSettings);
      db.saveSettings(newSettings);
      if (newSettings.autoSync) {
          db.syncDown();
          loadData(); 
      }
  };

  // --- Computed ---

  const currentFamilyId = useMemo(() => db.getCurrentFamilyId(), [authVersion]);
  const isUserLoggedIn = useMemo(() => db.isUserLoggedIn(), [authVersion]);
  const expiredSession = useMemo(() => db.getExpiredSessions()[0], [authVersion]);

  const joinedFamilies = useMemo(() => {
    const sessions = db.getSavedSessions();
    return sessions.map(s => ({
      ...s,
      recipeCount: recipes.filter(r => r.shareToFamily && (r.familyId === s.id || (r.tenantIds && r.tenantIds?.includes(s.id)))).length
    })).sort((a, b) => b.recipeCount - a.recipeCount);
  }, [recipes, authVersion]);

  const filteredRecipes = useMemo(() => {
    let result = recipes;

    // Filter Logic
    if (familyFilter === 'mine') {
        // Show local only (not shared)
        result = result.filter(r => !r.shareToFamily);
    } else if (familyFilter === 'family') {
        // Show recipes for a specific family if selected, otherwise all shared
        if (selectedFamilyId) {
            result = result.filter(r => r.shareToFamily && (r.familyId === selectedFamilyId || (r.tenantIds && r.tenantIds.includes(selectedFamilyId))));
        } else {
            result = result.filter(r => r.shareToFamily);
        }
    } else if (familyFilter === 'all') {
        // "All" includes all recipes (both private "mine" and shared "family")
        // No additional filtering needed here as result starts as all recipes
    }

    if (!showArchived) result = result.filter(r => !r.archived);
    if (selectedCategory !== 'All') result = result.filter(r => r.category === selectedCategory);
    if (filterFavorites) result = result.filter(r => r.favorite);

    if (selectedTags.size > 0) {
        result = result.filter(r => {
            for (const tag of selectedTags) {
                const hasTag = r.tags.includes(tag);
                const isAuthor = r.addedBy === tag;
                if (!hasTag && !isAuthor) return false;
            }
            return true;
        });
    }

    if (searchQuery) {
      const q = sanitize(searchQuery).toLowerCase();
      result = result.filter(r => 
        r.name?.toLowerCase().includes(q) || 
        r.description?.toLowerCase().includes(q) ||
        r.addedBy?.toLowerCase().includes(q) ||
        r.source?.author?.toLowerCase().includes(q) ||
        r.source?.name?.toLowerCase().includes(q) ||
        r.category?.toLowerCase().includes(q) ||
        r.tags?.some(t => t.toLowerCase().includes(q)) ||
        r.cookware?.some(c => c.toLowerCase().includes(q)) ||
        r.ingredients?.some(i => i.item?.toLowerCase().includes(q)) ||
        r.components?.some(comp => comp.ingredients?.some(i => i.item?.toLowerCase().includes(q)))
      );
    }

    return result.sort((a, b) => {
        if (a.favorite && !b.favorite) return -1;
        if (!a.favorite && b.favorite) return 1;

        switch (sortBy) {
            case 'name': return a.name.localeCompare(b.name);
            case 'time': return ((a.prepTime || 0) + (a.cookTime || 0)) - ((b.prepTime || 0) + (b.cookTime || 0));
            case 'rating': 
                const rateA = a.averageRating || 0;
                const rateB = b.averageRating || 0;
                return rateB - rateA;
            case 'calories': return (a.nutrition?.calories || 9999) - (b.nutrition?.calories || 9999);
            default: return a.name.localeCompare(b.name);
        }
    });
  }, [recipes, selectedCategory, searchQuery, showArchived, sortBy, selectedTags, filterFavorites, familyFilter, currentFamilyId, selectedFamilyId]);

  const availableTags = useMemo(() => {
    const tags = new Set<string>();
    recipes.forEach(r => {
        r.tags.forEach(t => tags.add(t));
        if (r.addedBy) tags.add(r.addedBy);
    });
    return ['All', 'Favorites', ...Array.from(tags).sort()];
  }, [recipes]);

  // --- Handlers ---

  const handleToggleTag = (tag: string) => {
    if (tag === 'All') {
        setSelectedTags(new Set());
        setFilterFavorites(false);
        return;
    }
    if (tag === 'Favorites') {
        setFilterFavorites(!filterFavorites);
        return;
    }
    const next = new Set(selectedTags);
    if (next.has(tag)) next.delete(tag); else next.add(tag);
    setSelectedTags(next);
  };

  const performSave = async (recipe: Recipe) => {
      // Restore mergedIds from editing state to update all siblings
      const mergedIds = editingRecipe?.mergedIds || [recipe.id];
      
      const recipeToSave = { ...recipe };
      delete recipeToSave.mergedIds;
      mergedIds.forEach(clearRecipeTranslationCache);

      const validFamilyIds = new Set<string>(recipeToSave.tenantIds || []);
      if (recipeToSave.familyId) validFamilyIds.add(recipeToSave.familyId);

      // Update the base recipe and all its merged clone copies
      const promises = mergedIds.map(async (id) => {
          const sibling = await db.getRecipe(id);
          if (sibling) {
               const siblingFamily = sibling.familyId || 'private';
               if (siblingFamily !== 'private' && !validFamilyIds.has(siblingFamily)) {
                    // This sibling family was unchecked in the UI. RecipeForm already cross-deleted it remotely.
                    // Delete it locally so it won't be re-uploaded and won't be merged anymore.
                    await db.deleteRecipe(sibling.id, { keepReviews: true });
                    return;
               }

               // Preserve the sibling's exact IDs and tenant ownership metadata, just update the content
               const updatedSibling = {
                   ...recipeToSave,
                   id: sibling.id,
                   familyId: sibling.familyId,
                   tenantId: sibling.tenantId,
                   tenantIds: recipeToSave.tenantIds
               };
               await db.upsertRecipe(updatedSibling);
          } else if (id === recipeToSave.id) {
               await db.upsertRecipe(recipeToSave);
          }
      });
      
      await Promise.all(promises);
      const updatedList = await loadData();
      setIsFormOpen(false);
      setEditingRecipe(null);
      // If set to backup on change, trigger silent directory update
      if (settings.directoryBackup?.enabled && settings.directoryBackup?.frequency === 'onChange' && updatedList.length > 0) {
          checkAndRunAutoDirectoryBackup(updatedList, settings, handleUpdateSettings);
      }
  };

  const handleSaveRecipe = async (recipe: Recipe): Promise<boolean> => {
    if (recipe.shareToFamily && !db.hasAuthToken()) {
        setAuthModalView('login');
        setShowAuthModal(true);
        return new Promise(finish => { pendingSave.current = { recipe, finish }; });
    }
    await performSave(recipe);
    return true;
  };

  const handleAuthSuccess = () => {
      const waiting = pendingSave.current;
      pendingSave.current = null;
      if (waiting) performSave(waiting.recipe).then(() => waiting.finish(true), () => waiting.finish(false));
      loadData(); 
  };

  const closeAuthModal = () => {
      setShowAuthModal(false);
      pendingSave.current?.finish(false);
      pendingSave.current = null;
  };

  const addSampleRecipes = async () => {
    for (const recipe of createSampleRecipes()) await db.upsertRecipe(recipe);
    await loadData();
    showToast('Five recipes added. Open one to cook, or plan it for tonight.', 'success');
  };

  const handleToggleFavorite = async (e: React.MouseEvent | null, recipe: Recipe) => {
    if (e) e.stopPropagation();
    
    // Remove mergedIds before saving
    const recipeToSave = { ...recipe };
    const mergedIds = recipe.mergedIds || [recipe.id];
    delete recipeToSave.mergedIds;
    
    const newFavoriteStatus = !recipeToSave.favorite;

    const promises = mergedIds.map(async (id) => {
        const sibling = await db.getRecipe(id);
        if (sibling) {
            const updated = { ...sibling, favorite: newFavoriteStatus };
            delete updated.mergedIds;
            await db.upsertRecipe(updated, { localOnly: true });
        } else if (id === recipeToSave.id) {
            const updated = { ...recipeToSave, favorite: newFavoriteStatus };
            await db.upsertRecipe(updated, { localOnly: true });
        }
    });

    await Promise.all(promises);
    await loadData();
  };

  const handleDeleteRecipe = async (id: string) => {
    const recipe = recipes.find(r => r.id === id);
    if (!recipe) return;

    if (recipe.shareToFamily && !db.hasAuthToken()) {
        setAuthModalView('login');
        setShowAuthModal(true);
        return;
    }
    
    setRecipeToDelete(recipe);
    setShowDeleteModal(true);
  };

  const confirmDeleteRecipe = async (selectedFamilyIds: string[]) => {
      if (!recipeToDelete) return;

      const currentFamilyId = db.getCurrentFamilyId();
      const promises: Promise<any>[] = [];
      
      const idsToDelete = recipeToDelete.mergedIds && recipeToDelete.mergedIds.length > 0 
          ? recipeToDelete.mergedIds 
          : [recipeToDelete.id];

      for (const id of idsToDelete) {
          for (const familyId of selectedFamilyIds) {
              if (familyId === 'private' || familyId === currentFamilyId) {
                  // Local Delete (handles sync if needed)
                  promises.push(db.deleteRecipe(id));
              } else {
                  // Cross Delete
                  promises.push(db.crossDeleteRecipe(id, familyId));
              }
          }
      }

      try {
          await Promise.all(promises);
          await loadData();
          setIsFormOpen(false);
          setEditingRecipe(null);
          setActiveRecipeId(null);
      } catch (e: any) {
          console.error(e);
          showToast(`Failed to delete: ${e.message}`, 'error');
      } finally {
          setShowDeleteModal(false);
          setRecipeToDelete(null);
      }
  };

  const getSyncStatus = () => {
      if (!settings.autoSync) return { icon: <RefreshCw size={10} />, text: 'Paused', color: 'text-gray-400' };
      if (!isOnline) return { icon: <CloudOff size={10} />, text: 'Offline', color: 'text-yellow-500' };
      if (pendingSyncIds.size > 0) return { icon: <Loader2 size={10} className="animate-spin" />, text: 'Syncing...', color: 'text-blue-500' };
      return { icon: <Cloud size={10} />, text: 'Synced', color: 'text-forest-green dark:text-accent-herb' };
  };

  const syncStatus = getSyncStatus();
  const currentFamilyName = db.getCurrentFamilyName();

  const handleSaveSharedRecipe = async (recipe: Recipe) => {
    const familyId = db.getCurrentFamilyId();
    if (!db.isCapacitorActive() && (!familyId || !db.hasAuthToken())) {
        showAlert("Authentication Required", "Please log in or join a kitchen library to save recipes on desktop browsers.");
        setAuthModalView('login');
        setShowAuthModal(true);
        return;
    }
    const shouldShare = !!familyId && db.hasAuthToken();

    // A link to a recipe that's already in this kitchen just opens it
    const existing = await db.getRecipe(recipe.id);
    if (existing) {
        setSharedRecipeId(null);
        setShareToken(null);
        setActiveRecipeId(existing.id);
        showToast("This recipe is already in your kitchen.", 'success');
        return;
    }

    // Our copy gets its own ID, so saving it never touches the recipe it came from
    const cloned: Recipe = {
        ...recipe,
        id: uuidv4(),
        familyId: familyId || 'private',
        tenantIds: familyId ? [familyId] : [],
        tenantId: familyId || 'private',
        shareToFamily: shouldShare,
        source: {
            ...recipe.source,
            name: recipe.source?.name || 'Shared Link',
            author: recipe.addedBy || recipe.source?.author
        },
        addedBy: 'Me',
        favorite: false,
        archived: false,
        averageRating: undefined,
        reviewCount: undefined,
        createdAt: Date.now(),
        updatedAt: Date.now()
    };
    delete cloned.mergedIds;
    delete cloned.lastOpenedAt;
    delete cloned.lastCookedAt;
    
    await db.upsertRecipe(cloned);
    setSharedRecipeId(null);
    setShareToken(null);
    window.history.replaceState({}, '', window.location.pathname);
    showToast("Recipe saved to My Kitchen!", 'success');
    loadData();
  };

  // --- Render ---

  if (loading) return (
    <div className="flex flex-col items-center justify-center h-screen bg-white dark:bg-bg-dark text-forest-green dark:text-accent-herb gap-4" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <Loader2 size={40} className="animate-spin" />
      <span className="font-bold tracking-tight">Loading MyKitchen...</span>
    </div>
  );

  if (sharedRecipeId) {
      return <PublicRecipeView recipeId={sharedRecipeId} recipe={shareToken ? undefined : publicFamilyView?.recipes.find(r => r?.id === sharedRecipeId)} shareToken={shareToken} onClose={() => { setSharedRecipeId(null); setShareToken(null); }} onSave={handleSaveSharedRecipe} />;
  }

  return (
    <div 
      className="flex h-screen overflow-hidden font-sans bg-bg-white dark:bg-bg-dark text-text-main dark:text-white transition-colors duration-200"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)'
      }}
    >
      
      {/* Mobile Sidebar Overlay */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-[90] md:hidden backdrop-blur-sm"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside 
        className={`fixed md:relative inset-y-0 left-0 z-[100] transform transition-all duration-300 border-r border-border-thin dark:border-border-dark bg-sidebar-mint dark:bg-sidebar-dark flex flex-col ${isMobileMenuOpen ? 'translate-x-0 w-72 shadow-2xl' : '-translate-x-full md:translate-x-0 max-md:invisible'} ${isSidebarCollapsed ? 'md:w-20' : 'md:w-72'}`}
      >
        <div className="px-4 py-6 flex items-center justify-center h-24">
            {!isSidebarCollapsed ? (
                <button
                    type="button"
                    aria-label="MyKitchen, all recipes"
                    onClick={() => { setCurrentView('recipes'); setActiveRecipeId(null); }}
                    className="flex items-center justify-center gap-2.5 w-full cursor-pointer group select-none transition-transform hover:scale-[1.02] px-2"
                >
                    <div className="flex items-center justify-center text-forest-green dark:text-accent-herb drop-shadow-sm shrink-0">
                        <ChefHat size={30} strokeWidth={2.4} />
                    </div>
                    <div className="flex items-center justify-center">
                        <img 
                            src="/script-light.png" 
                            alt="MyKitchen" 
                            className="h-9 w-auto max-w-[155px] object-contain dark:hidden pointer-events-none select-none" 
                            loading="eager"
                            decoding="sync"
                        />
                        <img 
                            src="/script-dark.png" 
                            alt="MyKitchen" 
                            className="h-9 w-auto max-w-[155px] object-contain hidden dark:block pointer-events-none select-none" 
                            loading="eager"
                            decoding="sync"
                        />
                    </div>
                </button>
            ) : (
                <button
                    type="button"
                    aria-label="MyKitchen, all recipes"
                    onClick={() => { setCurrentView('recipes'); setActiveRecipeId(null); }}
                    className="flex items-center justify-center w-full cursor-pointer select-none transition-transform hover:scale-110"
                    data-tooltip="MyKitchen"
                    data-tooltip-position="right"
                >
                    <ChefHat size={32} className="text-forest-green dark:text-accent-herb transition-colors" strokeWidth={2.4} />
                </button>
            )}
        </div>

        {/* Desktop Sidebar Toggle */}
        <button aria-label={isSidebarCollapsed ? 'Wider menu' : 'Narrower menu'} 
            onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            className="hidden md:flex absolute -right-3 top-20 bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark rounded-full p-1 text-text-secondary hover:text-forest-green dark:hover:text-white shadow-sm z-50 items-center justify-center transition-colors"
            data-tooltip={isSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
            data-tooltip-position="right"
        >
            {isSidebarCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>

        <nav className={`flex-1 px-4 space-y-1 overflow-y-auto custom-scrollbar mt-2 ${isSidebarCollapsed ? 'no-scrollbar' : ''}`}>
            <div className="pb-4 space-y-1">
                <button 
                    onClick={() => { setCurrentView('recipes'); setIsMobileMenuOpen(false); setActiveRecipeId(null); }} 
                    className={`${NAV_BTN_BASE} ${currentView === 'recipes' && !activeRecipeId ? NAV_BTN_ACTIVE : NAV_BTN_INACTIVE} ${isSidebarCollapsed ? 'justify-center p-3' : ''}`}
                    data-tooltip={isSidebarCollapsed ? "Recipes" : undefined}
                    data-tooltip-position="right"
                >
                    <BookOpen size={isSidebarCollapsed ? 24 : 20} className={`shrink-0 ${currentView === 'recipes' && !activeRecipeId ? 'dark:text-accent-herb' : ''}`} /> 
                    {!isSidebarCollapsed && "Recipes"}
                </button>
                <button 
                    onClick={() => { setCurrentView('recommendations'); setIsMobileMenuOpen(false); setActiveRecipeId(null); }} 
                    className={`${NAV_BTN_BASE} ${currentView === 'recommendations' ? NAV_BTN_ACTIVE : NAV_BTN_INACTIVE} ${isSidebarCollapsed ? 'justify-center p-3' : ''}`}
                    data-tooltip={isSidebarCollapsed ? "What can I make?" : undefined}
                    data-tooltip-position="right"
                >
                    <Refrigerator size={isSidebarCollapsed ? 24 : 20} className={`shrink-0 ${currentView === 'recommendations' ? 'dark:text-accent-herb' : ''}`} /> 
                    {!isSidebarCollapsed && "What can I make?"}
                </button>
                <button 
                    onClick={() => { setCurrentView('planner'); setIsMobileMenuOpen(false); setActiveRecipeId(null); }} 
                    className={`${NAV_BTN_BASE} ${currentView === 'planner' ? NAV_BTN_ACTIVE : NAV_BTN_INACTIVE} ${isSidebarCollapsed ? 'justify-center p-3' : ''}`}
                    data-tooltip={isSidebarCollapsed ? "Planner" : undefined}
                    data-tooltip-position="right"
                >
                    <Calendar size={isSidebarCollapsed ? 24 : 20} className={`shrink-0 ${currentView === 'planner' ? 'dark:text-accent-herb' : ''}`} /> 
                    {!isSidebarCollapsed && "Planner"}
                </button>
                <button 
                    onClick={() => { setCurrentView('shopping'); setIsMobileMenuOpen(false); setActiveRecipeId(null); }} 
                    className={`${NAV_BTN_BASE} ${currentView === 'shopping' ? NAV_BTN_ACTIVE : NAV_BTN_INACTIVE} ${isSidebarCollapsed ? 'justify-center p-3' : ''}`}
                    data-tooltip={isSidebarCollapsed ? "Shopping List" : undefined}
                    data-tooltip-position="right"
                >
                    <ShoppingCart size={isSidebarCollapsed ? 24 : 20} className={`shrink-0 ${currentView === 'shopping' ? 'dark:text-accent-herb' : ''}`} /> 
                    {!isSidebarCollapsed && "Shopping List"}
                </button>
                
                {/* Eat Out Module */}
                {(settings.enableRestaurants ?? ENABLE_RESTAURANTS) && (
                    <button 
                        onClick={() => { setCurrentView('restaurants'); setIsMobileMenuOpen(false); setActiveRecipeId(null); }} 
                        className={`${NAV_BTN_BASE} ${currentView === 'restaurants' ? NAV_BTN_ACTIVE : NAV_BTN_INACTIVE} ${isSidebarCollapsed ? 'justify-center p-3' : ''}`}
                        data-tooltip={isSidebarCollapsed ? "Eat Out" : undefined}
                        data-tooltip-position="right"
                    >
                        <UtensilsCrossed size={isSidebarCollapsed ? 24 : 20} className={`shrink-0 ${currentView === 'restaurants' ? 'dark:text-accent-herb' : ''}`} />
                        {!isSidebarCollapsed && "Eat Out"}
                    </button>
                )}
            </div>
            
             <div className={`border-t border-border-thin dark:border-border-dark pt-4 ${isSidebarCollapsed ? 'flex flex-col items-center gap-4' : 'space-y-1'}`}>
                 {!isSidebarCollapsed && <h4 className="text-xs font-bold uppercase text-text-secondary px-3 mb-2 tracking-wider">Filters</h4>}
                 
                 {!isSidebarCollapsed ? (
                    <>
                        <div className="px-3 py-2">
                            <Checkbox 
                                checked={showArchived} 
                                onChange={setShowArchived} 
                                label="Show Archived" 
                                size="md"
                                className="hover:bg-white dark:hover:bg-white/5 p-2 -m-2 rounded-lg transition-colors"
                            />
                        </div>
                        
                        <div className="px-3 py-2">
                                     <div className="flex bg-gray-200 dark:bg-black/40 rounded-lg p-1 relative">
                                         {(db.isCapacitorActive() ? ['all', 'mine', 'family'] : ['all', 'family']).map((filter) => (
                                             <button 
                                                key={filter}
                                                onClick={() => setFamilyFilter(filter as any)} 
                                                className={`flex-1 text-xs font-bold py-1.5 rounded-md transition-colors relative z-10 ${
                                                    familyFilter === filter 
                                                        ? 'text-white dark:text-black' 
                                                        : 'text-text-secondary dark:text-text-secondary-dark hover:text-text-main dark:hover:text-white'
                                                }`}
                                             >
                                                 {filter.charAt(0).toUpperCase() + filter.slice(1)}
                                                 {familyFilter === filter && (
                                                     <motion.div
                                                         layoutId="activeFilter"
                                                         className="absolute inset-0 bg-forest-green dark:bg-accent-herb rounded-md shadow-sm -z-10"
                                                         transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                                                     />
                                                 )}
                                             </button>
                                         ))}
                                     </div>
                        </div>

                        {familyFilter === 'family' && joinedFamilies.length > 1 && (
                            <motion.div 
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="px-3 space-y-2 mt-2"
                            >
                                <h5 className="text-[10px] font-bold uppercase text-text-secondary px-1 mb-1 tracking-widest">Shared Libraries</h5>
                                {joinedFamilies.map((family, idx) => {
                                    const colors = [
                                        'bg-blue-50/50 dark:bg-blue-900/10 border-blue-100 dark:border-blue-800/50',
                                        'bg-amber-50/50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-800/50',
                                        'bg-rose-50/50 dark:bg-rose-900/10 border-rose-100 dark:border-rose-800/50',
                                        'bg-emerald-50/50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-800/50',
                                    ];
                                    const colorClass = colors[idx % colors.length];
                                    const isActive = selectedFamilyId === family.id;

                                    return (
                                        <button
                                            key={family.id}
                                            onClick={() => setSelectedFamilyId(isActive ? null : family.id)}
                                            className={`w-full text-left p-3 rounded-xl transition-all border group relative overflow-hidden ${
                                                isActive 
                                                    ? 'ring-2 ring-forest-green dark:ring-accent-herb border-transparent shadow-md scale-[1.02]' 
                                                    : `${colorClass} hover:scale-[1.01] hover:shadow-sm`
                                            }`}
                                        >
                                            <div className={`font-bold text-sm transition-colors ${isActive ? 'text-forest-green dark:text-accent-herb' : 'text-text-main dark:text-white'}`}>
                                                {family.name}
                                            </div>
                                            <div className="flex items-center gap-2 mt-1.5">
                                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                                                    isActive 
                                                        ? 'bg-forest-green text-white dark:bg-accent-herb dark:text-black' 
                                                        : 'bg-black/5 dark:bg-white/10 text-text-secondary dark:text-gray-400'
                                                }`}>
                                                    {family.recipeCount} recipes
                                                </span>
                                            </div>
                                            {isActive && (
                                                <div className="absolute top-2 right-2">
                                                    <Check size={14} className="text-forest-green dark:text-accent-herb" />
                                                </div>
                                            )}
                                        </button>
                                    );
                                })}
                            </motion.div>
                        )}
                    </>
                 ) : (
                    <>
                         <button onClick={() => setShowArchived(!showArchived)} className={`${NAV_BTN_BASE} justify-center p-3 ${showArchived ? 'text-forest-green dark:text-accent-herb' : ''}`} data-tooltip="Archived" data-tooltip-position="right">
                            <Archive size={isSidebarCollapsed ? 24 : 20} className="shrink-0" />
                         </button>
                         <button onClick={() => setFamilyFilter(db.isCapacitorActive() ? (familyFilter === 'all' ? 'mine' : 'all') : (familyFilter === 'all' ? 'family' : 'all'))} className={`${NAV_BTN_BASE} justify-center p-3 ${familyFilter !== 'all' ? 'text-forest-green dark:text-accent-herb' : ''}`} data-tooltip="Family Filter" data-tooltip-position="right">
                            <Users size={isSidebarCollapsed ? 24 : 20} className="shrink-0" />
                         </button>
                    </>
                 )}
             </div>
        </nav>
        <div className={`p-4 border-t border-border-thin dark:border-border-dark flex items-center ${isSidebarCollapsed ? 'justify-center flex-col gap-4' : 'justify-between'}`}>
            <div className={`flex items-center ${isSidebarCollapsed ? 'flex-col gap-4' : 'gap-1'}`}>
                <button 
                    onClick={() => { setAuthModalView('switch'); setShowAuthModal(true); }} 
                    className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-white hover:bg-white dark:hover:bg-white/5 rounded-full transition-all" 
                    data-tooltip="Switch Family / Logout"
                    data-tooltip-position={isSidebarCollapsed ? "right" : "top"}
                >
                    <Users size={isSidebarCollapsed ? 24 : 18} className="shrink-0" />
                </button>
            </div>
            <button 
                onClick={() => setShowSettingsModal(true)} 
                className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-white hover:bg-white dark:hover:bg-white/5 rounded-full transition-all" 
                data-tooltip="Settings"
                data-tooltip-position={isSidebarCollapsed ? "right" : "top"}
            >
                <Settings size={isSidebarCollapsed ? 24 : 18} className="shrink-0"/>
            </button>
        </div>
        <input type="file" ref={fileInputRef} onChange={handleFileImport} className="hidden" accept=".json,application/json" aria-label="Backup file" />
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col h-full overflow-hidden w-full relative bg-bg-subtle dark:bg-bg-dark">
        {!isBannerDismissed && upcomingMissingRecipes.length > 0 && (
            <MissingIngredientsBanner 
                missingRecipes={upcomingMissingRecipes}
                onDismiss={() => setIsBannerDismissed(true)}
                onViewList={() => { setCurrentView('shopping'); window.scrollTo(0, 0); }}
                onAddMissing={handleAddMissingIngredients}
            />
        )}
        
        {expiredSession && !activeRecipeId && (
            <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200 text-sm">
                <AlertCircle size={18} className="shrink-0" />
                <p className="flex-1 min-w-[200px]">
                    You were signed out of <strong>{expiredSession.name}</strong>. Your recipes are still on this device. Sign in again to keep them up to date.
                </p>
                <button
                    onClick={() => { setAuthModalFamilyName(expiredSession.name); setAuthModalView('login'); setShowAuthModal(true); }}
                    className="px-4 py-2 rounded-lg bg-amber-800 text-white dark:bg-amber-200 dark:text-amber-950 font-bold text-xs"
                >
                    Sign in
                </button>
            </div>
        )}

        {activeRecipeId ? (
            <RecipeDetail 
                recipeId={activeRecipeId}
                mergedTenantIds={recipes.find(r => r.id === activeRecipeId)?.tenantIds}
                onClose={() => setActiveRecipeId(null)} 
                isCookMode={isCookMode}
                setIsCookMode={setIsCookMode}
                onEdit={(r) => { setEditingRecipe(r); }} 
                onRefreshList={loadData}
                showToast={showToast}
                showAlert={showAlert}
                showConfirm={showConfirm}
                enableExperimentalVoice={settings.enableExperimentalVoice}
            />
        ) : (
            <>
                {currentView === 'planner' && <MealPlanner showToast={showToast} showConfirm={showConfirm} showAlert={showAlert} onOpenMenu={() => setIsMobileMenuOpen(true)} allRecipes={recipes} />}
                {currentView === 'shopping' && <ShoppingList showToast={showToast} showConfirm={showConfirm} showAlert={showAlert} onOpenMenu={() => setIsMobileMenuOpen(true)} allTags={availableTags} pinnedTags={pinnedTags} onOpenRecipe={(id) => {
                    const recipe = findRecipeById(recipes, id);
                    if (recipe) setActiveRecipeId(recipe.id);
                    else showToast("That recipe isn't in your kitchen any more.", 'error');
                }} settings={settings} onOpenAISettings={openAISettings} />}
                {currentView === 'recommendations' && <Recommendations showToast={showToast} showAlert={showAlert} showConfirm={showConfirm} onOpenMenu={() => setIsMobileMenuOpen(true)} recipes={recipes} onOpenRecipe={(r) => setActiveRecipeId(r.id)} settings={settings} onOpenAISettings={openAISettings} />}
                {currentView === 'restaurants' && (settings.enableRestaurants ?? ENABLE_RESTAURANTS) && <RestaurantList showToast={showToast} showConfirm={showConfirm} showAlert={showAlert} onOpenMenu={() => setIsMobileMenuOpen(true)} />}

                {currentView === 'recipes' && (
                    <div className="flex-1 flex flex-col h-full overflow-hidden relative">
                        <div className="md:hidden p-4 flex items-center gap-3 bg-bg-white dark:bg-sidebar-dark border-b border-border-thin dark:border-border-dark sticky top-0 z-40">
                            <button onClick={() => setIsMobileMenuOpen(true)} aria-label="Menu" data-tooltip="Open Menu" className="p-1 -ml-1 shrink-0 text-text-main dark:text-white">
                                <Menu size={24} />
                            </button>
                            <div className="relative flex-1 group">
                                <Search className="absolute left-0 top-1/2 -translate-y-1/2 text-text-secondary dark:text-text-secondary-dark group-focus-within:text-forest-green dark:group-focus-within:text-accent-herb transition-colors" size={18} />
                                <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search for recipes..." aria-label="Search for recipes" className="w-full pl-8 pr-4 py-2 bg-transparent border-b border-border-thin dark:border-border-dark focus:border-forest-green dark:focus:border-accent-herb focus:ring-0 text-base text-text-main dark:text-white placeholder:text-text-secondary outline-none transition-all font-normal" />
                            </div>
                            <div className="flex items-center gap-1">
                                <SortMenu 
                                    currentSort={sortBy} 
                                    onSortChange={(val) => setSortBy(val as SortOption)} 
                                    options={[
                                        { label: 'Name (A-Z)', value: 'name' },
                                        { label: 'Fastest', value: 'time' },
                                        { label: 'Top Rated', value: 'rating' },
                                        { label: 'Lowest Calories', value: 'calories' }
                                    ]}
                                />
                            </div>
                        </div>

                        <div className="flex-1 overflow-y-auto p-4 md:p-8 custom-scrollbar">
                            <div className="max-w-7xl mx-auto space-y-8">
                                <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
                                    <div className="relative flex-1 max-w-xl hidden md:block group">
                                        <Search className="absolute left-0 top-1/2 -translate-y-1/2 text-text-secondary dark:text-text-secondary-dark group-focus-within:text-forest-green dark:group-focus-within:text-accent-herb transition-colors" size={20} />
                                        <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search for recipes..." aria-label="Search for recipes" className="w-full pl-8 pr-4 py-3 bg-transparent border-b border-border-thin dark:border-border-dark focus:border-forest-green dark:focus:border-accent-herb focus:ring-0 text-base text-text-main dark:text-white placeholder:text-text-secondary outline-none transition-all font-normal" />
                                    </div>
                                    <div className="hidden md:flex gap-3 items-center">
                                        <SortMenu 
                                            currentSort={sortBy} 
                                            onSortChange={(val) => setSortBy(val as SortOption)} 
                                            options={[
                                                { label: 'Name (A-Z)', value: 'name' },
                                                { label: 'Fastest', value: 'time' },
                                                { label: 'Top Rated', value: 'rating' },
                                                { label: 'Lowest Calories', value: 'calories' }
                                            ]}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-4">
                                    <div className="flex justify-between items-center gap-4">
                                        <div className="grid grid-cols-4 gap-1.5 w-full sm:flex sm:w-auto sm:gap-2">
                                            {['All', 'Entrees', 'Sides', 'Desserts'].map(cat => (
                                                <button key={cat} onClick={() => setSelectedCategory(cat as any)} className={`px-1 sm:px-5 py-2 rounded-full text-xs sm:text-sm font-bold transition-all whitespace-nowrap flex items-center justify-center border ${selectedCategory === cat ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black border-transparent shadow-md transform scale-105' : 'bg-white dark:bg-card-dark text-text-secondary dark:text-text-secondary-dark hover:bg-gray-50 dark:hover:bg-card-hover border border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb'}`}>
                                                    {cat}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="flex gap-1 overflow-x-auto pb-2 no-scrollbar items-center w-full">
                                        {availableTags.map(tag => {
                                            const isActive = tag === 'All' ? (selectedTags.size === 0 && !filterFavorites) : (tag === 'Favorites' ? filterFavorites : selectedTags.has(tag));
                                            
                                            let activeClass = "bg-forest-green dark:bg-accent-herb text-white dark:text-black border-forest-green dark:border-accent-herb";
                                            if (tag === 'All') {
                                                activeClass = "bg-forest-green dark:bg-accent-herb text-white dark:text-black border-forest-green dark:border-accent-herb";
                                            } else if (tag === 'Favorites') {
                                                activeClass = "bg-forest-green dark:bg-card-dark text-white dark:text-accent-herb border-forest-green dark:border-border-dark";
                                            }

                                            return (
                                                <button key={tag} onClick={() => handleToggleTag(tag)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all border ${isActive ? activeClass + ' shadow-sm' : 'bg-transparent border-border-thin dark:border-border-dark text-text-secondary dark:text-text-secondary-dark hover:border-forest-green dark:hover:border-gray-500'}`}>
                                                    {tag}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>

                                {filteredRecipes.length === 0 ? (
                                    (() => {
                                        const isSearching = searchQuery.trim().length > 0;
                                        const isFiltered = selectedCategory !== 'All' || selectedTags.size > 0 || filterFavorites || (familyFilter !== 'all' && recipes.length > 0);

                                        // Searches or active filters always retain "No recipes found"
                                        if (isSearching || (recipes.length > 0 && isFiltered)) {
                                            return (
                                                <div className="text-center py-20 text-text-secondary rounded-2xl bg-white/50 dark:bg-card-dark/30">
                                                    <p className="text-lg font-medium text-text-main dark:text-white">No recipes found.</p>
                                                    <p className="text-sm mt-2 opacity-70">Try adjusting your search or filters.</p>
                                                    {(searchQuery || selectedCategory !== 'All' || selectedTags.size > 0 || filterFavorites || familyFilter !== 'all') && (
                                                        <button 
                                                            onClick={() => {
                                                                setSearchQuery('');
                                                                setSelectedCategory('All');
                                                                setSelectedTags(new Set());
                                                                setFilterFavorites(false);
                                                                setFamilyFilter('all');
                                                            }}
                                                            className="mt-4 px-4 py-2 text-xs font-semibold text-forest-green dark:text-accent-herb hover:underline"
                                                        >
                                                            Clear search & filters
                                                        </button>
                                                    )}
                                                </div>
                                            );
                                        }

                                        if (!isUserLoggedIn) {
                                            // Someone who signed in before is probably looking for their family's recipes
                                            const mightBeLoggedOut = db.hasSignedInBefore();
                                            return (
                                                <div className="max-w-md mx-auto text-center py-12 px-6 sm:px-8 my-6 rounded-3xl bg-white/70 dark:bg-card-dark/50 border border-border-thin dark:border-border-dark shadow-sm">
                                                    <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-forest-green/10 dark:bg-accent-herb/15 text-forest-green dark:text-accent-herb flex items-center justify-center">
                                                        <UtensilsCrossed size={28} />
                                                    </div>

                                                    <h2 className="text-xl font-bold text-text-main dark:text-white mb-2">
                                                        {mightBeLoggedOut ? 'No recipes yet' : 'Welcome to MyKitchen'}
                                                    </h2>

                                                    {mightBeLoggedOut && (
                                                        <div className="p-3.5 mb-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-800/40 text-amber-800 dark:text-amber-300 text-sm text-left flex items-start gap-2.5">
                                                            <AlertCircle size={18} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                                            <p className="leading-relaxed">
                                                                <strong>Reminder:</strong> You might be logged out. If you have recipes saved in a family kitchen, they will appear once you log back in.
                                                            </p>
                                                        </div>
                                                    )}

                                                    <p className="text-sm text-text-secondary dark:text-text-secondary-dark mb-6 leading-relaxed">
                                                        Keep your recipes in one place, plan the week, get a shopping list, and cook step by step with timers. No account needed.
                                                    </p>

                                                    <div className="flex flex-col gap-3">
                                                        {!mightBeLoggedOut && (
                                                            <button
                                                                onClick={addSampleRecipes}
                                                                className="w-full px-5 py-3 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black font-semibold text-sm shadow-md hover:bg-forest-green/90 dark:hover:bg-herb-hover transition-all flex items-center justify-center gap-2"
                                                            >
                                                                <BookOpen size={18} />
                                                                Try it with sample recipes
                                                            </button>
                                                        )}
                                                        <button
                                                            onClick={() => { setEditingRecipe(null); setIsFormOpen(true); }}
                                                            className={`w-full px-5 py-3 rounded-xl font-semibold text-sm transition-all flex items-center justify-center gap-2 ${mightBeLoggedOut
                                                                ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-md hover:bg-forest-green/90 dark:hover:bg-herb-hover'
                                                                : 'border border-border-thin dark:border-border-dark text-text-main dark:text-text-main-dark hover:bg-white dark:hover:bg-white/5'}`}
                                                        >
                                                            <Plus size={18} />
                                                            Add a Recipe
                                                        </button>
                                                        <button
                                                            onClick={() => { setAuthModalView('login'); setShowAuthModal(true); }}
                                                            className="w-full px-4 py-3 rounded-xl border border-border-thin dark:border-border-dark text-text-main dark:text-text-main-dark hover:bg-white dark:hover:bg-white/5 font-medium text-sm transition-all flex items-center justify-center gap-2"
                                                        >
                                                            <Users size={16} />
                                                            {mightBeLoggedOut ? 'Log In or Switch Family' : 'Join or Log In to a Family'}
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        }

                                        // Logged in, but 0 recipes in this family
                                        return (
                                            <div className="max-w-md mx-auto text-center py-12 px-6 sm:px-8 my-6 rounded-3xl bg-white/70 dark:bg-card-dark/50 border border-border-thin dark:border-border-dark shadow-sm">
                                                <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-forest-green/10 dark:bg-accent-herb/15 text-forest-green dark:text-accent-herb flex items-center justify-center">
                                                    <BookOpen size={28} />
                                                </div>

                                                <h3 className="text-xl font-bold text-text-main dark:text-white mb-2">
                                                    Your kitchen has no recipes yet
                                                </h3>

                                                <p className="text-xs sm:text-sm text-text-secondary dark:text-text-secondary-dark mb-6 leading-relaxed">
                                                    Start building your family recipe collection! Tap below to add your first recipe and share it with your family.
                                                </p>

                                                <button
                                                    onClick={() => { setEditingRecipe(null); setIsFormOpen(true); }}
                                                    className="px-6 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black font-semibold text-sm shadow-md hover:bg-forest-green/90 dark:hover:bg-herb-hover transition-all inline-flex items-center gap-2"
                                                >
                                                    <Plus size={18} />
                                                    Add Your First Recipe
                                                </button>
                                            </div>
                                        );
                                    })()
                                ) : (
                                    <div className={`grid ${settings.compactMobileView ? 'grid-cols-2' : 'grid-cols-1'} sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6 pb-20`}>
                                        {filteredRecipes.map(recipe => (
                                            <RecipeCard 
                                                key={recipe.id} 
                                                recipe={recipe} 
                                                onClick={(r) => setActiveRecipeId(r.id)} 
                                                onToggleFavorite={handleToggleFavorite} 
                                                compact={settings.compactMobileView}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="absolute bottom-8 right-8 flex flex-col gap-4 z-30">
                            {settings?.ai?.enabled && settings?.ai?.features?.videoExtraction && (
                                <button 
                                    onClick={() => setIsAIVideoModalOpen(true)}
                                    className="size-16 bg-gradient-to-r from-forest-green to-emerald-600 dark:from-accent-herb dark:to-emerald-500 text-white dark:text-black rounded-full shadow-xl flex items-center justify-center hover:scale-110 transition-all duration-300 group"
                                    data-tooltip="Import from Website or Video (AI)"
                                    data-tooltip-position="left"
                                >
                                    <Sparkles size={28} className="group-hover:rotate-12 transition-transform" />
                                </button>
                            )}
                            {settings.enableRecipeSwipe && (
                                <button 
                                    onClick={() => setIsRecipeSwipeMode(true)}
                                    className="size-16 bg-white dark:bg-card-dark text-forest-green dark:text-accent-herb rounded-full shadow-xl flex items-center justify-center hover:scale-105 transition-all duration-300 group"
                                    data-tooltip="Swipe through recipes"
                                    data-tooltip-position="left"
                                >
                                    <Play size={28} fill="currentColor" className="group-hover:scale-110 transition-transform" />
                                </button>
                            )}
                            <button 
                                onClick={() => { setEditingRecipe(null); setIsFormOpen(true); }} 
                                aria-label="Add a recipe"
                                className="size-16 bg-forest-green dark:bg-accent-herb text-white dark:text-black rounded-full shadow-xl hover:bg-forest-green/90 dark:hover:bg-herb-hover hover:scale-105 transition-all duration-300 group flex items-center justify-center"
                                data-tooltip="Add a recipe"
                                data-tooltip-position="left"
                            >
                                <Plus size={32} className="group-hover:rotate-90 transition-transform duration-300" />
                            </button>
                        </div>
                    </div>
                )}
            </>
        )}

        {/* Cook mode shows its own */}
        {!(isCookMode && activeRecipeId) && <TimerBar onOpen={openTimer} />}
      </main>

      {(isFormOpen || editingRecipe) && (
        <RecipeForm 
            initialData={editingRecipe} 
            mergedSiblings={editingRecipe?.mergedIds?.map(id => recipes.find(r => r.id === id)).filter(Boolean) as Recipe[] || []}
            onClose={() => { setIsFormOpen(false); setEditingRecipe(null); }} 
            onSave={handleSaveRecipe} 
            onDelete={handleDeleteRecipe}
            onOpenAISettings={openAISettings}
        />
      )}

      {isLoadingLink && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center bg-bg-white/80 dark:bg-bg-dark/80 backdrop-blur-sm">
              <div className="bg-white dark:bg-card-dark p-6 rounded-2xl shadow-xl border border-border-thin dark:border-border-dark flex flex-col items-center gap-4">
                  <Loader2 size={32} className="animate-spin text-forest-green dark:text-accent-herb" />
                  <p className="text-text-main dark:text-white font-medium">Validating link...</p>
              </div>
          </div>
      )}

      {publicFamilyView && !sharedRecipeId && (
        <div className="fixed inset-0 z-[150] bg-bg-white dark:bg-bg-dark overflow-y-auto">
            <div className="max-w-7xl mx-auto p-4 sm:p-8">
                <div className="flex justify-between items-center mb-8 bg-white dark:bg-card-dark p-6 rounded-2xl border border-border-thin dark:border-border-dark shadow-sm">
                    <div>
                        <h1 className="text-2xl font-black text-text-main dark:text-white flex items-center gap-3">
                           <Users className="text-forest-green dark:text-accent-herb" /> 
                           {publicFamilyView.familyName}
                        </h1>
                        <p className="text-sm border border-forest-green/30 dark:border-accent-herb/30 text-forest-green dark:text-accent-herb px-2 py-0.5 rounded-full inline-block mt-2 font-bold tracking-wider uppercase text-[10px]">Read-Only View</p>
                    </div>
                    <button onClick={() => { setPublicFamilyView(null); window.history.replaceState({}, '', window.location.pathname); }} className="px-4 py-2 bg-bg-subtle dark:bg-white/5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-xl text-text-main dark:text-white font-bold transition-colors">
                        Exit View
                    </button>
                </div>

                {(!publicFamilyView.recipes || publicFamilyView.recipes.length === 0) ? (
                    <div className="text-center py-20 text-text-secondary rounded-2xl bg-white/50 dark:bg-card-dark/30">
                        <UtensilsCrossed size={48} className="mx-auto mb-4 opacity-20" />
                        <p className="text-lg">No shared recipes found for this family.</p>
                    </div>
                ) : (
                    <div className={`grid ${settings?.compactMobileView ? 'grid-cols-2 gap-3 sm:gap-6' : 'grid-cols-1 gap-6'} sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 pb-20`}>
                        {publicFamilyView.recipes.filter(Boolean).map(recipe => (
                            <RecipeCard 
                                key={recipe.id} 
                                recipe={recipe} 
                                compact={settings?.compactMobileView}
                                onClick={(r) => { 
                                    setSharedRecipeId(r.id);
                                }} 
                                onToggleFavorite={() => {}} 
                            />
                        ))}
                    </div>
                )}
            </div>
        </div>
      )}

      {showAuthModal && <AuthModal showToast={showToast} showAlert={showAlert} showConfirm={showConfirm} initialFamilyName={authModalFamilyName} initialView={authModalView} onClose={closeAuthModal} onSuccess={handleAuthSuccess} onBackup={handleExport} />}
      {showSettingsModal && <SettingsModal openAI={showSettingsModal === 'ai'} onClose={() => setShowSettingsModal(false)} settings={settings} onUpdateSettings={handleUpdateSettings} onExport={handleExport} onImport={handleImportClick} recipes={recipes} />}
      {isRecipeSwipeMode && (
          <RecipeSwipeMode 
              recipes={filteredRecipes} 
              onBack={() => setIsRecipeSwipeMode(false)}
              onOpenRecipe={(id) => {
                  setActiveRecipeId(id);
                  setIsRecipeSwipeMode(false);
              }}
          />
      )}
      {showDeleteModal && recipeToDelete && (
          <DeleteConfirmationModal 
              isOpen={showDeleteModal} 
              itemName={recipeToDelete.name} 
              onClose={() => { setShowDeleteModal(false); setRecipeToDelete(null); }} 
              onConfirm={confirmDeleteRecipe} 
          />
      )}

      {/* Custom Modal for generalized alerts/confirms */}
      <CustomModal 
        isOpen={modalState.isOpen}
        title={modalState.title}
        message={modalState.message}
        type={modalState.type}
        onConfirm={modalState.onConfirm}
        onCancel={modalState.onCancel}
      />

      {/* Also with the AI features off: a link shared from another app opens it, and most recipe websites don't need them */}
      <AIVideoImportModal 
          isOpen={isAIVideoModalOpen}
          onClose={() => { setIsAIVideoModalOpen(false); setSharedVideoUrl(''); }}
          onSaveRecipe={handleAIVideoRecipeSave}
          onOpenAISettings={openAISettings}
          settings={settings}
          initialSharedUrl={sharedVideoUrl}
      />
      
      {isMobileMenuOpen && <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[90] md:hidden" onClick={() => setIsMobileMenuOpen(false)}></div>}

      {/* Toast Notification */}
      {toast.visible && (
          <div className={`fixed bottom-4 right-4 z-[200] px-4 py-3 rounded-lg shadow-xl text-white text-sm font-bold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-4 duration-300 ${toast.type === 'error' ? 'bg-red-600' : 'bg-forest-green dark:bg-white dark:text-black'}`}>
              {toast.type === 'error' ? <AlertCircle size={16} /> : <Check size={16} />}
              {toast.message}
          </div>
      )}

      {/* Global Custom Tooltip System */}
      <GlobalTooltip />
    </div>
  );
};

export default App;
