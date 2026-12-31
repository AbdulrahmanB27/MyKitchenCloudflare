-- The tables as the Worker makes them. It creates and updates them by itself on the first request (ensureSchema in worker.ts),
-- so you never have to run this file. It only adds what's missing: no table is ever dropped or emptied.

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE,
  password_hash TEXT,
  admin_password_hash TEXT,
  salt TEXT,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS device_tokens (
  token TEXT PRIMARY KEY,
  family_id TEXT,
  created_at INTEGER,
  last_used_at INTEGER,
  is_admin INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY,
  family_id TEXT,
  name TEXT,
  category TEXT,
  is_favorite INTEGER DEFAULT 0,
  is_archived INTEGER DEFAULT 0,
  share_to_family INTEGER DEFAULT 1,
  tenant_id TEXT DEFAULT 'global',
  data TEXT,
  updated_at INTEGER,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS meal_plans (
  id TEXT PRIMARY KEY,
  family_id TEXT,
  date TEXT,
  slot TEXT,
  recipe_id TEXT,
  data TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  family_id TEXT,
  name TEXT,
  cuisine_tags TEXT,
  stars INTEGER DEFAULT 0,
  price TEXT,
  notes TEXT,
  go_to_order TEXT,
  last_visited_at INTEGER,
  data TEXT,
  updated_at INTEGER,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS vote_sessions (
  id TEXT PRIMARY KEY,
  access_code TEXT,
  data TEXT,
  created_at INTEGER,
  ended_at INTEGER,
  active INTEGER DEFAULT 1,
  host_key TEXT
);

CREATE TABLE IF NOT EXISTS votes (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  restaurant_id TEXT,
  device_id TEXT,
  vote_value INTEGER,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS recipe_share_links (
  token TEXT PRIMARY KEY,
  family_id TEXT,
  recipe_id TEXT,
  created_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS family_links (
  token TEXT PRIMARY KEY,
  family_id TEXT,
  type TEXT,
  created_at INTEGER,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS images (
  key TEXT PRIMARY KEY,
  content_type TEXT,
  data BLOB,
  size INTEGER,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS shared_recipes (
  id TEXT,
  family_id TEXT,
  data TEXT,
  created_at INTEGER,
  updated_at INTEGER,
  PRIMARY KEY (id, family_id)
);

CREATE TABLE IF NOT EXISTS image_owners (
  key TEXT,
  family_id TEXT,
  scope TEXT,
  size INTEGER,
  created_at INTEGER,
  PRIMARY KEY (key, family_id)
);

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
