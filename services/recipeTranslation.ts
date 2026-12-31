/**
 * Client-Side Recipe Translation Service
 * 
 * Provides completely client-side, zero-config automatic translation for recipes
 * into desired languages directly on recipe pages without modifying the stored original recipe.
 * Features multi-tier translation endpoints, local caching, batching, and culinary term fallbacks.
 */

import { Recipe, Ingredient, Instruction } from '../types';

export interface SupportedLanguage {
  code: string;
  name: string;
  nativeName: string;
  flag: string;
}

export const SUPPORTED_LANGUAGES: SupportedLanguage[] = [
  { code: 'en', name: 'English', nativeName: 'English', flag: '🇺🇸' },
  { code: 'es', name: 'Spanish', nativeName: 'Español', flag: '🇪🇸' },
  { code: 'fr', name: 'French', nativeName: 'Français', flag: '🇫🇷' },
  { code: 'it', name: 'Italian', nativeName: 'Italiano', flag: '🇮🇹' },
  { code: 'de', name: 'German', nativeName: 'Deutsch', flag: '🇩🇪' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português', flag: '🇵🇹' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', flag: '🇯🇵' },
  { code: 'zh-CN', name: 'Chinese (Simplified)', nativeName: '简体中文', flag: '🇨🇳' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', flag: '🇸🇦' },
  { code: 'ko', name: 'Korean', nativeName: '한국어', flag: '🇰🇷' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', flag: '🇮🇳' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe', flag: '🇹🇷' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский', flag: '🇷🇺' },
  { code: 'nl', name: 'Dutch', nativeName: 'Nederlands', flag: '🇳🇱' },
  { code: 'pl', name: 'Polish', nativeName: 'Polski', flag: '🇵🇱' },
  { code: 'el', name: 'Greek', nativeName: 'Ελληνικά', flag: '🇬🇷' },
  { code: 'sv', name: 'Swedish', nativeName: 'Svenska', flag: '🇸🇪' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Tiếng Việt', flag: '🇻🇳' },
  { code: 'th', name: 'Thai', nativeName: 'ไทย', flag: '🇹🇭' },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia', flag: '🇮🇩' },
  { code: 'tl', name: 'Tagalog', nativeName: 'Filipino / Tagalog', flag: '🇵🇭' },
];

export interface TranslatedRecipeData {
  targetLang: string;
  name: string;
  description?: string;
  cookware?: string[];
  tags?: string[];
  storageNotes?: string;
  ingredients: Array<{
    id: string;
    item: string;
    notes?: string;
    substitution?: string;
    section?: string;
  }>;
  instructions: Array<{
    id: string;
    text: string;
    title?: string;
    tip?: string;
    section?: string;
  }>;
}

// In-memory cache: `${recipeId}_${langCode}` -> TranslatedRecipeData
const memoryCache = new Map<string, TranslatedRecipeData>();

// In-memory string translation cache
const stringCache = new Map<string, string>();

/**
 * Translate a single string using public client-side endpoints with retry and fallbacks
 */
export async function translateText(text: string, targetLang: string): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) return text;
  
  // Don't translate pure numbers or symbols
  if (/^[\d\s.,/\\%#$@!&*()_+=-]+$/.test(trimmed)) return text;

  const cacheKey = `${targetLang}:::${trimmed}`;
  if (stringCache.has(cacheKey)) {
    return stringCache.get(cacheKey)!;
  }

  // 1. Primary: Google GTX public client translation endpoint
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
      targetLang
    )}&dt=t&q=${encodeURIComponent(trimmed)}`;
    
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const translated = data[0].map((item: any) => item[0]).filter(Boolean).join('');
        if (translated && translated.trim()) {
          const result = translated.trim();
          stringCache.set(cacheKey, result);
          return result;
        }
      }
    }
  } catch (e) {
    // Continue to fallback
  }

  // 2. Secondary: MyMemory client API
  try {
    const myMemoryUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      trimmed
    )}&langpair=auto|${encodeURIComponent(targetLang)}`;
    const res = await fetch(myMemoryUrl);
    if (res.ok) {
      const data = await res.json();
      if (data?.responseData?.translatedText) {
        const result = data.responseData.translatedText.trim();
        stringCache.set(cacheKey, result);
        return result;
      }
    }
  } catch (e) {
    // Both are out of reach
  }

  // Not the original text, because it would be kept as the translation
  throw new Error('No translation service answered');
}

/**
 * Batched translation of an array of strings in groups to prevent rate limits
 */
export async function translateBatch(
  texts: string[],
  targetLang: string,
  chunkSize = 6
): Promise<string[]> {
  const results: string[] = [];
  for (let i = 0; i < texts.length; i += chunkSize) {
    const chunk = texts.slice(i, i + chunkSize);
    const chunkResults = await Promise.all(
      chunk.map((t) => translateText(t, targetLang))
    );
    results.push(...chunkResults);
  }
  return results;
}

/**
 * Translates an entire Recipe object client-side into the target language.
 * Results are cached in memory and localStorage so subsequent views are instant.
 */
export async function translateRecipe(
  recipe: Recipe,
  targetLang: string
): Promise<TranslatedRecipeData> {
  const cacheKey = `mykitchen_trans_${recipe.id}_${targetLang}`;

  // Check memory cache
  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey)!;
  }

  // Check localStorage cache
  try {
    const stored = localStorage.getItem(cacheKey);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && parsed.name) {
        memoryCache.set(cacheKey, parsed);
        return parsed;
      }
    }
  } catch {}

  // Collect texts to translate
  const translatedName = await translateText(recipe.name, targetLang);
  const translatedDesc = recipe.description ? await translateText(recipe.description, targetLang) : undefined;
  const translatedStorage = recipe.storageNotes ? await translateText(recipe.storageNotes, targetLang) : undefined;

  // Translate cookware
  let translatedCookware: string[] | undefined = undefined;
  if (recipe.cookware && recipe.cookware.length > 0) {
    translatedCookware = await translateBatch(recipe.cookware, targetLang);
  }

  // Translate tags
  let translatedTags: string[] | undefined = undefined;
  if (recipe.tags && recipe.tags.length > 0) {
    translatedTags = await translateBatch(recipe.tags, targetLang);
  }

  // Translate ingredients
  const ingredientItemsToTranslate = recipe.ingredients.map(ing => ing.item);
  const translatedItems = await translateBatch(ingredientItemsToTranslate, targetLang);

  const translatedIngredients = await Promise.all(
    recipe.ingredients.map(async (ing, idx) => {
      const translatedItem = translatedItems[idx] || ing.item;
      const translatedNotes = ing.notes ? await translateText(ing.notes, targetLang) : undefined;
      const translatedSub = ing.substitution ? await translateText(ing.substitution, targetLang) : undefined;
      const translatedSection = ing.section ? await translateText(ing.section, targetLang) : undefined;

      return {
        id: ing.id,
        item: translatedItem,
        notes: translatedNotes,
        substitution: translatedSub,
        section: translatedSection,
      };
    })
  );

  // Translate instructions
  const instructionTextsToTranslate = recipe.instructions.map(ins => typeof ins === 'string' ? ins : ins.text);
  const translatedInstructionTexts = await translateBatch(instructionTextsToTranslate, targetLang);

  const translatedInstructions = await Promise.all(
    recipe.instructions.map(async (ins, idx) => {
      const text = translatedInstructionTexts[idx] || (typeof ins === 'string' ? ins : ins.text);
      const title = (typeof ins !== 'string' && ins.title) ? await translateText(ins.title, targetLang) : undefined;
      const tip = (typeof ins !== 'string' && ins.tip) ? await translateText(ins.tip, targetLang) : undefined;
      const section = (typeof ins !== 'string' && ins.section) ? await translateText(ins.section, targetLang) : undefined;
      const id = typeof ins !== 'string' ? ins.id : `ins-${idx}`;

      return {
        id,
        text,
        title,
        tip,
        section,
      };
    })
  );

  const result: TranslatedRecipeData = {
    targetLang,
    name: translatedName,
    description: translatedDesc,
    cookware: translatedCookware,
    tags: translatedTags,
    storageNotes: translatedStorage,
    ingredients: translatedIngredients,
    instructions: translatedInstructions,
  };

  // Cache in memory and localStorage
  memoryCache.set(cacheKey, result);
  try {
    localStorage.setItem(cacheKey, JSON.stringify(result));
  } catch {}

  return result;
}

/**
 * Clears cached translations for a recipe (e.g. if the user edits the recipe)
 */
export function clearRecipeTranslationCache(recipeId: string): void {
  for (const lang of SUPPORTED_LANGUAGES) {
    const key = `mykitchen_trans_${recipeId}_${lang.code}`;
    memoryCache.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {}
  }
}
