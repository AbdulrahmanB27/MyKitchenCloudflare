import { GoogleGenAI, Type } from "@google/genai";
import { YouTubeProvider } from "./providers/YouTubeProvider";

export interface GeminiYouTubeDebugResult {
  url: string;
  recognizedAsYouTube: boolean;
  normalizedVideoId: string | null;
  canonicalUrl: string | null;
  inputType: "fileUri";
  modelUsed: string;
  geminiStatus: "SUCCESS" | "ERROR";
  hasRecipe: boolean;
  confidence: string;
  recipeTitle?: string;
  ingredientsCount: number;
  stepsCount: number;
  sampleIngredients: string[];
  sampleSteps: string[];
  latencyMs: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export async function handleDebugGeminiYoutube(
  inputUrl: string,
  customApiKey?: string
): Promise<GeminiYouTubeDebugResult> {
  const startTime = Date.now();
  const ytProvider = new YouTubeProvider();

  // 1. Recognize & Normalize
  const recognized = ytProvider.canHandle(inputUrl);
  if (!recognized) {
    return {
      url: inputUrl,
      recognizedAsYouTube: false,
      normalizedVideoId: null,
      canonicalUrl: null,
      inputType: "fileUri",
      modelUsed: "none",
      geminiStatus: "ERROR",
      hasRecipe: false,
      confidence: "none",
      ingredientsCount: 0,
      stepsCount: 0,
      sampleIngredients: [],
      sampleSteps: [],
      latencyMs: Date.now() - startTime,
      errorCode: "INVALID_YOUTUBE_URL",
      errorMessage: "Provided URL was not recognized as a valid YouTube video/shorts domain.",
    };
  }

  let normalized: any;
  try {
    normalized = await ytProvider.normalize(inputUrl);
  } catch (err: any) {
    return {
      url: inputUrl,
      recognizedAsYouTube: true,
      normalizedVideoId: null,
      canonicalUrl: null,
      inputType: "fileUri",
      modelUsed: "none",
      geminiStatus: "ERROR",
      hasRecipe: false,
      confidence: "none",
      ingredientsCount: 0,
      stepsCount: 0,
      sampleIngredients: [],
      sampleSteps: [],
      latencyMs: Date.now() - startTime,
      errorCode: "NORMALIZATION_FAILED",
      errorMessage: err?.message || String(err),
    };
  }

  // 2. Perform ONLY direct Gemini video analysis (No scraping, No yt-dlp, No caption fetching)
  const apiKey = customApiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      url: inputUrl,
      recognizedAsYouTube: true,
      normalizedVideoId: normalized.sourceId,
      canonicalUrl: normalized.canonicalUrl,
      inputType: "fileUri",
      modelUsed: "none",
      geminiStatus: "ERROR",
      hasRecipe: false,
      confidence: "none",
      ingredientsCount: 0,
      stepsCount: 0,
      sampleIngredients: [],
      sampleSteps: [],
      latencyMs: Date.now() - startTime,
      errorCode: "MISSING_GEMINI_KEY",
      errorMessage: "Server GEMINI_API_KEY is not configured.",
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const debugSchema = {
    type: Type.OBJECT,
    properties: {
      hasRecipe: { type: Type.BOOLEAN },
      recipeTitle: { type: Type.STRING },
      confidence: { type: Type.STRING },
      ingredients: { type: Type.ARRAY, items: { type: Type.STRING } },
      steps: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ["hasRecipe", "confidence"],
  };

  const models = ["gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-3.8-flash"];
  let lastErr: any = null;

  for (const model of models) {
    try {
      const res = await ai.models.generateContent({
        model,
        contents: [
          {
            fileData: {
              fileUri: normalized.canonicalUrl,
              mimeType: "video/mp4",
            },
          },
          "Analyze this YouTube video directly. If a cooking or beverage recipe is present, extract the dish title, ingredients with measurements, and preparation steps. If non-food, set hasRecipe: false.",
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: debugSchema,
        },
      });

      const parsed = JSON.parse(res.text || "{}");
      return {
        url: inputUrl,
        recognizedAsYouTube: true,
        normalizedVideoId: normalized.sourceId,
        canonicalUrl: normalized.canonicalUrl,
        inputType: "fileUri",
        modelUsed: model,
        geminiStatus: "SUCCESS",
        hasRecipe: Boolean(parsed.hasRecipe),
        confidence: parsed.confidence || "high",
        recipeTitle: parsed.recipeTitle,
        ingredientsCount: Array.isArray(parsed.ingredients) ? parsed.ingredients.length : 0,
        stepsCount: Array.isArray(parsed.steps) ? parsed.steps.length : 0,
        sampleIngredients: Array.isArray(parsed.ingredients) ? parsed.ingredients.slice(0, 5) : [],
        sampleSteps: Array.isArray(parsed.steps) ? parsed.steps.slice(0, 3) : [],
        latencyMs: Date.now() - startTime,
      };
    } catch (err: any) {
      lastErr = err;
      const msg = (err?.message || String(err)).toLowerCase();
      const isTemporary = msg.includes("503") || msg.includes("unavailable") || msg.includes("429");
      if (isTemporary) {
        continue; // Try next model
      }
      break;
    }
  }

  return {
    url: inputUrl,
    recognizedAsYouTube: true,
    normalizedVideoId: normalized.sourceId,
    canonicalUrl: normalized.canonicalUrl,
    inputType: "fileUri",
    modelUsed: "failed",
    geminiStatus: "ERROR",
    hasRecipe: false,
    confidence: "none",
    ingredientsCount: 0,
    stepsCount: 0,
    sampleIngredients: [],
    sampleSteps: [],
    latencyMs: Date.now() - startTime,
    errorCode: lastErr?.status ? `HTTP_${lastErr.status}` : "GEMINI_API_ERROR",
    errorMessage: lastErr?.message || "Failed to analyze YouTube video directly with Gemini.",
  };
}
