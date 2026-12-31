-- Social Recipe Extraction Cache
CREATE TABLE IF NOT EXISTS social_recipe_cache (
    source_key TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_url TEXT NOT NULL,

    title TEXT,
    creator TEXT,

    recipe_json TEXT NOT NULL,

    extraction_method TEXT,
    model TEXT,
    extractor_version INTEGER DEFAULT 1,

    confidence REAL,

    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_social_cache_platform ON social_recipe_cache(platform);
