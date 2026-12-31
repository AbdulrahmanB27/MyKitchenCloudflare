import type { SocialExtractionResult } from "./types";

const memoryCache = new Map<string, { result: SocialExtractionResult; expiresAt: number }>();
const CURRENT_EXTRACTOR_VERSION = 3;
let d1TableEnsured = false;

function normalizeCachedRecipe(recipe: any): any {
  if (!recipe || typeof recipe !== "object") return recipe;
  const copy = { ...recipe };
  if (Array.isArray(copy.ingredients)) {
    copy.ingredients = copy.ingredients.map((ing: any, idx: number) => {
      if (typeof ing === "string") {
        return {
          id: `ing-cache-${idx}`,
          item: ing,
          name: ing,
          amount: 0,
          quantity: 0,
          unit: "",
        };
      }
      const itemText = String(ing.item || ing.name || "").trim();
      const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
      const numQty = typeof rawQty === "number" && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
      const rawUnit = String(ing.unit || "").trim();
      const cleanUnit =
        rawUnit.toLowerCase() === "unit" || rawUnit.toLowerCase() === "none" ? "" : rawUnit;
      return {
        ...ing,
        id: ing.id || `ing-cache-${idx}`,
        item: itemText,
        name: itemText,
        amount: numQty,
        quantity: numQty,
        unit: cleanUnit,
      };
    });
  }
  if (Array.isArray(copy.instructions)) {
    copy.instructions = copy.instructions.map((inst: any, idx: number) => {
      if (typeof inst === "string") {
        return { id: `ins-cache-${idx}`, step: idx + 1, text: inst };
      }
      return {
        ...inst,
        id: inst.id || `ins-cache-${idx}`,
        step: Number(inst.step) || idx + 1,
        text: String(inst.text || "").trim(),
      };
    });
  }
  return copy;
}

export class SocialRecipeCache {
  private static async ensureTable(db: any): Promise<void> {
    if (d1TableEnsured || !db || typeof db.prepare !== "function") return;
    try {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS social_recipe_cache (
            source_key TEXT PRIMARY KEY,
            platform TEXT NOT NULL,
            source_id TEXT NOT NULL,
            source_url TEXT NOT NULL,
            title TEXT,
            creator TEXT,
            recipe_json TEXT NOT NULL,
            extraction_method TEXT NOT NULL,
            model TEXT,
            extractor_version INTEGER DEFAULT 1,
            confidence REAL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`
        )
        .run();
      d1TableEnsured = true;
    } catch {
      // Ignore if table already exists or read-only
    }
  }

  /**
   * Look up a recipe by stable source_key in Cloudflare D1 or fallback in-memory cache
   */
  static async get(db: any, sourceKey: string): Promise<SocialExtractionResult | null> {
    if (!sourceKey) return null;

    // 1. Try Cloudflare D1
    if (db && typeof db.prepare === "function") {
      try {
        await this.ensureTable(db);
        const row = await db
          .prepare("SELECT * FROM social_recipe_cache WHERE source_key = ?")
          .bind(sourceKey)
          .first();

        if (row && row.recipe_json) {
          const parsedRecipe = normalizeCachedRecipe(JSON.parse(row.recipe_json));
          return {
            platform: row.platform,
            sourceId: row.source_id,
            sourceUrl: row.source_url,
            sourceKey: row.source_key,
            title: row.title || parsedRecipe.name || "Cached Recipe",
            creator: row.creator || undefined,
            hasRecipe: true,
            recipe: parsedRecipe,
            confidence: (row.confidence >= 0.8 ? "high" : row.confidence >= 0.5 ? "medium" : "low") as any,
            evidenceSummary: "Retrieved instantly from D1 social recipe cache.",
            missingDetails: [],
            extractionMethod: "d1_cache",
            cached: true,
            model: row.model || "cached",
            thumbnailUrl: parsedRecipe.image || undefined,
            image: parsedRecipe.image || undefined,
          };
        }
      } catch (err: any) {
        console.warn("[SocialRecipeCache] D1 cache lookup warning:", err?.message || err);
      }
    }

    // 2. Fallback to memory cache
    const mem = memoryCache.get(sourceKey);
    if (mem) {
      if (Date.now() < mem.expiresAt) {
        return {
          ...mem.result,
          recipe: normalizeCachedRecipe(mem.result.recipe),
          cached: true,
          extractionMethod: "d1_cache",
        };
      }
      memoryCache.delete(sourceKey);
    }

    return null;
  }

  /**
   * Save a successful recipe extraction into Cloudflare D1 and in-memory cache
   */
  static async set(db: any, result: SocialExtractionResult): Promise<void> {
    if (!result || !result.hasRecipe || !result.recipe || !result.sourceKey) {
      return; // Do not cache non-recipes or failures as permanent successes
    }

    const now = Date.now();
    const recipeJson = JSON.stringify(result.recipe);
    const confidenceNum =
      result.confidence === "high" ? 0.95 : result.confidence === "medium" ? 0.75 : 0.4;

    // 1. Save in memory cache (1 hour TTL)
    memoryCache.set(result.sourceKey, {
      result,
      expiresAt: now + 60 * 60 * 1000,
    });

    // 2. Persist to Cloudflare D1
    if (db && typeof db.prepare === "function") {
      try {
        await this.ensureTable(db);
        await db
          .prepare(
            `INSERT OR REPLACE INTO social_recipe_cache 
             (source_key, platform, source_id, source_url, title, creator, recipe_json, extraction_method, model, extractor_version, confidence, created_at, updated_at) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            result.sourceKey,
            result.platform,
            result.sourceId,
            result.sourceUrl,
            result.title || result.recipe.name || "Recipe",
            result.creator || null,
            recipeJson,
            result.extractionMethod,
            result.model,
            CURRENT_EXTRACTOR_VERSION,
            confidenceNum,
            now,
            now
          )
          .run();
      } catch (err: any) {
        console.warn("[SocialRecipeCache] D1 cache save warning:", err?.message || err);
      }
    }
  }
}
