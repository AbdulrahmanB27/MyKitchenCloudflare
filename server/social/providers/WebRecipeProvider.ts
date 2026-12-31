import type {
  ExtractionContext,
  NormalizedSocialPost,
  SocialExtractionResult,
  SocialMediaProvider,
} from "../types";
import { CompositeMediaResolver } from "../resolvers/MediaResolver";
import { AIUnavailableError } from "../../aiProviders";
import { GeminiRecipeExtractor } from "../geminiExtractor";
import { generateSmartRecipeTitle, isGenericRecipeTitle } from "../../../utils/recipeTitleGenerator";

const SOCIAL_HOSTS = [
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "instagram.com",
  "www.instagram.com",
  "instagr.am",
  "tiktok.com",
  "www.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
  "m.tiktok.com",
];

function simpleHash(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function parseIsoDurationMinutes(val: any): number {
  if (!val) return 0;
  if (typeof val === "number") return val;
  const str = String(val).trim().toUpperCase();
  const isoMatch = str.match(/P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?/);
  if (isoMatch) {
    const hours = parseInt(isoMatch[1] || "0", 10);
    const mins = parseInt(isoMatch[2] || "0", 10);
    return hours * 60 + mins;
  }
  const numMatch = str.match(/(\d+)/);
  return numMatch ? parseInt(numMatch[1], 10) : 0;
}

function parseIngredientLine(rawLine: string, idx: number) {
  const unicodeMap: Record<string, string> = {
    "½": " 1/2",
    "⅓": " 1/3",
    "⅔": " 2/3",
    "¼": " 1/4",
    "¾": " 3/4",
    "⅕": " 1/5",
    "⅖": " 2/5",
    "⅗": " 3/5",
    "⅘": " 4/5",
    "⅙": " 1/6",
    "⅚": " 5/6",
    "⅛": " 1/8",
    "⅜": " 3/8",
    "⅝": " 5/8",
    "⅞": " 7/8",
  };

  let cleaned = String(rawLine || "")
    .replace(/\u00a0/g, " ")
    .replace(/^[\u2022\u00b7\-\*\s]+/, "")
    .trim();
  for (const [uni, frac] of Object.entries(unicodeMap)) {
    cleaned = cleaned.replace(new RegExp(uni, "g"), frac);
  }
  // Normalize "2 and 1/4" -> "2 1/4"
  cleaned = cleaned.replace(/\b(\d+)\s+and\s+(\d+\/\d+)\b/gi, "$1 $2");
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  // Match leading quantity: e.g. "1 1/2", "1/2", "2.5", "2-3", "2"
  const qtyRegex = /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?)\s+(.*)$/;
  const match = cleaned.match(qtyRegex);

  let amount = 0;
  let remainder = cleaned;

  if (match) {
    const rawQtyStr = match[1].trim();
    remainder = match[2].trim();
    if (rawQtyStr.includes("-")) {
      const firstPart = rawQtyStr.split("-")[0].trim();
      amount = parseFloat(firstPart.replace(",", ".")) || 0;
    } else if (rawQtyStr.includes(" ") && rawQtyStr.includes("/")) {
      const [wholeStr, fracStr] = rawQtyStr.split(/\s+/);
      const [num, den] = fracStr.split("/").map(Number);
      amount = (Number(wholeStr) || 0) + (den ? num / den : 0);
    } else if (rawQtyStr.includes("/")) {
      const [num, den] = rawQtyStr.split("/").map(Number);
      amount = den ? num / den : 0;
    } else {
      amount = parseFloat(rawQtyStr.replace(",", ".")) || 0;
    }
    amount = Math.round(amount * 100) / 100;
  }

  const unitRegex =
    /^(cups?|tbsp|tablespoons?|tsp|teaspoons?|g|grams?|kg|kilograms?|oz|ounces?|lbs?|pounds?|ml|milliliters?|l|liters?|cloves?|cans?|packages?|pkgs?|blocks?|sticks?|pinch(?:es)?|dash(?:es)?|slices?|pieces?|bunche?s?|stalks?|sprigs?|heads?|handfuls?|large|medium|small)\b\.?\s*(?:\([^)]*\)\s*)?(.*)$/i;
  let unit = "";
  let item = remainder;

  const unitMatch = remainder.match(unitRegex);
  if (unitMatch && unitMatch[2].trim().length > 0) {
    unit = unitMatch[1].trim();
    item = unitMatch[2].replace(/^of\s+/i, "").trim();
  }

  return {
    id: `ing-${Date.now()}-${idx}`,
    item: item || cleaned,
    name: item || cleaned,
    amount,
    quantity: amount,
    unit,
    original: String(rawLine || "").replace(/\u00a0/g, " ").trim(),
    category: "Other" as const,
  };
}

export class WebRecipeProvider implements SocialMediaProvider {
  platform = "web" as const;
  private resolver = new CompositeMediaResolver();

  canHandle(url: string): boolean {
    if (!url) return false;
    try {
      const parsed = new URL(url.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      const host = parsed.hostname.toLowerCase();
      return !SOCIAL_HOSTS.some((sh) => host === sh || host.endsWith(`.${sh}`));
    } catch {
      return false;
    }
  }

  async normalize(url: string): Promise<NormalizedSocialPost> {
    const trimmed = url.trim();
    const parsed = new URL(trimmed);
    ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"].forEach((p) =>
      parsed.searchParams.delete(p)
    );
    const canonicalUrl = parsed.toString();
    const sourceId = `${parsed.hostname}${parsed.pathname}`.replace(/\/+$/, "");
    const sourceKey = `web:${simpleHash(canonicalUrl)}`;

    return {
      platform: "web",
      sourceId,
      sourceKey,
      originalUrl: trimmed,
      canonicalUrl,
    };
  }

  async extract(post: NormalizedSocialPost, ctx: ExtractionContext): Promise<SocialExtractionResult> {
    const { canonicalUrl, sourceId, sourceKey } = post;

    const resolved = await this.resolver.resolve({
      url: canonicalUrl,
      platform: "web",
    });

    const schemaData = resolved?.recipeWebsiteData;
    const thumbnailUrl = schemaData?.image || resolved?.thumbnailUrl;
    const creator = schemaData?.author || resolved?.creator;
    const title = schemaData?.name || resolved?.title || "Web Recipe";
    const hostname = new URL(canonicalUrl).hostname.replace(/^www\./i, "");

    if (schemaData && (schemaData.ingredients?.length || schemaData.pageText)) {
      // 1. Fast, 100% deterministic Schema.org JSON-LD extraction when both ingredients & instructions exist
      if (
        schemaData.isSchemaOrg &&
        schemaData.ingredients &&
        schemaData.ingredients.length > 0 &&
        schemaData.instructions &&
        schemaData.instructions.length > 0
      ) {
        const parsedIngredients = schemaData.ingredients.map((rawIng: string, idx: number) =>
          parseIngredientLine(rawIng, idx)
        );
        const prepMins = parseIsoDurationMinutes(schemaData.prepTime) || 15;
        const cookMins = parseIsoDurationMinutes(schemaData.cookTime) || 25;
        const yieldMatch = String(schemaData.recipeYield || "4").match(/(\d+)/);
        const servings = yieldMatch ? parseInt(yieldMatch[1], 10) : 4;

        const lowerTitleDesc = `${schemaData.name || title} ${schemaData.description || ""}`.toLowerCase();
        let category: "Entrees" | "Sides" | "Desserts" = "Entrees";
        if (
          /\b(cookie|cookies|cake|brownie|pie|tart|dessert|sweet|chocolate chip|cupcake|frosting|icing|pudding|cheesecake|macaron|pastry|tiramisu|cobbler|fudge|muffin|scone)\b/.test(
            lowerTitleDesc
          )
        ) {
          category = "Desserts";
        } else if (
          /\b(side dish|salad|coleslaw|slaw|dip|guacamole|salsa|fries|mashed potatoes|roasted vegetables|garlic bread|rolls|biscuits)\b/.test(
            lowerTitleDesc
          )
        ) {
          category = "Sides";
        }

        const schemaRecipe: any = {
          name: schemaData.name || title,
          description: schemaData.description || "",
          prepTime: prepMins,
          cookTime: cookMins,
          servings,
          category,
          tags: ["Web Recipe"],
          cookware: [],
          image: thumbnailUrl || "",
          ingredients: parsedIngredients,
          instructions: (schemaData.instructions || []).map((st: any, idx: number) => ({
            id: `ins-${Date.now()}-${idx}`,
            step: idx + 1,
            text: typeof st === "string" ? st : st.text || "",
          })),
          source: {
            name: creator || hostname || "Web Recipe",
            url: canonicalUrl,
            author: creator || undefined,
          },
        };

        return {
          platform: "web",
          sourceId,
          sourceUrl: canonicalUrl,
          sourceKey,
          title: schemaRecipe.name,
          creator,
          hasRecipe: true,
          recipe: schemaRecipe,
          confidence: "high",
          evidenceSummary: `Extracted directly from Schema.org structured recipe metadata on ${hostname}.`,
          missingDetails: [],
          extractionMethod: "web_schema_gemini",
          cached: false,
          model: "schema_org_json_ld",
          thumbnailUrl,
          image: thumbnailUrl,
        };
      }

      // 2. Gemini AI extraction for webpages without complete Schema.org JSON-LD
      const textContext = schemaData.ingredients?.length
        ? `Recipe Name: ${schemaData.name || title}\nAuthor: ${creator || ""}\nDescription: ${schemaData.description || ""}\nPrep Time: ${schemaData.prepTime || ""}\nCook Time: ${schemaData.cookTime || ""}\nYield: ${schemaData.recipeYield || ""}\nIngredients:\n${schemaData.ingredients.join("\n")}\nInstructions:\n${(schemaData.instructions || []).map((s: any) => `${s.step || ""}. ${s.text || s}`).join("\n")}`
        : `Webpage Title: ${title}\nURL: ${canonicalUrl}\nContent:\n${schemaData.pageText || schemaData.description || ""}`;

      try {
        const res = await GeminiRecipeExtractor.extractFromTextOnly(
          textContext,
          title,
          canonicalUrl,
          hostname || "Web Recipe",
          ctx.apiKey,
          thumbnailUrl
        );

        if (res.hasRecipe && res.recipe) {
          let recipeTitle = res.recipe.name || title;
          if (!recipeTitle || isGenericRecipeTitle(recipeTitle)) {
            recipeTitle = generateSmartRecipeTitle({
              title: res.recipe.name,
              externalTitle: title,
              ingredients: res.recipe.ingredients,
              cookware: res.recipe.cookware,
              tags: res.recipe.tags,
              category: res.recipe.category,
              instructions: res.recipe.instructions,
            });
          }
          res.recipe.name = recipeTitle;
          if (thumbnailUrl && !res.recipe.image) {
            res.recipe.image = thumbnailUrl;
          }
          res.recipe.source = {
            name: creator || hostname || "Web Recipe",
            url: canonicalUrl,
            author: creator || undefined,
          };

          return {
            platform: "web",
            sourceId,
            sourceUrl: canonicalUrl,
            sourceKey,
            title: recipeTitle,
            creator,
            hasRecipe: true,
            recipe: res.recipe,
            confidence: schemaData.isSchemaOrg ? "high" : res.confidence,
            evidenceSummary: schemaData.isSchemaOrg
              ? `Extracted from structured recipe metadata on ${hostname}.`
              : res.evidenceSummary,
            missingDetails: res.missingDetails,
            extractionMethod: "web_schema_gemini",
            cached: false,
            model: res.modelUsed,
            thumbnailUrl: thumbnailUrl || res.thumbnailUrl,
            image: thumbnailUrl || res.image,
          };
        }
      } catch (err: any) {
        if (err instanceof AIUnavailableError) throw err;
        console.warn("[WebRecipeProvider] Gemini extraction warning:", err?.message || err);
      }
    }

    return {
      platform: "web",
      sourceId,
      sourceUrl: canonicalUrl,
      sourceKey,
      title,
      creator,
      hasRecipe: false,
      recipe: null,
      confidence: "none",
      evidenceSummary: "Could not locate structured recipe content on the provided webpage.",
      missingDetails: ["Full recipe ingredients and instructions"],
      extractionMethod: "web_schema_gemini",
      cached: false,
      model: "none",
      rejectionReason: resolved && !ctx.apiKey
        ? "This page doesn't list its recipe in a way the app can read by itself. Add your own Gemini key in Settings, under AI Assistant, to import it."
        : "Unable to extract a cooking recipe from this webpage URL.",
    };
  }
}
