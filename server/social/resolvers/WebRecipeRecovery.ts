/**
 * Web Recipe Recovery Service
 * Inspired by pick-a-recipe web_recipe_fetcher.py and commercial recipe apps (ReciMe).
 * Discovers external recipe URLs in captions/descriptions and extracts Schema.org JSON-LD recipes.
 */

export interface ExtractedWebRecipe {
  url: string;
  name: string;
  description?: string;
  author?: string;
  prepTime?: string | number;
  cookTime?: string | number;
  recipeYield?: string | number;
  ingredients: string[];
  instructions: { step: number; text: string }[];
  image?: string;
  pageText?: string;
  isSchemaOrg?: boolean;
}

const SOCIAL_DOMAINS = [
  "instagram.com",
  "instagr.am",
  "tiktok.com",
  "youtube.com",
  "youtu.be",
  "facebook.com",
  "fb.watch",
  "twitter.com",
  "x.com",
  "threads.net",
  "pinterest.com",
  "snapchat.com",
];

export function findRecipeUrlInText(text?: string): string | null {
  if (!text || typeof text !== "string") return null;
  const urlRegex = /https?:\/\/[^\s<>"'()]+/gi;
  const matches = text.match(urlRegex) || [];

  for (const rawUrl of matches) {
    try {
      const clean = rawUrl.replace(/[.,;!?]+$/, "");
      const parsed = new URL(clean);
      const host = parsed.hostname.toLowerCase();
      const isSocial = SOCIAL_DOMAINS.some(
        (dom) => host === dom || host.endsWith(`.${dom}`)
      );
      if (!isSocial && clean.length > 10) {
        return clean;
      }
    } catch {}
  }
  return null;
}

function flattenJsonLdItems(data: any): any[] {
  const items: any[] = [];
  if (Array.isArray(data)) {
    for (const elem of data) {
      items.push(...flattenJsonLdItems(elem));
    }
  } else if (data && typeof data === "object") {
    items.push(data);
    if (Array.isArray(data["@graph"])) {
      items.push(...flattenJsonLdItems(data["@graph"]));
    }
  }
  return items;
}

function isRecipeSchemaType(typeVal: any): boolean {
  if (typeof typeVal === "string") {
    const lower = typeVal.toLowerCase();
    return lower === "recipe" || lower.endsWith("/recipe");
  }
  if (Array.isArray(typeVal)) {
    return typeVal.some((t) => isRecipeSchemaType(t));
  }
  return false;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSchemaInstructions(rawInst: any): { step: number; text: string }[] {
  const steps: { step: number; text: string }[] = [];
  if (!rawInst) return steps;

  if (typeof rawInst === "string") {
    for (const line of rawInst.split(/\r?\n/)) {
      const clean = decodeHtmlEntities(line);
      if (clean) steps.push({ step: steps.length + 1, text: clean });
    }
  } else if (Array.isArray(rawInst)) {
    for (const item of rawInst) {
      if (typeof item === "string") {
        const clean = decodeHtmlEntities(item);
        if (clean) steps.push({ step: steps.length + 1, text: clean });
      } else if (item && typeof item === "object") {
        const itype = String(item["@type"] || "").toLowerCase();
        if (itype.includes("howtosection") && Array.isArray(item.itemListElement)) {
          for (const sub of item.itemListElement) {
            const txt = decodeHtmlEntities(String(sub?.text || sub?.name || ""));
            if (txt) steps.push({ step: steps.length + 1, text: txt });
          }
        } else {
          const txt = decodeHtmlEntities(String(item.text || item.name || ""));
          if (txt) steps.push({ step: steps.length + 1, text: txt });
        }
      }
    }
  }
  return steps;
}

export async function fetchSchemaRecipe(url: string): Promise<ExtractedWebRecipe | null> {
  if (!url) return null;

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return null;
    const html = await res.text();

    const jsonLdBlocks =
      html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];

    for (const block of jsonLdBlocks) {
      try {
        const rawJson = block
          .replace(/<script\b[^>]*>/i, "")
          .replace(/<\/script>/i, "")
          .trim();
        const parsed = JSON.parse(rawJson);
        const items = flattenJsonLdItems(parsed);

        const recipeObj = items.find((it: any) => it && isRecipeSchemaType(it["@type"]));

        if (recipeObj) {
          const rawIngredients = Array.isArray(recipeObj.recipeIngredient)
            ? recipeObj.recipeIngredient
            : Array.isArray(recipeObj.ingredients)
            ? recipeObj.ingredients
            : typeof recipeObj.recipeIngredient === "string"
            ? [recipeObj.recipeIngredient]
            : [];

          const cleanIngredients = rawIngredients
            .map((ing: any) => decodeHtmlEntities(String(ing)))
            .filter(Boolean);

          const instructions = parseSchemaInstructions(recipeObj.recipeInstructions);

          if (cleanIngredients.length > 0 || instructions.length > 0) {
            let image = "";
            if (typeof recipeObj.image === "string") {
              image = recipeObj.image;
            } else if (Array.isArray(recipeObj.image) && recipeObj.image[0]) {
              image =
                typeof recipeObj.image[0] === "string"
                  ? recipeObj.image[0]
                  : recipeObj.image[0].url || "";
            } else if (recipeObj.image && recipeObj.image.url) {
              image = recipeObj.image.url;
            }

            let author = "";
            if (typeof recipeObj.author === "string") {
              author = recipeObj.author;
            } else if (Array.isArray(recipeObj.author) && recipeObj.author[0]) {
              author = recipeObj.author[0]?.name || String(recipeObj.author[0] || "");
            } else if (recipeObj.author && typeof recipeObj.author === "object") {
              author = recipeObj.author.name || "";
            }

            return {
              url,
              name: decodeHtmlEntities(String(recipeObj.name || "Web Recipe")),
              description: recipeObj.description
                ? decodeHtmlEntities(String(recipeObj.description))
                : undefined,
              author: author ? decodeHtmlEntities(author) : undefined,
              prepTime: recipeObj.prepTime,
              cookTime: recipeObj.cookTime,
              recipeYield: Array.isArray(recipeObj.recipeYield)
                ? recipeObj.recipeYield[0]
                : recipeObj.recipeYield,
              ingredients: cleanIngredients,
              instructions,
              image: image || undefined,
              isSchemaOrg: true,
            };
          }
        }
      } catch {}
    }

    // Fallback: extract OpenGraph metadata + clean readable article text for websites without JSON-LD
    const ogTitleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const ogImageMatch = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
    );
    const cleanedText = html
      .replace(/<(script|style|noscript|svg|footer|nav|header)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, "\n")
      .split(/\r?\n/)
      .map((line) => decodeHtmlEntities(line))
      .filter((line) => line.length > 3)
      .join("\n")
      .slice(0, 12000);

    if (cleanedText.length > 150) {
      return {
        url,
        name: ogTitleMatch ? decodeHtmlEntities(ogTitleMatch[1]) : "Web Recipe",
        description: cleanedText.slice(0, 300),
        ingredients: [],
        instructions: [],
        image: ogImageMatch ? ogImageMatch[1] : undefined,
        pageText: cleanedText,
        isSchemaOrg: false,
      };
    }
  } catch (err: any) {
    console.warn(`[WebRecipeRecovery] Failed to fetch schema recipe from ${url}:`, err?.message || err);
  }

  return null;
}
