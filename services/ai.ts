import { Recipe, ShoppingItem, AppSettings } from '../types';
import { checkAIQuota, recordAIAction } from './aiQuota';
import { isCapacitorActive, getCustomServerUrl } from './db';
import { config } from '../config';
import { RECIPE_AGENT_RULES_TEXT } from './recipeAgentRules';
import { generateSmartRecipeTitle, isGenericRecipeTitle } from '../utils/recipeTitleGenerator';

export interface VideoExtractionResult {
  hasRecipe?: boolean;
  videoStreamBlocked?: boolean;
  rejectionReason?: string;
  recipe?: Partial<Recipe>;
  title?: string;
  creator?: string;
  detectedSource?: string;
  sourceUrl?: string;
  confidence?: 'high' | 'medium' | 'low' | 'none';
  evidenceSummary?: string;
  missingDetails?: string[];
  notes?: string;
  cached?: boolean;
  extractionMethod?: string;
  platform?: string;
  sourceKey?: string;
  thumbnailUrl?: string;
  image?: string;
}

export interface FridgeScanResult {
  detectedIngredients: string[];
  suggestions: string[];
}

export interface MealSuggestion {
  title: string;
  description: string;
  estimatedMinutes: number;
  ingredientsUsed: string[];
  missingIngredients: string[];
  matchPercentage: number;
}

const DEFAULT_GEMINI_KEY = "";

function getAIApiUrl(endpoint: string): string {
  if (typeof window !== 'undefined') {
    // 1. Standard web browser / PWA (mobile or desktop): always use relative URL to current host
    if (!isCapacitorActive() && window.location?.origin) {
      return endpoint;
    }

    // 2. Native Capacitor with custom server configured
    const customUrl = getCustomServerUrl();
    if (customUrl && customUrl.trim()) {
      return `${customUrl.trim().replace(/\/+$/, '')}${endpoint}`;
    }

    // 3. Build-time environment variable
    const envUrl = (import.meta as any).env?.VITE_API_BASE_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return `${envUrl.trim().replace(/\/+$/, '')}${endpoint}`;
    }

    // 4. Remote host in Capacitor webview if not localhost/capacitor protocol
    if (window.location?.origin && !window.location.origin.includes('localhost') && !window.location.protocol.startsWith('capacitor') && !window.location.protocol.startsWith('app') && !window.location.protocol.startsWith('file')) {
      return `${window.location.origin}${endpoint}`;
    }
  }
  return endpoint;
}

function getAIHeaders(settings?: AppSettings): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const provider = settings?.ai?.provider || 'gemini';
  headers['x-ai-provider'] = provider;

  if (settings?.ai?.apiKey && settings.ai.apiKey.trim()) {
    headers['x-gemini-api-key'] = settings.ai.apiKey.trim();
  }
  if (settings?.ai?.openaiApiKey && settings.ai.openaiApiKey.trim()) {
    headers['x-openai-api-key'] = settings.ai.openaiApiKey.trim();
  }
  if (settings?.ai?.claudeApiKey && settings.ai.claudeApiKey.trim()) {
    headers['x-claude-api-key'] = settings.ai.claudeApiKey.trim();
  }
  if (settings?.ai?.instagramCookie && settings.ai.instagramCookie.trim()) {
    headers['x-instagram-cookie'] = settings.ai.instagramCookie.trim();
  }
  return headers;
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const trimmed = (text || '').trim();

  // Guard against HTML error pages (e.g. <!DOCTYPE html> from 502/504 or local SPA fallback)
  if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype')) {
    if (!response.ok) {
      throw new Error(`Server returned status ${response.status} (${response.statusText}).`);
    }
    throw new Error('Received HTML document instead of JSON from the backend server.');
  }

  try {
    const data = JSON.parse(trimmed);
    if (!response.ok) {
      throw new Error(data.error || `Server responded with status ${response.status}`);
    }
    return data as T;
  } catch (e: any) {
    if (e.message && !e.message.includes('JSON')) throw e;
    throw new Error(`Invalid response format from AI server: ${trimmed.slice(0, 80)}`);
  }
}

// ============================================================================
// Direct Client-Side Fallback via Google Gemini REST API
// Ensures mobile/offline/CORS-restricted clients NEVER fail with "Failed to fetch"
// ============================================================================

async function callDirectGemini(
  promptText: string,
  apiKey: string,
  inlineData?: { mimeType: string; data: string },
  systemInstruction?: string,
  youtubeFileUri?: string
): Promise<any> {
  const models = ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];

  let lastError: any = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const parts: any[] = [];
        if (inlineData) {
          parts.push({ inlineData });
        } else if (youtubeFileUri && model !== 'gemini-3-flash-preview') {
          parts.push({
            fileData: {
              fileUri: youtubeFileUri,
              mimeType: 'video/*',
            },
          });
        }
        parts.push({ text: promptText });

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const bodyObj: any = {
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        };
        if (systemInstruction) {
          bodyObj.systemInstruction = {
            parts: [{ text: systemInstruction }],
          };
        }

        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyObj),
        });

        if (!res.ok) {
          const errorText = await res.text();
          const isTemporary = res.status === 503 || res.status === 429 || errorText.includes('high demand') || errorText.includes('UNAVAILABLE');
          if (isTemporary && attempt < 1) {
            await new Promise(r => setTimeout(r, 800));
            continue;
          }
          throw new Error(`Gemini status ${res.status}: ${errorText}`);
        }

        const data: any = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) throw new Error('Empty response from Gemini');
        
        const cleanJson = text.replace(/```json/gi, '').replace(/```/g, '').trim();
        return JSON.parse(cleanJson);
      } catch (e: any) {
        lastError = e;
        break; // try next model immediately
      }
    }
  }
  throw lastError || new Error('Failed to generate content with Gemini');
}

async function extractRecipeDirectWithGemini(
  params: {
    url?: string;
    mediaBase64?: string;
    mimeType?: string;
    textContent?: string;
  },
  apiKey: string
): Promise<VideoExtractionResult> {
  const { url, mediaBase64, mimeType, textContent } = params;

  let detectedSource = 'Social Media';
  let externalContext = '';
  let youtubeFileUri: string | undefined = undefined;

  let cleanUrl = (url && typeof url === 'string') ? url.trim() : '';
  if (cleanUrl) {
    cleanUrl = cleanUrl.replace(/instagram\.com\/reels\//i, 'instagram.com/reel/');
    cleanUrl = cleanUrl.replace(/instagram\.com\/p\//i, 'instagram.com/reel/');
    cleanUrl = cleanUrl.replace(/(\?|&)igsh=[^&]*/gi, '');
    cleanUrl = cleanUrl.replace(/(\?|&)utm_[^&]*/gi, '');
    if (cleanUrl.endsWith('?')) cleanUrl = cleanUrl.slice(0, -1);
  }

  if (cleanUrl) {
    const lower = cleanUrl.toLowerCase();
    if (lower.includes('instagram.com')) {
      detectedSource = 'Instagram';
    } else if (lower.includes('tiktok.com')) {
      detectedSource = 'TikTok';
      try {
        const oembed = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(cleanUrl)}`);
        if (oembed.ok) {
          const data: any = await oembed.json();
          externalContext += `\nTikTok Caption: ${data.title || ''}\nCreator: ${data.author_name || ''}`;
        }
      } catch {}
    } else if (lower.includes('youtube.com') || lower.includes('youtu.be')) {
      detectedSource = 'YouTube';
      const ytMatch = cleanUrl.match(/(?:shorts\/|v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
      const ytId = ytMatch ? ytMatch[1] : null;
      const canonicalYt = ytId ? `https://www.youtube.com/watch?v=${ytId}` : cleanUrl;
      youtubeFileUri = canonicalYt;
      try {
        const oembed = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalYt)}&format=json`);
        if (oembed.ok) {
          const data: any = await oembed.json();
          externalContext += `\nVideo Title: ${data.title || ''}\nChannel: ${data.author_name || ''}`;
        }
      } catch {}
    } else {
      detectedSource = 'Web Recipe';
    }
  }

  const hasMedia = Boolean(mediaBase64) || Boolean(youtubeFileUri);
  const hasAnyContent = Boolean(
    (textContent && textContent.trim().length > 5) ||
    (externalContext && externalContext.trim().length > 5) ||
    (cleanUrl && cleanUrl.length > 5)
  );

  if (!hasMedia && !hasAnyContent) {
    return {
      hasRecipe: false,
      videoStreamBlocked: false,
      rejectionReason: 'No video URL, media file, or recipe text was provided.',
      confidence: 'none',
      evidenceSummary: 'Empty input.',
      missingDetails: [],
      recipe: undefined,
      detectedSource,
      sourceUrl: cleanUrl || url,
    };
  }

  const promptText = `
Input Source Info:
Source Type: ${detectedSource}
Original URL: ${cleanUrl || url || 'None'}
${externalContext ? `Video Context & Metadata:\n${externalContext}` : ''}
${textContent ? `User Provided Caption / Transcript:\n${textContent}` : ''}
${hasMedia ? 'Video Media: Direct video stream attached. Watch all video frames, read on-screen text overlays, and transcribe spoken audio.' : 'Direct Video Stream: Platform enforced cloud-download restrictions (no raw video frames available). Use the verified video title, creator name, dish identity, cuisine style, and culinary intelligence.'}

CRITICAL MULTIMODAL & CULINARY EXTRACTION INSTRUCTIONS:
1. Mode A: Direct Multimodal Video (When video stream or YouTube URL is attached):
   - Watch the video frames attentively for on-screen text overlays, ingredient titles, measurements, and cooking steps.
   - Transcribe spoken voiceovers and correlate visual ingredients with spoken directions.
   - STRICT ACCURACY: Ground 100% in what was actually shown or spoken. NEVER invent ingredients or steps. Do not guess measurements when unstated; use 0 or 'to taste' and list in missingDetails.

2. Mode B: Culinary Extraction From Metadata / Context:
   - Extract only verified ingredients and preparation techniques. Do not fabricate measurements or invent steps.
   - Note any unstated measurements or details in missingDetails.

3. Strict Anti-Hallucination & Anti-Default Mandate:
   - NEVER default to generic "Garlic Butter Steak", "Steak", "Garlic Steak", or unrelated sample recipes.
   - The recipe MUST be 100% grounded in the specific dish named by the creator in the title or context.

4. MULTILINGUAL PRESERVATION MANDATE (MANDATORY):
   - If the video narration, caption, transcript, or title is in another language (e.g. Spanish, French, Italian, Japanese, Arabic, German, Portuguese, Hindi, etc.), OUTPUT THE ENTIRE RECIPE IN THAT ORIGINAL SOURCE LANGUAGE AS IS!
   - DO NOT translate into English on import! All recipe fields (title, ingredients, instructions, tips) must remain in the original source language.

5. Non-Food Exclusion Filter:
   - ONLY set hasRecipe: false if the link is unambiguously NON-FOOD (music video like 'Rick Astley', comedy sketch, gaming video, workout vlog with zero recipe content).
   - If non-food, set hasRecipe: false, confidence: "none", and provide a polite rejectionReason explaining that the link is not a cooking or recipe video.
`;

  const inlineData = (mediaBase64 && mimeType) ? { mimeType, data: mediaBase64 } : undefined;
  const parsed = await callDirectGemini(promptText, apiKey, inlineData, RECIPE_AGENT_RULES_TEXT, youtubeFileUri);

  // Rejection handling
  if (!parsed.hasRecipe || !parsed.recipe) {
    const isRestrictedSocialUrl = Boolean(cleanUrl && (cleanUrl.includes('instagram.com') || cleanUrl.includes('tiktok.com')));
    const videoStreamWasMissing = !mediaBase64 && !youtubeFileUri && isRestrictedSocialUrl;

    return {
      hasRecipe: false,
      videoStreamBlocked: videoStreamWasMissing,
      rejectionReason: videoStreamWasMissing
        ? (cleanUrl.includes('instagram.com')
            ? "Instagram requires account authentication to access this video stream. Please save the clip and upload it in the 'Upload Clip' tab."
            : (parsed.rejectionReason || "No recipe text was found in the video metadata. To let the AI watch the video frames and transcribe the audio, please upload the video or screen recording in the 'Upload Clip' tab!"))
        : (parsed.rejectionReason || 'No culinary recipe was detected in this source.'),
      confidence: 'none',
      evidenceSummary: parsed.evidenceSummary || 'Media contains no recipe ingredients or preparation instructions.',
      missingDetails: Array.isArray(parsed.missingDetails)
        ? parsed.missingDetails.map(String).filter((s: string) => Boolean(s && s.trim()))
        : typeof parsed.missingDetails === 'string' && parsed.missingDetails.trim() && parsed.missingDetails.trim().toLowerCase() !== 'none'
        ? [parsed.missingDetails.trim()]
        : [],
      recipe: undefined,
      detectedSource,
      sourceUrl: url,
    };
  }

  const rawRecipe = parsed.recipe;

  // Derive thumbnail for YouTube if applicable
  let directThumbnail: string | undefined = undefined;
  const effectiveUrl = cleanUrl || url || '';
  const ytMatch = effectiveUrl.match(/(?:shorts\/|v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    directThumbnail = `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
  }

  const ingredientsList = (rawRecipe.ingredients || []).map((ing: any, idx: number) => {
    const itemText = String(ing.item || ing.name || (typeof ing === 'string' ? ing : 'Ingredient')).trim();
    const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
    const numQty = typeof rawQty === 'number' && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
    const rawUnit = String(ing.unit || '').trim();
    const cleanUnit = rawUnit.toLowerCase() === 'unit' || rawUnit.toLowerCase() === 'none' ? '' : rawUnit;
    return {
      id: `ing-${Date.now()}-${idx}`,
      item: itemText,
      name: itemText,
      amount: numQty,
      quantity: numQty,
      unit: cleanUnit,
      original: ing.original || `${numQty > 0 ? numQty : ''} ${cleanUnit} ${itemText}`.replace(/\s+/g, ' ').trim(),
    };
  });

  const smartTitle = generateSmartRecipeTitle({
    title: rawRecipe.name || rawRecipe.title,
    externalTitle: externalContext ? externalContext.split('\n')[1]?.replace(/^(Video Title|TikTok Caption):\s*/i, '') : undefined,
    ingredients: ingredientsList,
    cookware: rawRecipe.cookware,
    tags: rawRecipe.tags,
    category: rawRecipe.categories?.[0] || rawRecipe.category,
  });

  const recipe: Partial<Recipe> = {
    name: smartTitle,
    description: rawRecipe.description || '',
    image: directThumbnail || rawRecipe.image || undefined,
    prepTime: Number(rawRecipe.prepTime) || 0,
    cookTime: Number(rawRecipe.cookTime) || 0,
    servings: Number(rawRecipe.servings) || 4,
    yieldUnit: rawRecipe.yieldUnit || 'servings',
    category: (rawRecipe.categories?.[0] as any) || (rawRecipe.category as any) || 'Entrees',
    tags: rawRecipe.tags || ['AI-Imported'],
    ingredients: ingredientsList,
    instructions: (rawRecipe.instructions || []).map((ins: any, idx: number) => ({
      id: `ins-${Date.now()}-${idx}`,
      step: ins.step || idx + 1,
      text: ins.text || (typeof ins === 'string' ? ins : ''),
    })),
    cookware: rawRecipe.cookware || [],
    storageNotes: rawRecipe.storageNotes || '',
    source: url ? { name: detectedSource, url } : undefined,
  };

  return {
    hasRecipe: true,
    confidence: parsed.confidence || 'high',
    evidenceSummary: parsed.evidenceSummary || '',
    missingDetails: Array.isArray(parsed.missingDetails)
      ? parsed.missingDetails.map(String).filter((s: string) => Boolean(s && s.trim()))
      : typeof parsed.missingDetails === 'string' && parsed.missingDetails.trim() && parsed.missingDetails.trim().toLowerCase() !== 'none'
      ? [parsed.missingDetails.trim()]
      : [],
    recipe,
    title: recipe.name || smartTitle,
    detectedSource,
    sourceUrl: url,
    thumbnailUrl: directThumbnail,
    image: directThumbnail,
  };
}

// ============================================================================
// Public API Methods with Resilient Fallback
// ============================================================================

function normalizeExtractionResult(res: VideoExtractionResult): VideoExtractionResult {
  const missingDetails = Array.isArray(res.missingDetails)
    ? res.missingDetails.map(String).filter((s) => Boolean(s && s.trim()))
    : typeof res.missingDetails === 'string' && (res.missingDetails as string).trim() && (res.missingDetails as string).trim().toLowerCase() !== 'none'
    ? [(res.missingDetails as string).trim()]
    : [];

  let normalizedRecipe = res.recipe;
  let finalTitle = res.title || res.recipe?.name || '';

  // Auto-detect YouTube thumbnail if image is missing
  let fallbackThumbnail: string | undefined = undefined;
  const targetUrl = res.sourceUrl || res.recipe?.source?.url || '';
  const ytMatch = targetUrl.match(/(?:shorts\/|v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    fallbackThumbnail = `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
  }

  if (normalizedRecipe) {
    const normalizedIngredients = Array.isArray(normalizedRecipe.ingredients)
      ? normalizedRecipe.ingredients.map((ing: any, idx: number) => {
          if (typeof ing === 'string') {
            return {
              id: `ing-${Date.now()}-${idx}`,
              item: ing,
              name: ing,
              amount: 0,
              quantity: 0,
              unit: '',
              original: ing,
            };
          }
          const itemText = String(ing.item || ing.name || '').trim();
          const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
          const numQty = typeof rawQty === 'number' && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
          const rawUnit = String(ing.unit || '').trim();
          const cleanUnit =
            rawUnit.toLowerCase() === 'unit' || rawUnit.toLowerCase() === 'none' || rawUnit.toLowerCase() === 'n/a'
              ? ''
              : rawUnit;
          return {
            ...ing,
            id: ing.id || `ing-${Date.now()}-${idx}`,
            item: itemText,
            name: itemText,
            amount: numQty,
            quantity: numQty,
            unit: cleanUnit,
            original: ing.original || `${numQty > 0 ? numQty : ''} ${cleanUnit} ${itemText}`.replace(/\s+/g, ' ').trim(),
          };
        })
      : [];

    const normalizedInstructions = Array.isArray(normalizedRecipe.instructions)
      ? normalizedRecipe.instructions.map((ins: any, idx: number) => {
          if (typeof ins === 'string') {
            return { id: `ins-${Date.now()}-${idx}`, step: idx + 1, text: ins };
          }
          return {
            ...ins,
            id: ins.id || `ins-${Date.now()}-${idx}`,
            step: Number(ins.step) || idx + 1,
            text: String(ins.text || '').trim(),
          };
        })
      : [];

    if (!finalTitle || isGenericRecipeTitle(finalTitle)) {
      finalTitle = generateSmartRecipeTitle({
        title: normalizedRecipe.name || res.title,
        externalTitle: res.title,
        ingredients: normalizedIngredients,
        cookware: normalizedRecipe.cookware,
        tags: normalizedRecipe.tags,
        category: normalizedRecipe.category,
        instructions: normalizedInstructions,
      });
    }
    const effectiveImage = normalizedRecipe.image || res.thumbnailUrl || res.image || fallbackThumbnail || undefined;
    const rawCat = String(normalizedRecipe.category || (normalizedRecipe as any).categories?.[0] || '').toLowerCase();
    const cleanCategory: 'Entrees' | 'Sides' | 'Desserts' =
      rawCat.includes('dessert') || rawCat.includes('sweet') || rawCat.includes('bake')
        ? 'Desserts'
        : rawCat.includes('side') || rawCat.includes('appetizer') || rawCat.includes('snack') || rawCat.includes('salad') || rawCat.includes('drink')
        ? 'Sides'
        : 'Entrees';

    normalizedRecipe = {
      ...normalizedRecipe,
      name: finalTitle,
      image: effectiveImage,
      category: cleanCategory,
      ingredients: normalizedIngredients as any,
      instructions: normalizedInstructions as any,
    };
  }

  const effectiveImage = normalizedRecipe?.image || res.thumbnailUrl || res.image || fallbackThumbnail || undefined;
  const detectedSource =
    res.detectedSource ||
    (res.platform === 'web'
      ? 'Web Recipe'
      : res.platform === 'instagram'
      ? 'Instagram'
      : res.platform === 'tiktok'
      ? 'TikTok'
      : res.platform === 'youtube'
      ? 'YouTube'
      : undefined);

  return {
    ...res,
    detectedSource,
    title: finalTitle || res.title,
    thumbnailUrl: res.thumbnailUrl || effectiveImage,
    image: res.image || effectiveImage,
    recipe: normalizedRecipe,
    missingDetails,
  };
}

export async function extractRecipeFromSocialVideo(
  params: {
    url?: string;
    mediaBase64?: string;
    mimeType?: string;
    textContent?: string;
  },
  settings?: AppSettings
): Promise<VideoExtractionResult> {
  const quota = checkAIQuota('video', settings);
  if (!quota.allowed) {
    throw new Error(quota.reason || 'Daily video extraction limit reached.');
  }

  const apiKey = settings?.ai?.apiKey?.trim() || DEFAULT_GEMINI_KEY;
  const isCapacitorWithoutBackend = isCapacitorActive() && !getCustomServerUrl() && !(import.meta as any).env?.VITE_API_BASE_URL;

  // 1. Attempt backend server if web or native with configured backend URL
  if (!isCapacitorWithoutBackend) {
    try {
      const targetEndpoint = params.url ? '/api/import/social' : '/api/ai/video-recipe';
      const response = await fetch(getAIApiUrl(targetEndpoint), {
        method: 'POST',
        headers: getAIHeaders(settings),
        body: JSON.stringify(params),
      });

      const result = await parseJsonResponse<VideoExtractionResult>(response);
      recordAIAction('video');
      return normalizeExtractionResult(result);
    } catch (err: any) {
      console.warn('Backend video extraction request failed, attempting direct Gemini fallback:', err?.message || err);
    }
  }

  // 2. Direct client-side Gemini fallback
  try {
    const result = await extractRecipeDirectWithGemini(params, apiKey);
    recordAIAction('video');
    return normalizeExtractionResult(result);
  } catch (fallbackErr: any) {
    console.error('Direct fallback also failed:', fallbackErr);
    const msg = fallbackErr?.message || '';
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed')) {
      throw new Error('Connection error: Unable to reach the recipe extraction service. Please check your internet connection or use the "Upload Clip" tab.');
    }
    throw new Error(msg || 'Unable to extract recipe. Please check your network connection.');
  }
}

export async function scanFridgePhoto(
  params: {
    imageBase64: string;
    mimeType: string;
  },
  settings?: AppSettings
): Promise<FridgeScanResult> {
  const quota = checkAIQuota('fridge', settings);
  if (!quota.allowed) {
    throw new Error(quota.reason || 'Daily fridge scan limit reached.');
  }

  const apiKey = settings?.ai?.apiKey?.trim() || DEFAULT_GEMINI_KEY;

  // 1. Attempt backend server
  try {
    const response = await fetch(getAIApiUrl('/api/ai/scan-fridge'), {
      method: 'POST',
      headers: getAIHeaders(settings),
      body: JSON.stringify(params),
    });

    const result = await parseJsonResponse<FridgeScanResult>(response);
    recordAIAction('fridge');
    return result;
  } catch (err: any) {
    console.warn('Backend fridge scan failed, using direct Gemini fallback:', err?.message || err);
  }

  // 2. Direct client-side Gemini fallback
  try {
    const prompt = `Identify visible edible ingredients, produce, and condiments. Return JSON with { "detectedIngredients": string[], "suggestions": string[] }`;
    const parsed = await callDirectGemini(prompt, apiKey, {
      mimeType: params.mimeType,
      data: params.imageBase64,
    });
    recordAIAction('fridge');
    return parsed;
  } catch (fallbackErr: any) {
    throw new Error(fallbackErr?.message || 'Failed to scan fridge image.');
  }
}

export async function normalizeShoppingItems(
  items: ShoppingItem[],
  settings?: AppSettings
): Promise<{ normalizedItems: ShoppingItem[]; mergedCount: number }> {
  const apiKey = settings?.ai?.apiKey?.trim() || DEFAULT_GEMINI_KEY;

  // 1. Attempt backend server
  try {
    const response = await fetch(getAIApiUrl('/api/ai/normalize-ingredients'), {
      method: 'POST',
      headers: getAIHeaders(settings),
      body: JSON.stringify({ items }),
    });

    return await parseJsonResponse<{ normalizedItems: ShoppingItem[]; mergedCount: number }>(response);
  } catch (err: any) {
    console.warn('Backend normalize failed, using direct fallback:', err?.message || err);
  }

  // 2. Direct fallback
  try {
    const prompt = `Standardize this grocery list. Merge duplicates. Return JSON: { "items": [{ "text": string, "isChecked": boolean, "category": string }], "mergedCount": number }.\nItems: ${JSON.stringify(items || [])}`;
    const parsed = await callDirectGemini(prompt, apiKey);
    return {
      normalizedItems: parsed.items || items || [],
      mergedCount: parsed.mergedCount || 0,
    };
  } catch {
    return { normalizedItems: items, mergedCount: 0 };
  }
}

export async function generatePantryMealIdeas(
  availableIngredients: string[],
  existingRecipeNames: string[],
  settings?: AppSettings
): Promise<MealSuggestion[]> {
  const apiKey = settings?.ai?.apiKey?.trim() || DEFAULT_GEMINI_KEY;

  // 1. Attempt backend server
  try {
    const response = await fetch(getAIApiUrl('/api/ai/suggest-meals'), {
      method: 'POST',
      headers: getAIHeaders(settings),
      body: JSON.stringify({ availableIngredients, existingRecipeNames }),
    });

    const data = await parseJsonResponse<{ suggestions: MealSuggestion[] }>(response);
    return data.suggestions || [];
  } catch (err: any) {
    console.warn('Backend suggest meals failed, using direct fallback:', err?.message || err);
  }

  // 2. Direct fallback
  try {
    const prompt = `Generate 3-4 dinner suggestions prioritizing: ${(availableIngredients || []).join(', ')}. Return JSON: { "suggestions": [{ "title": string, "description": string, "estimatedMinutes": number, "ingredientsUsed": string[], "missingIngredients": string[], "matchPercentage": number }] }`;
    const parsed = await callDirectGemini(prompt, apiKey);
    return parsed.suggestions || [];
  } catch {
    return [];
  }
}

export const suggestMealsFromPantry = generatePantryMealIdeas;

export async function askChefAssistant(
  prompt: string,
  context?: {
    recipeName?: string;
    currentStep?: number;
    stepText?: string;
    ingredients?: string[];
  },
  settings?: AppSettings
): Promise<string> {
  const apiKey = settings?.ai?.apiKey?.trim() || DEFAULT_GEMINI_KEY;

  // 1. Attempt backend server
  try {
    const response = await fetch(getAIApiUrl('/api/ai/chef-chat'), {
      method: 'POST',
      headers: getAIHeaders(settings),
      body: JSON.stringify({ prompt, context }),
    });

    const data = await parseJsonResponse<{ reply: string }>(response);
    return data.reply;
  } catch (err: any) {
    console.warn('Backend chef chat failed, using direct fallback:', err?.message || err);
  }

  // 2. Direct fallback
  try {
    const fullPrompt = `You are a culinary assistant. Recipe Context: ${JSON.stringify(context || {})}. User Question: ${prompt}. Reply in 2-3 concise sentences.`;
    const res = await callDirectGemini(fullPrompt, apiKey);
    return typeof res === 'string' ? res : (res.reply || res.text || JSON.stringify(res));
  } catch (fallbackErr: any) {
    throw new Error(fallbackErr?.message || 'Chat assistant temporarily unavailable.');
  }
}

/**
 * Clean entrypoint for importing recipes from YouTube, Instagram, or TikTok URLs.
 * Compatible with web, PWA, and Capacitor native share intents.
 */
export async function importSocialUrl(url: string, settings?: AppSettings): Promise<VideoExtractionResult> {
  return extractRecipeFromSocialVideo({ url }, settings);
}

