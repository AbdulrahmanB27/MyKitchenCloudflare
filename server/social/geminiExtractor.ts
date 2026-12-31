import { GoogleGenAI, Type } from "@google/genai";
import type { Recipe } from "../../types";

export const GEMINI_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-flash-latest",
];

export const SOCIAL_RECIPE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    hasRecipe: {
      type: Type.BOOLEAN,
      description:
        "True if the source contains a food or drink recipe (spoken, visual, caption, or dish demonstration). False ONLY if the content is completely unrelated to food/cooking or entirely inaccessible.",
    },
    rejectionReason: {
      type: Type.STRING,
      description: "If hasRecipe is false, a clear explanation of why no recipe could be extracted.",
    },
    confidence: {
      type: Type.STRING,
      description: "Extraction confidence level: 'high', 'medium', 'low', or 'none'.",
    },
    evidenceSummary: {
      type: Type.STRING,
      description:
        "1-2 sentence explanation of how the recipe was extracted (e.g., 'Extracted from spoken narration and on-screen ingredient text', 'Extracted from full recipe in post caption', 'Extracted from Schema.org structured recipe metadata').",
    },
    missingDetails: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        "List of any details omitted by the creator (e.g., 'Exact salt measurement not specified', 'Baking temperature not stated in video'). Do NOT fabricate missing measurements.",
    },
    name: {
      type: Type.STRING,
      description:
        "Specific culinary name of the dish in its source language or English. Never use generic titles like 'YouTube Video' or 'TikTok Recipe'.",
    },
    description: {
      type: Type.STRING,
      description: "Appetizing 1-2 sentence culinary summary of the dish.",
    },
    prepTime: { type: Type.INTEGER, description: "Preparation time in minutes." },
    cookTime: { type: Type.INTEGER, description: "Cooking time in minutes." },
    servings: { type: Type.INTEGER, description: "Estimated number of servings." },
    calories: { type: Type.INTEGER, description: "Estimated calories per serving." },
    protein: { type: Type.NUMBER, description: "Grams of protein per serving." },
    carbs: { type: Type.NUMBER, description: "Grams of carbohydrates per serving." },
    fat: { type: Type.NUMBER, description: "Grams of fat per serving." },
    fiber: { type: Type.NUMBER, description: "Grams of dietary fiber per serving." },
    sugar: { type: Type.NUMBER, description: "Grams of sugar per serving." },
    sodium: { type: Type.INTEGER, description: "Milligrams of sodium per serving." },
    category: {
      type: Type.STRING,
      description: "Category: Breakfast, Lunch, Dinner, Dessert, Snack, Side Dish, Appetizer, or Drink.",
    },
    tags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Dietary, cuisine, and technique tags (e.g., Italian, High-Protein, One-Pan, Vegan).",
    },
    cookware: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Cookware and kitchen tools used or required (e.g., Large Skillet, Mixing Bowl, Whisk).",
    },
    ingredients: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: "Ingredient name with preparation note if applicable (e.g., 'Garlic cloves, minced').",
          },
          quantity: {
            type: Type.NUMBER,
            description:
              "Numeric quantity (convert fractions like 1/2 to 0.5). Use 0 if the source does not specify a quantity—never invent fake measurements.",
          },
          unit: {
            type: Type.STRING,
            description:
              "Unit of measurement (e.g., 'g', 'ml', 'tbsp', 'tsp', 'cup', 'oz', 'lb', 'cloves', 'piece', 'to taste'). Preserve metric or imperial units from the source.",
          },
          category: {
            type: Type.STRING,
            description: "Aisle category: Produce, Meat, Dairy, Pantry, Spices, Bakery, Frozen, or Other.",
          },
          section: {
            type: Type.STRING,
            description: "Optional sub-section (e.g., 'Sauce', 'Marinade', 'Main', 'Garnish').",
          },
        },
        required: ["name", "quantity", "unit", "category"],
      },
    },
    instructions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          step: { type: Type.INTEGER },
          text: {
            type: Type.STRING,
            description: "Clear, chronological cooking step including temperatures and times when stated.",
          },
          durationSeconds: {
            type: Type.INTEGER,
            description: "Timer duration in seconds if this step involves timed cooking/baking/resting, else 0.",
          },
          temperature: {
            type: Type.STRING,
            description: "Cooking/oven temperature if stated in this step (e.g., '400°F / 200°C').",
          },
          tip: {
            type: Type.STRING,
            description: "Optional chef tip or visual cue mentioned in the source.",
          },
          section: {
            type: Type.STRING,
            description: "Optional phase name (e.g., 'Prep', 'Cooking', 'Assembly').",
          },
          ingredientsUsed: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ["step", "text"],
      },
    },
  },
  required: [
    "hasRecipe",
    "confidence",
    "evidenceSummary",
    "missingDetails",
    "name",
    "description",
    "prepTime",
    "cookTime",
    "servings",
    "category",
    "tags",
    "cookware",
    "ingredients",
    "instructions",
  ],
};

const GLOBAL_EXTRACTION_RULES = `
GLOBAL CULINARY & ANTI-HALLUCINATION RULES:
1. MULTILINGUAL & GLOBAL COMPATIBILITY:
   - Support recipes in ANY language and script (English, Spanish, French, German, Italian, Portuguese, Arabic, Hindi, Japanese, Korean, Chinese, Russian, Turkish, etc.).
   - Preserve the language of the source text/audio for ingredient names and instructions unless the source is primarily English, while keeping JSON property keys in English.
   - Preserve original metric (g, kg, ml, l, °C) or imperial (oz, lb, cup, tbsp, tsp, °F) measurements without lossy rounding.
2. EVIDENCE-FIRST & HONEST PARTIAL EXTRACTION:
   - Extract EVERY ingredient and cooking step evidenced in the caption, spoken audio, on-screen text, or visual demonstration.
   - DO NOT FABRICATE QUANTITIES: If an ingredient is clearly used or listed without a specific measurement, set "quantity": 0 and "unit": "to taste" (or "as needed"), and list the missing measurement in "missingDetails".
   - If oven temperature or cooking duration is not explicitly stated, do not guess—record the omission in "missingDetails".
3. SPECIFIC CULINARY TITLES:
   - Always provide the exact dish name (e.g., "Spicy Salmon Rice Bowl", "Creamy Lemonade Smoothie", "Baked Feta Pasta"). Never output "TikTok Video" or "Instagram Reel".
`;

export class GeminiRecipeExtractor {
  private static getApiKey(overrideKey?: string): string {
    const key =
      overrideKey ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.API_KEY;
    if (!key) {
      throw new Error("Missing GEMINI_API_KEY in server environment.");
    }
    return key;
  }

  private static async callWithFallback(
    apiKey: string,
    buildRequest: (model: string) => any,
    modelsList: string[] = GEMINI_MODELS
  ): Promise<{ parsed: any; modelUsed: string }> {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    let lastError: any = null;

    for (const model of modelsList) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const req = buildRequest(model);
          const response = await ai.models.generateContent(req);
          const rawText = response.text || "{}";
          const cleaned = rawText
            .replace(/^```json\s*/i, "")
            .replace(/\s*```$/i, "")
            .trim();
          const parsed = JSON.parse(cleaned);
          return { parsed, modelUsed: model };
        } catch (err: any) {
          lastError = err;
          const msg = String(err?.message || err).toLowerCase();
          const isTransient =
            msg.includes("503") ||
            msg.includes("429") ||
            msg.includes("unavailable") ||
            msg.includes("high demand") ||
            msg.includes("resource_exhausted");
          if (isTransient && attempt < 1) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          break;
        }
      }
    }

    throw lastError || new Error("All Gemini models failed during recipe extraction.");
  }

  /**
   * 1. Direct YouTube URL -> Gemini Video Understanding
   */
  static async extractFromYouTubeDirect(
    youtubeUrl: string,
    apiKey?: string,
    externalTitle?: string,
    thumbnailUrl?: string,
    externalDescription?: string,
    externalAuthor?: string
  ) {
    const key = this.getApiKey(apiKey);
    const titleHint = externalTitle ? `\nKnown Video Title: "${externalTitle}"` : "";
    const authorHint = externalAuthor ? `\nCreator / Channel: "${externalAuthor}"` : "";
    const descHint = externalDescription
      ? `\nVideo Description / Notes:\n"""\n${externalDescription.slice(0, 5000)}\n"""`
      : "";

    const prompt = `You are a world-class culinary transcription and recipe extraction engine.
Watch and listen to this YouTube video (or YouTube Short) carefully and extract the complete recipe.${titleHint}${authorHint}${descHint}

Examine:
1. Spoken audio narration (ingredients, measurements, techniques, timings, temperatures).
2. On-screen text overlays, ingredient graphics, and title cards in the video frames.
3. Visual cooking actions, ingredients added, cookware used, and plating.
4. Any ingredient measurements or instructions provided in the video description above.
${GLOBAL_EXTRACTION_RULES}`;

    const youtubeVideoModels = [
      "gemini-3.1-flash-lite",
      "gemini-3.8-flash",
      "gemini-flash-latest",
    ];

    const { parsed, modelUsed } = await this.callWithFallback(
      key,
      (model) => ({
        model,
        contents: [
          {
            role: "user",
            parts: [
              {
                fileData: {
                  fileUri: youtubeUrl,
                  mimeType: "video/*",
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: SOCIAL_RECIPE_SCHEMA,
        },
      }),
      youtubeVideoModels
    );

    return this.formatExtractorOutput(parsed, modelUsed, youtubeUrl, "YouTube", externalTitle, thumbnailUrl);
  }

  /**
   * 2. Text-Only Extraction (Rich Caption, Transcript, or Schema.org Website Data)
   */
  static async extractFromTextOnly(
    captionOrTranscript: string,
    title: string,
    sourceUrl: string,
    platformName: string,
    apiKey?: string,
    thumbnailUrl?: string
  ) {
    const key = this.getApiKey(apiKey);

    const prompt = `You are a world-class culinary recipe extraction engine.
Extract the structured cooking recipe from the following ${platformName} post text/metadata.

Post Title: ${title || "Untitled"}
Source URL: ${sourceUrl}
Content / Caption / Recipe Text:
"""
${captionOrTranscript}
"""
${GLOBAL_EXTRACTION_RULES}`;

    const { parsed, modelUsed } = await this.callWithFallback(key, (model) => ({
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        responseMimeType: "application/json",
        responseSchema: SOCIAL_RECIPE_SCHEMA,
      },
    }));

    return this.formatExtractorOutput(parsed, modelUsed, sourceUrl, platformName, title, thumbnailUrl);
  }

  /**
   * 3. Multimodal Video Buffer Extraction (Resolved MP4 from TikTok / Instagram / YouTube / Upload)
   */
  static async extractFromVideoBuffer(
    videoBase64: string,
    mimeType: string,
    caption: string,
    sourceUrl: string,
    platformName: string,
    apiKey?: string,
    thumbnailUrl?: string
  ) {
    const key = this.getApiKey(apiKey);

    const prompt = `You are a world-class multimodal culinary recipe extraction engine.
Analyze this ${platformName} cooking video along with its post caption to extract the complete recipe.

Post Caption / Description:
"""
${caption || "No caption text provided — rely on spoken audio, on-screen text overlays, and visual cooking steps."}
"""

Examine:
1. Spoken narration and audio instructions.
2. On-screen text overlays and measurements shown in the video frames.
3. Visual ingredients added, cooking techniques, cookware, and step-by-step assembly.
4. Post caption details.
${GLOBAL_EXTRACTION_RULES}`;

    const { parsed, modelUsed } = await this.callWithFallback(key, (model) => ({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                data: videoBase64,
                mimeType: mimeType || "video/mp4",
              },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: SOCIAL_RECIPE_SCHEMA,
      },
    }));

    return this.formatExtractorOutput(parsed, modelUsed, sourceUrl, platformName, caption?.slice(0, 80), thumbnailUrl);
  }

  /**
   * 3.5 Multimodal Visual Frame / Cover Image + Caption Extraction
   * Used when keyframes or high-res cover image(s) are available alongside caption/creator metadata.
   */
  static async extractFromFramesAndContext(
    imagesBase64: string[],
    title: string,
    creator: string | undefined,
    caption: string,
    sourceUrl: string,
    platformName: string,
    apiKey?: string,
    thumbnailUrl?: string
  ) {
    const key = this.getApiKey(apiKey);

    const imageParts = imagesBase64.slice(0, 6).map((b64) => ({
      inlineData: {
        data: b64,
        mimeType: "image/jpeg",
      },
    }));

    const prompt = `You are a world-class multimodal culinary recipe extraction engine.
Analyze the visual frame(s) and post metadata from this ${platformName} cooking post to extract the recipe.

Creator: ${creator || "Unknown"}
Post Title: ${title || ""}
Post Caption / Comments / Transcript:
"""
${caption || "No caption provided"}
"""

Instructions:
1. Read any on-screen text overlays, ingredient lists, or titles visible in the image frame(s).
2. Combine visual evidence of the dish and ingredients with the caption, transcript, and creator notes.
3. If the post clearly depicts or describes a specific dish (e.g., "Stovetop Baked Feta Pasta"), extract the recipe steps and ingredients evidenced by the caption and visuals, and explicitly list any unstated quantities in "missingDetails".
${GLOBAL_EXTRACTION_RULES}`;

    const { parsed, modelUsed } = await this.callWithFallback(key, (model) => ({
      model,
      contents: [
        {
          role: "user",
          parts: [...imageParts, { text: prompt }],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: SOCIAL_RECIPE_SCHEMA,
      },
    }));

    return this.formatExtractorOutput(parsed, modelUsed, sourceUrl, platformName, title, thumbnailUrl);
  }

  /**
   * 4. Context Reconstruction Fallback (When only post metadata/caption/title is available)
   */
  static async reconstructFromContext(
    title: string,
    creator: string | undefined,
    caption: string,
    sourceUrl: string,
    platformName: string,
    apiKey?: string,
    thumbnailUrl?: string
  ) {
    const key = this.getApiKey(apiKey);

    // If there is literally zero metadata (no caption, no creator, generic title), fail honestly
    const hasMeaningfulContext =
      Boolean(caption && caption.trim().length > 10) ||
      Boolean(
        title &&
          title.trim().length > 5 &&
          !["instagram recipe", "tiktok recipe", "social video", "youtube recipe", "youtube short"].includes(
            title.trim().toLowerCase()
          )
      );

    if (!hasMeaningfulContext) {
      return {
        hasRecipe: false,
        confidence: "none" as const,
        evidenceSummary: "No public metadata, caption, or media stream could be retrieved for this URL.",
        missingDetails: ["Video stream and post caption were inaccessible or post does not exist."],
        rejectionReason: `Unable to retrieve public post metadata or video stream from ${platformName}. The post may be private, deleted, or require login.`,
        modelUsed: "none",
        recipe: null,
        thumbnailUrl,
        image: thumbnailUrl,
      };
    }

    const prompt = `You are a culinary recipe analyst.
We retrieved the following public metadata from a ${platformName} post, but the full video stream was not directly downloadable:

Creator: ${creator || "Unknown"}
Title: ${title || "Untitled"}
Caption / Description:
"""
${caption || ""}
"""
Source URL: ${sourceUrl}

Instructions:
1. If the caption/title clearly identifies a culinary dish or drink (e.g. "Baked Feta Pasta on the stovetop", "Creamy Garlic Chicken"), set hasRecipe: true, extract all mentioned ingredients and technique notes, provide logical preparation steps for the identified dish, set confidence to "medium" or "low", and clearly note in "missingDetails" which exact measurements were omitted in the caption.
2. If the post is NOT about food/cooking at all, set hasRecipe: false and explain why in rejectionReason.
${GLOBAL_EXTRACTION_RULES}`;

    const { parsed, modelUsed } = await this.callWithFallback(key, (model) => ({
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        responseMimeType: "application/json",
        responseSchema: SOCIAL_RECIPE_SCHEMA,
      },
    }));

    return this.formatExtractorOutput(parsed, modelUsed, sourceUrl, platformName, title, thumbnailUrl);
  }

  private static formatExtractorOutput(
    parsed: any,
    modelUsed: string,
    sourceUrl: string,
    platformName: string,
    fallbackTitle?: string,
    thumbnailUrl?: string
  ) {
    const hasRecipe = Boolean(
      parsed.hasRecipe &&
        Array.isArray(parsed.ingredients) &&
        parsed.ingredients.length > 0 &&
        Array.isArray(parsed.instructions) &&
        parsed.instructions.length > 0
    );

    if (!hasRecipe) {
      return {
        hasRecipe: false,
        confidence: "none" as const,
        evidenceSummary: parsed.evidenceSummary || "No structured recipe could be verified from the source.",
        missingDetails: Array.isArray(parsed.missingDetails) ? parsed.missingDetails : [],
        rejectionReason:
          parsed.rejectionReason ||
          `Could not extract a verifiable cooking recipe from this ${platformName} link.`,
        modelUsed,
        recipe: null,
        thumbnailUrl,
        image: thumbnailUrl,
      };
    }

    const rawCat = String(parsed.category || "").toLowerCase();
    const normalizedCategory: "Entrees" | "Sides" | "Desserts" =
      rawCat.includes("dessert") || rawCat.includes("sweet") || rawCat.includes("bake") || rawCat.includes("pastry")
        ? "Desserts"
        : rawCat.includes("side") || rawCat.includes("appetizer") || rawCat.includes("snack") || rawCat.includes("salad") || rawCat.includes("drink") || rawCat.includes("dip") || rawCat.includes("sauce")
        ? "Sides"
        : "Entrees";

    const recipe: Partial<Recipe> = {
      name: parsed.name || fallbackTitle || `${platformName} Recipe`,
      description: parsed.description || "",
      prepTime: Number(parsed.prepTime) || 10,
      cookTime: Number(parsed.cookTime) || 15,
      servings: Number(parsed.servings) || 2,
      nutrition: {
        calories: Number(parsed.calories) || 0,
        protein: Number(parsed.protein) || 0,
        carbs: Number(parsed.carbs) || 0,
        fat: Number(parsed.fat) || 0,
        fiber: Number(parsed.fiber) || 0,
        sugar: Number(parsed.sugar) || 0,
        sodium: Number(parsed.sodium) || 0,
      },
      category: normalizedCategory,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      cookware: Array.isArray(parsed.cookware) ? parsed.cookware : [],
      image: thumbnailUrl || "",
      ingredients: (parsed.ingredients || []).map((ing: any, idx: number) => {
        const itemText = String(ing.item || ing.name || "").trim();
        const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
        const numQty = typeof rawQty === "number" && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
        const rawUnit = String(ing.unit || "").trim();
        const cleanUnit =
          rawUnit.toLowerCase() === "unit" || rawUnit.toLowerCase() === "none" || rawUnit.toLowerCase() === "n/a"
            ? ""
            : rawUnit;
        return {
          id: `ing-${Date.now()}-${idx}`,
          item: itemText,
          name: itemText,
          amount: numQty,
          quantity: numQty,
          unit: cleanUnit,
          original: ing.original || `${numQty > 0 ? numQty : ""} ${cleanUnit} ${itemText}`.replace(/\s+/g, " ").trim(),
          category: (ing.category as any) || "Other",
          section: ing.section || undefined,
        };
      }),
      instructions: (parsed.instructions || []).map((inst: any, idx: number) => {
        const durSec = Number(inst.durationSeconds) || 0;
        return {
          id: inst.id || `ins-${Date.now()}-${idx}`,
          step: Number(inst.step) || idx + 1,
          text: String(inst.text || "").trim(),
          timer: inst.timer || (durSec >= 60 ? Math.round(durSec / 60) : undefined),
          durationSeconds: durSec || undefined,
          temperature: inst.temperature || undefined,
          tip: inst.tip || undefined,
          section: inst.section || undefined,
          ingredientsUsed: Array.isArray(inst.ingredientsUsed) ? inst.ingredientsUsed : undefined,
        };
      }),
      source: {
        name: platformName,
        type: "video",
        url: sourceUrl,
        platform: platformName,
        importedAt: Date.now(),
      } as any,
    };

    const confidence = (
      ["high", "medium", "low", "none"].includes(parsed.confidence)
        ? parsed.confidence
        : "medium"
    ) as "high" | "medium" | "low" | "none";

    return {
      hasRecipe: true,
      confidence,
      evidenceSummary:
        parsed.evidenceSummary || `Extracted from ${platformName} source via Gemini.`,
      missingDetails: Array.isArray(parsed.missingDetails) ? parsed.missingDetails : [],
      rejectionReason: null,
      modelUsed,
      recipe,
      thumbnailUrl,
      image: thumbnailUrl,
    };
  }
}
