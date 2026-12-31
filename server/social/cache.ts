import type { ImportResult, NormalizedSocialPost } from "./types";

// Raise this when the way recipes are read changes, so that everything saved before is read again.
// 4: version 3 and older could hold recipes with made-up steps.
const READER_VERSION = 4;

// Links that were imported before, so the next person gets the same recipe right away and without using their AI limit
export const recipeCache = {
  async get(db: any, sourceKey: string): Promise<ImportResult | null> {
    if (!db) return null;
    try {
      const row = await db.prepare("SELECT recipe_json FROM social_recipe_cache WHERE source_key = ? AND extractor_version = ?").bind(sourceKey, READER_VERSION).first();
      return row ? { ...JSON.parse(row.recipe_json), cached: true } : null;
    } catch {
      return null; // The table isn't there yet
    }
  },

  async set(db: any, post: NormalizedSocialPost, result: ImportResult): Promise<void> {
    // Only whole recipes that were checked word for word. A video can be misheard, and then trying again has to help.
    const isWhole = Boolean(result.recipe?.ingredients?.length && result.recipe.instructions?.length);
    if (!db || !isWhole || !["page", "text"].includes(result.basis!)) return;
    try {
      await db.prepare(`CREATE TABLE IF NOT EXISTS social_recipe_cache (
        source_key TEXT PRIMARY KEY, platform TEXT NOT NULL, source_id TEXT NOT NULL, source_url TEXT NOT NULL, title TEXT, creator TEXT, recipe_json TEXT NOT NULL,
        extraction_method TEXT NOT NULL, model TEXT, extractor_version INTEGER DEFAULT 1, confidence REAL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`).run();
      const now = Date.now();
      await db.prepare(`INSERT OR REPLACE INTO social_recipe_cache
        (source_key, platform, source_id, source_url, title, creator, recipe_json, extraction_method, extractor_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(post.sourceKey, post.platform, post.sourceId, post.canonicalUrl, result.recipe!.name || "", result.recipe!.source?.author ?? null, JSON.stringify(result), result.basis, READER_VERSION, now, now)
        .run();
    } catch (e: any) {
      console.warn("Couldn't save the imported recipe for next time:", e?.message || e);
    }
  },
};
