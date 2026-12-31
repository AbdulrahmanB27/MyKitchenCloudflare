import type { ImportResult } from '../server/social/types';
import { AppSettings, ShoppingItem } from '../types';
import { getApiBase } from './db';

// The AI features. The server asks the AI service, with the key the person saved in Settings.
// That key is stored on this device, goes along with each AI request, and is kept nowhere else.

export type { ImportResult };

// "npm run dev", which is also AI Studio's preview, answers these itself, so a change to the server shows there right away
const getAIBase = (): string => (import.meta as any).env?.DEV ? '/api' : getApiBase();

export interface MealSuggestion {
  title: string;
  description: string;
  estimatedMinutes: number;
  ingredientsUsed: string[];
  missingIngredients: string[];
  matchPercentage: number;
}

export interface AIStatus {
  canDownloadVideos?: boolean;
}

export class AIRequestError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

// These send the person to the key box in Settings
export const isKeyProblem = (e: unknown): boolean => e instanceof AIRequestError && ['no_key', 'bad_key'].includes(e.code || '');

export const hasAIKey = (settings?: AppSettings): boolean => Boolean(settings?.ai?.apiKey?.trim() || settings?.ai?.openaiApiKey?.trim() || settings?.ai?.claudeApiKey?.trim());

function getHeaders(settings?: AppSettings): Record<string, string> {
  const { provider, apiKey, openaiApiKey, claudeApiKey, instagramCookie } = settings?.ai ?? {};
  const headers = {
    'x-ai-provider': provider || 'gemini',
    'x-gemini-api-key': apiKey,
    'x-openai-api-key': openaiApiKey,
    'x-claude-api-key': claudeApiKey,
    'x-instagram-cookie': instagramCookie,
  };
  // A key copied with a line break or a special character in it can't be sent
  return Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => {
    const cleaned = value?.replace(/[^\x21-\x7e]/g, '');
    return cleaned ? [[name, cleaned]] : [];
  }));
}

async function ask<T>(path: string, body: object, settings?: AppSettings, signal?: AbortSignal): Promise<T> {
  let text: string;
  let isOk: boolean;
  try {
    const response = await fetch(getAIBase() + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...getHeaders(settings) }, body: JSON.stringify(body), signal });
    [isOk, text] = [response.ok, await response.text()];
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new AIRequestError(navigator.onLine === false ? "You're offline. Connect to the internet and try again." : "MyKitchen's server couldn't be reached. Check your connection and try again.", 'offline');
  }

  let answer: any;
  try {
    answer = JSON.parse(text);
  } catch {
    throw new AIRequestError("MyKitchen's server had a problem. Try again in a minute.", 'other');
  }
  // Long imports answer before they're done, so a problem can also come in a normal answer
  if (!isOk || answer?.error) throw new AIRequestError(answer?.error || "That didn't work. Try again in a minute.", answer?.code);
  return answer;
}

export async function getAIStatus(): Promise<AIStatus | null> {
  try {
    return await (await fetch(`${getAIBase()}/ai/status`)).json();
  } catch {
    return null;
  }
}

// A recipe from a link, a clip, a photo or pasted text. It holds only what the source says.
export type ImportSource = { url: string } | { mediaBase64: string; mimeType: string } | { textContent: string };
export const importRecipe = (source: ImportSource, settings?: AppSettings, signal?: AbortSignal): Promise<ImportResult> =>
  ask('url' in source ? '/import/social' : '/ai/video-recipe', source, settings, signal);

export const scanFridgePhoto = (photo: { imageBase64: string; mimeType: string }, settings?: AppSettings): Promise<{ detectedIngredients: string[] }> =>
  ask('/ai/scan-fridge', photo, settings);

export const normalizeShoppingItems = async (items: ShoppingItem[], settings?: AppSettings): Promise<ShoppingItem[]> =>
  (await ask<{ normalizedItems?: ShoppingItem[] }>('/ai/normalize-ingredients', { items }, settings)).normalizedItems ?? [];

export const suggestMealsFromPantry = async (availableIngredients: string[], existingRecipeNames: string[], settings?: AppSettings): Promise<MealSuggestion[]> =>
  (await ask<{ suggestions?: MealSuggestion[] }>('/ai/suggest-meals', { availableIngredients, existingRecipeNames }, settings)).suggestions ?? [];
