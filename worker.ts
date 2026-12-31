import { askAI, GEMINI_MODELS, type Media, type Provider } from "./server/aiProviders";
import { RECIPE_AGENT_RULES_TEXT } from "./services/recipeAgentRules";
import { parseAmount } from "./utils/amounts";

interface Env {
  DB: any;
  IMAGES: any;
  ASSETS: any;
  LOGIN_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  // Secrets, all optional. Set with "npx wrangler secret put NAME" or in Cloudflare's dashboard, never in the code.
  GEMINI_API_KEY?: string; // For the AI features. Without it, people need their own key.
  OPENAI_API_KEY?: string; // For people who pick OpenAI in Settings
  SUPADATA_API_KEY?: string; // Reads more Instagram and TikTok posts
  [key: string]: any; 
}

interface ExecutionContext {
  waitUntil(promise: Promise<any>): void;
  passThroughOnException(): void;
}

// --- Helpers ---

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Origin, X-Requested-With, Content-Type, Accept, Authorization, x-ai-provider, x-gemini-api-key, x-openai-api-key, x-claude-api-key",
};

function jsonResponse(data: any, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", ...corsHeaders }
    });
}

function errorResponse(message: string, status = 500) {
    return jsonResponse({ error: message }, status);
}

// --- Ownership ---

// Rows written before family_id existed carry the family in tenant_id instead
const RECIPE_OWNED_BY_FAMILY = `(recipes.family_id = excluded.family_id OR (recipes.family_id IS NULL AND recipes.tenant_id = excluded.family_id))`;

// A deleted recipe leaves a marker row behind. Its ID can be used again, which is how a recipe moves between two of your own families.
const RECIPE_WRITABLE_BY_FAMILY = `(${RECIPE_OWNED_BY_FAMILY} OR (recipes.name = 'Deleted' AND json_extract(recipes.data, '$.deleted') = 1))`;

function rowsChanged(result: any): boolean {
    return (result?.meta?.changes ?? 0) > 0;
}

// The app answers this by giving its own copy a new ID (see uploadRecipe in services/db.ts)
function idTakenResponse() {
    return jsonResponse({ error: "This ID belongs to another family", code: "id_taken" }, 409);
}

function planRowId(familyId: string, planId: string): string {
    return planId.startsWith(`${familyId}:`) ? planId : `${familyId}:${planId}`;
}

// --- Crypto Utils ---

async function hashPassword(password: string, salt: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(password + salt);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hashPasswordPBKDF2(password: string, salt: string): Promise<string> {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
        "raw", enc.encode(password), { name: "PBKDF2" }, false, ["deriveBits", "deriveKey"]
    );
    const key = await crypto.subtle.deriveKey(
        { "name": "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
        keyMaterial,
        { "name": "AES-GCM", "length": 256 },
        true,
        [ "encrypt", "decrypt" ]
    );
    const exported = await crypto.subtle.exportKey("raw", key);
    return Array.from(new Uint8Array(exported)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Passwords are stored as PBKDF2. Some families still have a quick SHA-256 hash from an older
// version, which is checked first and replaced the next time that password is used.
async function checkPassword(password: string, salt: string, hashes: Record<string, string | null>): Promise<{ matched: string | null, isOldFormat: boolean }> {
    const find = (hash: string) => Object.keys(hashes).find(name => hashes[name] === hash) ?? null;

    const oldFormat = find(await hashPassword(password, salt));
    if (oldFormat) return { matched: oldFormat, isOldFormat: true };
    return { matched: find(await hashPasswordPBKDF2(password, salt)), isOldFormat: false };
}

// Swaps a SHA-256 hash for PBKDF2. This runs after the answer is sent, and only replaces the exact
// hash it was made from, so it can't slow down a sign-in or undo a password change.
function upgradePasswordHash(env: Env, ctx: ExecutionContext, familyId: string, column: 'password_hash' | 'admin_password_hash', password: string, salt: string) {
    ctx.waitUntil((async () => {
        const [oldHash, newHash] = [await hashPassword(password, salt), await hashPasswordPBKDF2(password, salt)];
        await env.DB.prepare(`UPDATE families SET ${column} = ? WHERE id = ? AND ${column} = ?`).bind(newHash, familyId, oldHash).run();
    })().catch((e: any) => console.error("Password upgrade failed", e?.message || e)));
}

// Slows down password guessing. Cloudflare counts the tries (see "ratelimits" in wrangler.json).
async function tooManyTries(request: Request, env: Env, purpose: string): Promise<boolean> {
    if (!env.LOGIN_LIMITER) return false;
    try {
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const { success } = await env.LOGIN_LIMITER.limit({ key: `${purpose}:${ip}` });
        return !success;
    } catch (e) {
        console.error("Rate limiter failed", e);
        return false;
    }
}

const tooManyTriesResponse = () => errorResponse("Too many tries. Wait a minute and try again.", 429);

async function readJson(request: Request): Promise<any> {
    try {
        const body = await request.json();
        return body && typeof body === 'object' ? body : {};
    } catch (e) {
        return {};
    }
}

const isText = (value: unknown, maxLength = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= maxLength;

function generateSalt(): string {
    return crypto.randomUUID();
}

function generateToken(): string {
    return crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
}

// --- Auth Middleware ---

async function getSession(request: Request, env: Env): Promise<{ familyId: string, token: string, isAdmin: boolean } | null> {
    const auth = request.headers.get('Authorization');
    if (!auth || !auth.startsWith('Bearer ')) return null;
    
    const token = auth.split(' ')[1];
    
    // Check DB for token
    try {
        const result = await env.DB.prepare("SELECT * FROM device_tokens WHERE token = ?").bind(token).first();
        if (result) {
            // Asynchronously update last_used_at timestamp to keep session active
            env.DB.prepare("UPDATE device_tokens SET last_used_at = ? WHERE token = ?").bind(Date.now(), token).run().catch(() => {});
            return { familyId: result.family_id, token, isAdmin: result.is_admin === 1 };
        }
    } catch (e) {
        console.error("Session lookup failed", e);
    }
    return null;
}

// Signs a device in to a family
async function issueDeviceToken(env: Env, familyId: string, isAdmin: boolean): Promise<string> {
    const token = generateToken();
    const now = Date.now();
    await env.DB.prepare("INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?, ?, ?, ?)").bind(token, familyId, now, now).run();
    if (isAdmin) {
        try {
            await env.DB.prepare("UPDATE device_tokens SET is_admin = 1 WHERE token = ?").bind(token).run();
        } catch (e) {
            // Signing in still works. The app asks for the admin password where it needs one.
            console.error("Could not mark device as admin", e);
        }
    }
    return token;
}

// --- Schema Initialization & Migration ---
// Raise this number when a table or column is added below
const SCHEMA_VERSION = 3;
let schemaInitialized = false;
async function ensureSchema(env: Env) {
    if (schemaInitialized) return;
    try {
        if (!env.DB) {
            console.error("DB binding missing from env");
            return;
        }

        // The database remembers which version it's on, so a cold start usually needs one quick query
        try {
            const row = await env.DB.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").first();
            if (row && Number(row.value) >= SCHEMA_VERSION) {
                schemaInitialized = true;
                return;
            }
        } catch (e) {
            // No app_meta table yet: this database hasn't been through the steps below
        }

        // 1. Create tables if they don't exist
        await env.DB.batch([
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS families (id TEXT PRIMARY KEY, name TEXT UNIQUE, password_hash TEXT, admin_password_hash TEXT, salt TEXT, created_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS device_tokens (token TEXT PRIMARY KEY, family_id TEXT, created_at INTEGER, last_used_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY, family_id TEXT, name TEXT, category TEXT, is_favorite INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0, share_to_family INTEGER DEFAULT 1, tenant_id TEXT DEFAULT 'global', data TEXT, updated_at INTEGER, created_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_plans (id TEXT PRIMARY KEY, family_id TEXT, date TEXT, slot TEXT, recipe_id TEXT, data TEXT, updated_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS restaurants (id TEXT PRIMARY KEY, family_id TEXT, name TEXT, cuisine_tags TEXT, stars INTEGER DEFAULT 0, price TEXT, notes TEXT, go_to_order TEXT, last_visited_at INTEGER, data TEXT, updated_at INTEGER, created_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS vote_sessions (id TEXT PRIMARY KEY, access_code TEXT, data TEXT, created_at INTEGER, ended_at INTEGER, active INTEGER DEFAULT 1)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS votes (id TEXT PRIMARY KEY, session_id TEXT, restaurant_id TEXT, device_id TEXT, vote_value INTEGER, created_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS recipe_share_links (token TEXT PRIMARY KEY, family_id TEXT, recipe_id TEXT, created_at INTEGER, revoked_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS family_links (token TEXT PRIMARY KEY, family_id TEXT, type TEXT, created_at INTEGER, expires_at INTEGER)`),
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS images (key TEXT PRIMARY KEY, content_type TEXT, data BLOB, size INTEGER, created_at INTEGER)`),
            // Copies of device-only recipes that someone shared by link. Kept apart from the families' own recipes.
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS shared_recipes (id TEXT, family_id TEXT, data TEXT, created_at INTEGER, updated_at INTEGER, PRIMARY KEY (id, family_id))`),
            // Which family added a photo. scope is 'device' when a recipe that's only on someone's device may use it.
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS image_owners (key TEXT, family_id TEXT, scope TEXT, size INTEGER, created_at INTEGER, PRIMARY KEY (key, family_id))`),
            // Recipes imported from a link, so the same link is only read once
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS social_recipe_cache (source_key TEXT PRIMARY KEY, platform TEXT NOT NULL, source_id TEXT NOT NULL, source_url TEXT NOT NULL, title TEXT, creator TEXT, recipe_json TEXT NOT NULL, extraction_method TEXT, model TEXT, extractor_version INTEGER DEFAULT 1, confidence REAL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`),
            env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_social_cache_platform ON social_recipe_cache(platform)`)
        ]);

        const migrations = [
            "ALTER TABLE recipes ADD COLUMN family_id TEXT",
            "ALTER TABLE recipes ADD COLUMN tenant_id TEXT DEFAULT 'global'",
            "ALTER TABLE meal_plans ADD COLUMN family_id TEXT",
            "ALTER TABLE restaurants ADD COLUMN family_id TEXT",
            "ALTER TABLE device_tokens ADD COLUMN is_admin INTEGER DEFAULT 0",
            "ALTER TABLE vote_sessions ADD COLUMN host_key TEXT"
        ];

        let allApplied = true;
        for (const query of migrations) {
            try {
                await env.DB.prepare(query).run();
            } catch (e: any) {
                // Ignore "duplicate column name" error (SQLITE_ERROR code 1 or text matching)
                const errorMsg = (e && e.message) || "";
                if (!errorMsg.includes("duplicate column name")) {
                    console.error(`Migration failed (${query}):`, errorMsg);
                    allApplied = false;
                }
            }
        }
        if (allApplied) {
            await env.DB.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', ?)").bind(String(SCHEMA_VERSION)).run();
        }
        schemaInitialized = true;
    } catch (e: any) {
        console.error("Schema init failed", (e && e.message) || e);
    }
}

// --- Handlers ---

// 1. Auth & Admin Handlers
async function handleAuth(request: Request, env: Env, ctx: ExecutionContext) {
    await ensureSchema(env); // Ensure schema on auth too, to create families table
    const url = new URL(request.url);
    const path = url.pathname.replace('/api/auth', ''); // /login, /register, /session

    // SESSION: tells a device whether it's still signed in
    if (request.method === "GET" && path === '/session') {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);
        const family = await env.DB.prepare("SELECT name FROM families WHERE id = ?").bind(session.familyId).first();
        if (!family) return errorResponse("Unauthorized", 401);
        return jsonResponse({ familyId: session.familyId, name: family.name, isAdmin: session.isAdmin });
    }

    if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
    
    const body = await readJson(request);

    // REGISTER
    if (path === '/register') {
        const { familyName, password, adminPassword } = body;
        if (!isText(familyName) || !isText(password, 1000) || !isText(adminPassword, 1000)) return errorResponse("Missing fields", 400);
        if (await tooManyTries(request, env, 'register')) return tooManyTriesResponse();

        try {
            // Check for existing family name (case-insensitive)
            const exists = await env.DB.prepare("SELECT id FROM families WHERE lower(name) = lower(?)").bind(familyName).first();
            if (exists) return errorResponse("Family name already exists", 409);

            const salt = generateSalt();
            const familyId = crypto.randomUUID();

            await env.DB.prepare(
                "INSERT INTO families (id, name, password_hash, admin_password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)"
            ).bind(familyId, familyName, await hashPassword(password, salt), await hashPassword(adminPassword, salt), salt, Date.now()).run();
            upgradePasswordHash(env, ctx, familyId, 'password_hash', password, salt);
            upgradePasswordHash(env, ctx, familyId, 'admin_password_hash', adminPassword, salt);

            // Auto-login: Issue token
            const token = await issueDeviceToken(env, familyId, true);

            return jsonResponse({ success: true, token, familyId, name: familyName, isAdmin: true });
        } catch (e: any) {
            return errorResponse(e.message);
        }
    }

    // LOGIN
    if (path === '/login') {
        const { familyName, password } = body;
        if (!isText(familyName) || !isText(password, 1000)) return errorResponse("Missing credentials", 400);
        if (await tooManyTries(request, env, 'login')) return tooManyTriesResponse();

        try {
            // Case-insensitive lookup for login convenience
            const family = await env.DB.prepare("SELECT * FROM families WHERE lower(name) = lower(?)").bind(familyName).first();

            // One answer for both cases, after the same work, so nobody can find out which families exist
            const { matched, isOldFormat } = await checkPassword(password, family ? family.salt : 'no-such-family', {
                password_hash: family?.password_hash ?? null,
                admin_password_hash: family?.admin_password_hash ?? null
            });
            if (!family || !matched) return errorResponse("Family name or password is incorrect", 401);

            const isAdmin = matched === 'admin_password_hash';
            const token = await issueDeviceToken(env, family.id, isAdmin);
            if (isOldFormat) upgradePasswordHash(env, ctx, family.id, matched as 'password_hash' | 'admin_password_hash', password, family.salt);

            return jsonResponse({ success: true, token, familyId: family.id, name: family.name, isAdmin });
        } catch (e: any) {
            return errorResponse(e.message);
        }
    }

    return errorResponse("Not Found", 404);
}

// Photos this family added over 30 days ago that nothing uses any more. A photo is left alone when any family's
// recipe, step, place or shared copy mentions it, when another family added the same photo, or when a recipe
// that's only on someone's device may use it. Photos from before owners were recorded are never listed.
async function findUnusedImages(env: Env, familyId: string): Promise<{ key: string, size: number, createdAt: number }[]> {
    const { results } = await env.DB.prepare(
        `SELECT o.key, o.size, o.created_at FROM image_owners o
         WHERE o.family_id = ? AND o.scope = 'family' AND o.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM image_owners other WHERE other.key = o.key AND other.family_id != o.family_id)
         AND NOT EXISTS (SELECT 1 FROM recipes WHERE recipes.name != 'Deleted' AND instr(recipes.data, o.key) > 0)
         AND NOT EXISTS (SELECT 1 FROM shared_recipes WHERE instr(shared_recipes.data, o.key) > 0)
         AND NOT EXISTS (SELECT 1 FROM restaurants WHERE instr(restaurants.data, o.key) > 0)
         ORDER BY o.created_at LIMIT 100`
    ).bind(familyId, Date.now() - 30 * 24 * 60 * 60 * 1000).all();
    return results.map((r: any) => ({ key: r.key, size: r.size || 0, createdAt: r.created_at }));
}

// Admin Actions
async function handleAdmin(request: Request, env: Env, ctx: ExecutionContext) {
    await ensureSchema(env);
    const session = await getSession(request, env);
    if (!session) return errorResponse("Your sign-in to this family has ended. Sign in again.", 401);

    const body = await readJson(request);
    const { action, adminPassword } = body; // action: 'update_password' | 'delete_family' | 'rename_family'
    if (!isText(adminPassword, 1000)) return errorResponse("Enter the admin password", 400);
    if (await tooManyTries(request, env, 'admin')) return tooManyTriesResponse();

    try {
        // Verify Admin Password
        const family = await env.DB.prepare("SELECT * FROM families WHERE id = ?").bind(session.familyId).first();
        if (!family) return errorResponse("Family not found", 404);

        const adminCheck = await checkPassword(adminPassword, family.salt, { admin_password_hash: family.admin_password_hash });
        if (!adminCheck.matched) return errorResponse("Invalid Admin Password", 403);
        if (adminCheck.isOldFormat && action !== 'update_passwords') {
            upgradePasswordHash(env, ctx, family.id, 'admin_password_hash', adminPassword, family.salt);
        }

        if (action === 'verify') {
            return jsonResponse({ success: true });
        }

        if (action === 'delete_family') {
            await env.DB.batch([
                env.DB.prepare("DELETE FROM families WHERE id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM device_tokens WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM family_links WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM recipe_share_links WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM shared_recipes WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM image_owners WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM recipes WHERE family_id = ?").bind(session.familyId),
                // No shopping list table to delete from
                env.DB.prepare("DELETE FROM meal_plans WHERE family_id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM restaurants WHERE family_id = ?").bind(session.familyId),
            ]);
            return jsonResponse({ success: true, deleted: true });
        }

        if (action === 'update_passwords') {
            const { newFamilyPassword, newAdminPassword } = body;
            if (!newFamilyPassword && !newAdminPassword) return errorResponse("No changes requested", 400);
            if ((newFamilyPassword && !isText(newFamilyPassword, 1000)) || (newAdminPassword && !isText(newAdminPassword, 1000))) return errorResponse("Invalid password", 400);

            const changes: any[] = [];
            if (newFamilyPassword) {
                changes.push(
                    env.DB.prepare("UPDATE families SET password_hash = ? WHERE id = ?").bind(await hashPassword(newFamilyPassword, family.salt), session.familyId),
                    // Devices that are signed in stay signed in. Only invite and view links are cancelled.
                    env.DB.prepare("DELETE FROM family_links WHERE family_id = ?").bind(session.familyId)
                );
            }
            if (newAdminPassword) {
                changes.push(env.DB.prepare("UPDATE families SET admin_password_hash = ? WHERE id = ?").bind(await hashPassword(newAdminPassword, family.salt), session.familyId));
            }
            await env.DB.batch(changes);
            if (newAdminPassword) {
                try {
                    await env.DB.prepare("UPDATE device_tokens SET is_admin = 0 WHERE family_id = ? AND token != ?").bind(session.familyId, session.token).run();
                } catch (e) {
                    console.error("Could not clear admin devices", e);
                }
            }
            if (newFamilyPassword) upgradePasswordHash(env, ctx, family.id, 'password_hash', newFamilyPassword, family.salt);
            if (newAdminPassword) upgradePasswordHash(env, ctx, family.id, 'admin_password_hash', newAdminPassword, family.salt);
            
            return jsonResponse({ success: true });
        }

        if (action === 'rename_family') {
            const { newFamilyName } = body;
            if (!newFamilyName || newFamilyName.length < 2) return errorResponse("Invalid name", 400);
            
            // Check uniqueness (case-insensitive)
            const exists = await env.DB.prepare("SELECT id FROM families WHERE lower(name) = lower(?)").bind(newFamilyName).first();
            if (exists) return errorResponse("Family name already exists", 409);

            await env.DB.prepare("UPDATE families SET name = ? WHERE id = ?").bind(newFamilyName, session.familyId).run();
            return jsonResponse({ success: true, newName: newFamilyName });
        }

        if (action === 'image_stats') {
            const totals = await env.DB.prepare("SELECT COUNT(*) AS count, SUM(size) AS bytes FROM image_owners WHERE family_id = ?").bind(session.familyId).first();
            return jsonResponse({
                success: true,
                totalImages: totals?.count || 0,
                totalSizeBytes: totals?.bytes || 0,
                unusedImages: await findUnusedImages(env, session.familyId)
            });
        }

        // Deletes only photos from the list the person was shown, and only if they're still unused
        if (action === 'cleanup_images') {
            if (!Array.isArray(body.keys)) return errorResponse("Scan for unused photos first. If you don't see a list, reload the app.", 400);
            const chosen = new Set(body.keys);
            const unused = (await findUnusedImages(env, session.familyId)).filter(image => chosen.has(image.key));

            for (const { key } of unused) {
                if (env.IMAGES) await env.IMAGES.delete(key);
                await env.DB.batch([
                    env.DB.prepare("DELETE FROM images WHERE key = ?").bind(key),
                    env.DB.prepare("DELETE FROM image_owners WHERE key = ?").bind(key)
                ]);
            }
            return jsonResponse({ success: true, deletedCount: unused.length, freedBytes: unused.reduce((sum, image) => sum + image.size, 0) });
        }

    } catch (e: any) {
        return errorResponse(e.message);
    }

    return errorResponse("Invalid action", 400);
}

// 2. Recipes
async function handleRecipes(request: Request, env: Env, ctx: ExecutionContext) {
    await ensureSchema(env);
    
    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

    const session = await getSession(request, env);
    if (!session) return errorResponse("Unauthorized", 401);

    const url = new URL(request.url);
    
    if (request.method === 'GET') {
        const since = url.searchParams.get("since");
        let query = "SELECT data, updated_at, family_id FROM recipes WHERE family_id = ?";
        const params: any[] = [session.familyId];
        
        if (since) {
            query += " AND updated_at > ?";
            params.push(parseInt(since));
        }
        query += " ORDER BY updated_at DESC";
        
        try {
            const { results } = await env.DB.prepare(query).bind(...params).all();
            // Inject the actual family_id from the DB column into the JSON blob
            // This ensures the frontend knows EXACTLY which family this recipe belongs to
            const recipes = results.map((row: any) => {
                const r = JSON.parse(row.data);
                r.familyId = row.family_id; 
                return r;
            });
            return jsonResponse(recipes);
        } catch(e: any) { return errorResponse(e.message); }
    }

    if (request.method === 'POST') {
        try {
            const recipe: any = await request.json();
            if (!recipe || typeof recipe.id !== 'string' || !recipe.id) return errorResponse("Missing ID", 400);

            const now = Date.now();
            recipe.updatedAt = now;
            delete recipe.deleted;

            const previous = await env.DB.prepare("SELECT family_id FROM recipes WHERE id = ?").bind(recipe.id).first();

            // The WHERE clause is the ownership check: another family's row is left alone and no row changes.
            const result = await env.DB.prepare(
                `INSERT INTO recipes (id, family_id, name, category, is_favorite, is_archived, share_to_family, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET family_id=excluded.family_id, name=excluded.name, category=excluded.category, is_favorite=excluded.is_favorite, is_archived=excluded.is_archived, share_to_family=excluded.share_to_family, data=excluded.data, updated_at=excluded.updated_at
                 WHERE ${RECIPE_WRITABLE_BY_FAMILY}`
            ).bind(recipe.id, session.familyId, recipe.name ?? '', recipe.category ?? null, recipe.favorite?1:0, recipe.archived?1:0, 1, JSON.stringify(recipe), now).run();

            if (!rowsChanged(result)) return idTakenResponse();

            // A deleted recipe's ID moved to another family: links to the old recipe must not open the new one.
            if (previous && previous.family_id !== session.familyId) {
                await env.DB.prepare("UPDATE recipe_share_links SET revoked_at = ? WHERE recipe_id = ? AND revoked_at IS NULL").bind(now, recipe.id).run();
            }
            // Links now show the family's version instead of the copy made while it was only on a device
            await env.DB.prepare("DELETE FROM shared_recipes WHERE id = ? AND family_id = ?").bind(recipe.id, session.familyId).run();
            return jsonResponse({ success: true, timestamp: now });
        } catch(e: any) { return errorResponse(e.message); }
    }

    if (request.method === 'DELETE') {
        const id = url.searchParams.get("id");
        if (!id) return errorResponse("Missing ID", 400);
        
        // Deleted "Image Deletion Logic" to prevent wiping out images shared by other recipes (content-addressed hashing makes them globally deduplicated).

        const now = Date.now();
        const tombstone = JSON.stringify({ id, deleted: true, updatedAt: now });
        
        try {
            const result = await env.DB.prepare(
                `INSERT INTO recipes (id, family_id, name, data, updated_at) VALUES (?, ?, 'Deleted', ?, ?)
                 ON CONFLICT(id) DO UPDATE SET name='Deleted', data=excluded.data, updated_at=excluded.updated_at
                 WHERE ${RECIPE_OWNED_BY_FAMILY}`
            ).bind(id, session.familyId, tombstone, now).run();

            if (!rowsChanged(result)) return errorResponse("Recipe not found", 404);

            // Cleanup old tombstones scoped to family
            const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
            ctx.waitUntil(
                env.DB.prepare("DELETE FROM recipes WHERE family_id = ? AND name = 'Deleted' AND updated_at < ?").bind(session.familyId, thirtyDaysAgo).run()
            );

            return jsonResponse({ success: true, timestamp: now });
        } catch(e: any) { return errorResponse(e.message); }
    }

    return errorResponse("Method Not Allowed", 405);
}

// 4. Plans
async function handlePlans(request: Request, env: Env) {
    await ensureSchema(env);
    const session = await getSession(request, env);
    if (!session) return errorResponse("Unauthorized", 401);

    const url = new URL(request.url);

    if (request.method === 'GET') {
        const { results } = await env.DB.prepare("SELECT data FROM meal_plans WHERE family_id = ?").bind(session.familyId).all();
        const plans = results.map((row: any) => JSON.parse(row.data));
        return jsonResponse(plans);
    }

    if (request.method === 'POST') {
        const plan: any = await request.json();
        if (!plan || typeof plan.id !== 'string' || !plan.id) return errorResponse("Missing ID", 400);

        // Plan IDs are "date_slot", so two families use the same ones. Rows are kept apart by a family prefix.
        const rowId = planRowId(session.familyId, plan.id);
        await env.DB.batch([
            // Older rows were saved without the prefix
            env.DB.prepare("DELETE FROM meal_plans WHERE id = ? AND family_id = ?").bind(plan.id, session.familyId),
            env.DB.prepare(
                `INSERT INTO meal_plans (id, family_id, date, slot, recipe_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET date=excluded.date, slot=excluded.slot, recipe_id=excluded.recipe_id, data=excluded.data, updated_at=excluded.updated_at
                 WHERE meal_plans.family_id = excluded.family_id`
            ).bind(rowId, session.familyId, plan.date ?? null, plan.slot ?? null, plan.recipeId ?? null, JSON.stringify(plan), Date.now())
        ]);
        return jsonResponse({ success: true });
    }

    if (request.method === 'DELETE') {
        const id = url.searchParams.get("id");
        if (!id) return errorResponse("Missing ID", 400);
        await env.DB.prepare("DELETE FROM meal_plans WHERE id IN (?, ?) AND family_id = ?").bind(id, planRowId(session.familyId, id), session.familyId).run();
        return jsonResponse({ success: true });
    }
    return errorResponse("Method Not Allowed", 405);
}

// 5. Restaurants
async function handleRestaurants(request: Request, env: Env) {
    await ensureSchema(env); // Ensure table exists
    const session = await getSession(request, env);
    if (!session) return errorResponse("Unauthorized", 401);

    const url = new URL(request.url);

    if (request.method === 'GET') {
        const { results } = await env.DB.prepare("SELECT data FROM restaurants WHERE family_id = ? ORDER BY updated_at DESC").bind(session.familyId).all();
        const list = results.map((row: any) => JSON.parse(row.data));
        return jsonResponse(list);
    }

    if (request.method === 'POST') {
        const r: any = await request.json();
        if (!r || typeof r.id !== 'string' || !r.id) return errorResponse("Missing ID", 400);
        const now = Date.now();
        r.updatedAt = now;
        const result = await env.DB.prepare(
            `INSERT INTO restaurants (id, family_id, name, cuisine_tags, stars, price, notes, go_to_order, last_visited_at, data, updated_at, created_at) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET 
             name=excluded.name, 
             cuisine_tags=excluded.cuisine_tags, 
             stars=excluded.stars, 
             price=excluded.price, 
             notes=excluded.notes, 
             go_to_order=excluded.go_to_order, 
             last_visited_at=excluded.last_visited_at, 
             data=excluded.data, 
             updated_at=excluded.updated_at
             WHERE restaurants.family_id = excluded.family_id`
        ).bind(r.id, session.familyId, r.name, JSON.stringify(r.cuisineTags||[]), r.stars||0, r.price||'', r.notes||'', r.goToOrder||'', r.lastVisitedAt||null, JSON.stringify(r), now, r.createdAt||now).run();
        if (!rowsChanged(result)) return idTakenResponse();
        return jsonResponse({ success: true });
    }

    if (request.method === 'DELETE') {
        const id = url.searchParams.get("id");
        if (!id) return errorResponse("Missing ID", 400);
        await env.DB.prepare("DELETE FROM restaurants WHERE id = ? AND family_id = ?").bind(id, session.familyId).run();
        return jsonResponse({ success: true });
    }
    return errorResponse("Method Not Allowed", 405);
}

// 6. Vote Sessions & Votes (joining and voting only take the code, starting takes a sign-in)
const VOTE_SESSION_LENGTH = 24 * 60 * 60 * 1000;

// Easy to read out loud: no letters that look or sound alike
function generateVoteCode(): string {
    const letters = 'ACDEFGHJKLMNPQRTUVWXYZ';
    return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => letters[n % letters.length]).join('');
}

async function getOpenVoteSession(env: Env, column: 'access_code' | 'id', value: string): Promise<any> {
    return env.DB.prepare(`SELECT * FROM vote_sessions WHERE ${column} = ? AND active = 1 AND created_at > ? ORDER BY created_at DESC`)
        .bind(value, Date.now() - VOTE_SESSION_LENGTH).first();
}

async function handleVoteSessions(request: Request, env: Env) {
    await ensureSchema(env);

    const url = new URL(request.url);

    if (request.method === 'GET') {
        const code = url.searchParams.get('code');
        if (!code) return errorResponse("Missing code", 400);

        const session = await getOpenVoteSession(env, 'access_code', code.toUpperCase());
        if (!session) return errorResponse("Session not found", 404);

        const { results } = await env.DB.prepare("SELECT * FROM votes WHERE session_id = ?").bind(session.id).all();
        
        return jsonResponse({
            session: { 
                id: session.id, 
                accessCode: session.access_code,
                createdAt: session.created_at, 
                active: session.active === 1,
                snapshot: session.data ? JSON.parse(session.data) : [] 
            },
            votes: results.map((r: any) => ({
                id: r.id, sessionId: r.session_id, restaurantId: r.restaurant_id, deviceId: r.device_id, voteValue: r.vote_value, createdAt: r.created_at
            }))
        });
    }

    if (request.method === 'POST') {
        const login = await getSession(request, env);
        if (!login && await tooManyTries(request, env, 'vote')) return tooManyTriesResponse();

        const body = await readJson(request);
        const restaurants = Array.isArray(body.restaurants) ? body.restaurants : [];
        const data = JSON.stringify(restaurants);
        if (isTooBigToStore(data)) return errorResponse("Too many places for one vote", 413);

        let code = generateVoteCode();
        while (await getOpenVoteSession(env, 'access_code', code)) code = generateVoteCode();

        const now = Date.now();
        const id = crypto.randomUUID();
        const hostKey = generateToken(); // Only the device that started the vote can end it
        await env.DB.prepare(
            "INSERT INTO vote_sessions (id, access_code, data, created_at, active, host_key) VALUES (?, ?, ?, ?, 1, ?)"
        ).bind(id, code, data, now, hostKey).run();
        
        return jsonResponse({ 
            id, 
            accessCode: code,
            createdAt: now, 
            active: true,
            snapshot: restaurants,
            hostKey
        });
    }
    
    // Deleting a session (closing it) deletes it from DB completely
    if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const hostKey = url.searchParams.get('hostKey');
        if (!id) return errorResponse("Missing session ID", 400);

        const session = await env.DB.prepare("SELECT host_key FROM vote_sessions WHERE id = ?").bind(id).first();
        if (!session) return jsonResponse({ success: true });
        if (!hostKey || session.host_key !== hostKey) return errorResponse("Only the person who started this vote can end it", 403);

        await env.DB.batch([
            env.DB.prepare("DELETE FROM votes WHERE session_id = ?").bind(id),
            env.DB.prepare("DELETE FROM vote_sessions WHERE id = ?").bind(id)
        ]);

        return jsonResponse({ success: true });
    }

    return errorResponse("Method Not Allowed", 405);
}

async function handleVotes(request: Request, env: Env) {
    await ensureSchema(env);
    // Public endpoint for voting

    if (request.method === 'POST') {
        const { sessionId, restaurantId, deviceId, voteValue } = await readJson(request);
        if (!isText(sessionId) || !isText(restaurantId) || !isText(deviceId) || ![-1, 0, 1].includes(voteValue)) return errorResponse("Invalid vote", 400);

        const session = await getOpenVoteSession(env, 'id', sessionId);
        if (!session) return errorResponse("This vote has ended", 404);
        const places = session.data ? JSON.parse(session.data) : [];
        if (!places.some((p: any) => p?.id === restaurantId)) return errorResponse("That place isn't part of this vote", 400);

        await env.DB.batch([
            env.DB.prepare("DELETE FROM votes WHERE session_id = ? AND restaurant_id = ? AND device_id = ?").bind(sessionId, restaurantId, deviceId),
            env.DB.prepare("INSERT INTO votes (id, session_id, restaurant_id, device_id, vote_value, created_at) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(crypto.randomUUID(), sessionId, restaurantId, deviceId, voteValue, Date.now())
        ]);
        return jsonResponse({ success: true });
    }
    return errorResponse("Method Not Allowed", 405);
}

// Helper: Determine Image MIME Type
function getImageMimeType(key: string, fileType?: string): string {
    if (fileType && fileType.startsWith('image/')) return fileType;
    const ext = key.split('.').pop()?.toLowerCase();
    if (ext === 'png') return 'image/png';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'svg') return 'image/svg+xml';
    return 'image/jpeg';
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Goes by the file's first bytes, because a file's name and type can claim anything
function detectImageType(bytes: Uint8Array): { mimeType: string, extension: string } | null {
    const startsWith = (offset: number, signature: number[]) => signature.every((b, i) => bytes[offset + i] === b);
    if (startsWith(0, [0xFF, 0xD8, 0xFF])) return { mimeType: 'image/jpeg', extension: 'jpg' };
    if (startsWith(0, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return { mimeType: 'image/png', extension: 'png' };
    if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) return { mimeType: 'image/webp', extension: 'webp' };
    return null;
}

// 7. Images (Dual R2 & D1 Storage with fallback resilience)
async function handleImages(request: Request, env: Env) {
    await ensureSchema(env);
    const url = new URL(request.url);

    if (request.method === 'GET') {
        const rawKey = url.searchParams.get('key') || url.pathname.replace(/^\/api\/images\/?/, '');
        if (!rawKey) return errorResponse('Missing image key', 400);

        // Sanitize key
        const key = decodeURIComponent(rawKey).trim().replace(/^\/+/, '').split('?')[0].split('#')[0];
        if (!key) return errorResponse('Invalid image key', 400);

        let body: any = null;
        let contentType = '';
        let etag = '';

        // 1. Try R2 if available
        if (env.IMAGES) {
            try {
                const object = await env.IMAGES.get(key);
                if (object) {
                    body = object.body;
                    etag = object.httpEtag;
                    contentType = object.httpMetadata?.contentType || '';
                }
            } catch (err) {
                console.warn("R2 image get warning:", err);
            }
        }

        // 2. Fallback to D1 database if not found in R2 or R2 unavailable
        if (!body && env.DB) {
            try {
                const row: any = await env.DB.prepare("SELECT content_type, data FROM images WHERE key = ?").bind(key).first();
                if (row && row.data) {
                    body = Array.isArray(row.data) ? new Uint8Array(row.data) : row.data; // D1 returns bytes as a list of numbers
                    contentType = row.content_type || '';
                    etag = `W/"d1-${key}"`;
                }
            } catch (err) {
                console.warn("D1 image fallback warning:", err);
            }
        }

        if (!body) {
            return errorResponse('Image not found', 404);
        }

        if (!contentType || contentType === 'application/octet-stream') {
            contentType = getImageMimeType(key);
        }

        const headers = new Headers();
        headers.set('Content-Type', contentType);
        // Older uploads weren't checked. These stop such a file from running as a page on this site.
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        if (!contentType.startsWith('image/')) headers.set('Content-Disposition', 'attachment');
        if (etag) headers.set('ETag', etag);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        Object.entries(corsHeaders).forEach(([k, v]) => headers.set(k, v));
        return new Response(body, { headers });
    }

    // POST /api/images/keep: a recipe with these photos now only lives on a device, so clean-up has to leave them
    if (request.method === 'POST' && url.pathname === '/api/images/keep') {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);
        const { keys } = await readJson(request);
        const list = Array.isArray(keys) ? keys.filter(key => isText(key)).slice(0, 50) : [];
        if (list.length > 0) {
            await env.DB.batch(list.map((key: string) => env.DB.prepare("UPDATE image_owners SET scope = 'device' WHERE key = ? AND family_id = ?").bind(key, session.familyId)));
        }
        return jsonResponse({ success: true });
    }

    if (request.method === 'POST') {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);

        const formData = await request.formData();
        const file = formData.get('file');
        if (!file || !(file instanceof File)) return errorResponse("No file uploaded", 400);
        if (file.size > MAX_IMAGE_BYTES) return errorResponse("That photo is too big. Photos can be up to 5 MB.", 413);

        try {
            const arrayBuffer = await file.arrayBuffer();
            const imageType = detectImageType(new Uint8Array(arrayBuffer.slice(0, 16)));
            if (!imageType) return errorResponse("Photos need to be JPEG, PNG or WebP", 415);

            const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashArray = Array.from(new Uint8Array(digest));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
            
            const { mimeType, extension } = imageType;
            const uniqueKey = `${hashHex}.${extension}`;

            // Store in R2 if available
            if (env.IMAGES) {
                try {
                    const existing = await env.IMAGES.head(uniqueKey);
                    if (!existing) {
                        await env.IMAGES.put(uniqueKey, arrayBuffer, { httpMetadata: { contentType: mimeType } });
                    }
                } catch (r2Err) {
                    console.warn("R2 image put warning:", r2Err);
                }
            }

            // Also persist in D1 images table for universal sync and backup
            if (env.DB) {
                try {
                    await env.DB.prepare(
                        "INSERT OR REPLACE INTO images (key, content_type, data, size, created_at) VALUES (?, ?, ?, ?, ?)"
                    ).bind(uniqueKey, mimeType, arrayBuffer, arrayBuffer.byteLength, Date.now()).run();
                } catch (d1Err) {
                    console.warn("D1 image store warning:", d1Err);
                }
            }

            // Without a clear word that it's for a family recipe, it counts as one a device may still use
            const scope = formData.get('scope') === 'family' ? 'family' : 'device';
            await env.DB.prepare(
                `INSERT INTO image_owners (key, family_id, scope, size, created_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(key, family_id) DO UPDATE SET scope = CASE WHEN excluded.scope = 'device' THEN 'device' ELSE image_owners.scope END, created_at = excluded.created_at`
            ).bind(uniqueKey, session.familyId, scope, arrayBuffer.byteLength, Date.now()).run();

            return jsonResponse({
                success: true,
                url: `/api/images?key=${uniqueKey}`,
                key: uniqueKey
            });
        } catch (e: any) {
            return errorResponse(`Upload failed: ${e.message}`, 500);
        }
    }
    return errorResponse("Method Not Allowed", 405);
}

// 8. Share (Public / Token based)
// D1 stores up to 2,000,000 bytes in a row
const isTooBigToStore = (data: string) => new TextEncoder().encode(data).length > 1_900_000;

// What someone outside the family gets to see: the recipe, without the family's own details
function toPublicRecipe(recipe: any) {
    const { familyId, tenantId, tenantIds, mergedIds, shareToFamily, favorite, archived, deleted, lastOpenedAt, lastCookedAt, ...shown } = recipe;
    return shown;
}

// The recipe behind a share link, or null if it was deleted
async function getLinkedRecipe(env: Env, recipeId: string, linkFamilyId: string | null): Promise<any> {
    const copy = await env.DB.prepare("SELECT data FROM shared_recipes WHERE id = ? AND family_id = ?").bind(recipeId, linkFamilyId ?? '').first();
    const row = copy || await env.DB.prepare("SELECT data FROM recipes WHERE id = ? AND name != 'Deleted'").bind(recipeId).first();
    if (!row) return null;
    const recipe = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    return recipe && !recipe.deleted ? toPublicRecipe(recipe) : null;
}

async function getRecipeByShareToken(env: Env, recipeId: string, token: string): Promise<any> {
    const share = await env.DB.prepare(
        "SELECT family_id FROM recipe_share_links WHERE token = ? AND recipe_id = ? AND revoked_at IS NULL"
    ).bind(token, recipeId).first();
    return share ? getLinkedRecipe(env, recipeId, share.family_id) : null;
}

// Links made in February 2026 only carry the recipe's ID. They work for recipes that somebody shared by link, and for nothing else.
async function getRecipeByIdOnly(env: Env, recipeId: string): Promise<any> {
    const share = await env.DB.prepare(
        "SELECT family_id FROM recipe_share_links WHERE recipe_id = ? AND revoked_at IS NULL ORDER BY created_at LIMIT 1"
    ).bind(recipeId).first();
    if (share) return getLinkedRecipe(env, recipeId, share.family_id);

    const isPublic = await env.DB.prepare("SELECT id FROM recipes WHERE id = ? AND family_id = 'public'").bind(recipeId).first();
    return isPublic ? getLinkedRecipe(env, recipeId, 'public') : null;
}

const recipeGoneResponse = () => errorResponse("This recipe isn't shared any more. It may have been deleted.", 404);

async function handleShare(request: Request, env: Env) {
    try {
        await ensureSchema(env);
        const url = new URL(request.url);

        // GET /api/share/recipe?recipeId=...&token=...
        if (url.pathname === '/api/share/recipe') {
            const recipeId = url.searchParams.get("recipeId");
            const token = url.searchParams.get("token");

            if (!recipeId || !token) {
                return errorResponse("Missing recipeId or token", 400);
            }

            const recipe = await getRecipeByShareToken(env, recipeId, token);
            return recipe ? jsonResponse(recipe) : recipeGoneResponse();
        }

        // GET /api/share?id=... (older links)
        if (url.pathname === '/api/share') {
            const id = url.searchParams.get("id");
            if (!id) return errorResponse("Missing ID", 400);

            const recipe = await getRecipeByIdOnly(env, id);
            return recipe ? jsonResponse(recipe) : recipeGoneResponse();
        }

        return errorResponse("Not Found", 404);
    } catch (e: any) {
        console.error("Share handler error:", e);
        return errorResponse(e.message || "Internal Server Error in Share Handler", 500);
    }
}

async function handleRecipeShare(request: Request, env: Env) {
    try {
        await ensureSchema(env);
        const url = new URL(request.url);
        // Path: /api/recipes/:id/share
        const recipeId = decodeURIComponent(url.pathname.split('/')[3] || ''); // "", "api", "recipes", "ID", "share" -> index 3

        if (!recipeId) return errorResponse("Missing Recipe ID", 400);
        if (request.method !== 'POST') return errorResponse("Method Not Allowed", 405);

        const session = await getSession(request, env);
        if (!session && await tooManyTries(request, env, 'share')) return tooManyTriesResponse();

        const now = Date.now();
        const owned = session && await env.DB.prepare(
            "SELECT id FROM recipes WHERE id = ? AND name != 'Deleted' AND share_to_family = 1 AND (family_id = ? OR (family_id IS NULL AND tenant_id = ?))"
        ).bind(recipeId, session.familyId, session.familyId).first();

        const { shareKey, ...recipe } = await readJson(request);
        // Without a sign-in, the link belongs to the device that made it. The device sends its own random key, so
        // it can update what it shared, and somebody who only has the link can't.
        const owner = session ? session.familyId : `device:${await hashPassword(isText(shareKey) ? shareKey : generateToken(), 'share')}`;

        if (!owned) {
            // A recipe that's only on this device: keep a copy for the link, apart from the family's recipes
            if (recipe.id !== recipeId) return errorResponse("Recipe not found", 404);
            const data = JSON.stringify(toPublicRecipe(recipe));
            if (isTooBigToStore(data)) return errorResponse("This recipe is too big to share as a link. Try Copy Text instead.", 413);
            await env.DB.prepare(
                "INSERT INTO shared_recipes (id, family_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id, family_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at"
            ).bind(recipeId, owner, data, now, now).run();
        }

        const existing = await env.DB.prepare(
            "SELECT token FROM recipe_share_links WHERE recipe_id = ? AND family_id = ? AND revoked_at IS NULL"
        ).bind(recipeId, owner).first();
        if (existing) return jsonResponse({ token: existing.token, recipeId });

        const token = generateToken();
        await env.DB.prepare(
            "INSERT INTO recipe_share_links (token, family_id, recipe_id, created_at) VALUES (?, ?, ?, ?)"
        ).bind(token, owner, recipeId, now).run();

        return jsonResponse({ token, recipeId });
    } catch (e: any) {
        console.error("handleRecipeShare error:", e);
        return errorResponse(e.message || String(e), 500);
    }
}

// 9. Family Links
async function handleFamilyLinks(request: Request, env: Env) {
    await ensureSchema(env);
    const url = new URL(request.url);

    // GET /api/family-links: links that still work. DELETE /api/family-links?token=...: cancel one.
    if (url.pathname === "/api/family-links" && (request.method === "GET" || request.method === "DELETE")) {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);

        if (request.method === "DELETE") {
            const token = url.searchParams.get("token");
            if (!token) return errorResponse("Missing token", 400);
            await env.DB.prepare("DELETE FROM family_links WHERE token = ? AND family_id = ?").bind(token, session.familyId).run();
            return jsonResponse({ success: true });
        }

        const { results } = await env.DB.prepare(
            "SELECT token, type, created_at, expires_at FROM family_links WHERE family_id = ? AND expires_at > ? ORDER BY created_at DESC"
        ).bind(session.familyId, Date.now()).all();
        return jsonResponse(results.map((l: any) => ({ token: l.token, type: l.type, createdAt: l.created_at, expiresAt: l.type === 'permanent' ? null : l.expires_at })));
    }

    // POST /api/family-links/generate (Auth required)
    if (request.method === "POST" && url.pathname === "/api/family-links/generate") {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);

        const body = await readJson(request);
        const type = body.type; // 'temporary', 'view', or 'permanent'
        if (type !== 'temporary' && type !== 'view' && type !== 'permanent') return errorResponse("Invalid type", 400);

        const token = generateToken();
        const now = Date.now();
        let expiresAt = now + 365 * 24 * 60 * 60 * 1000; // default 1 year for view
        if (type === 'temporary') expiresAt = now + 24 * 60 * 60 * 1000;
        if (type === 'permanent') expiresAt = now + 100 * 365 * 24 * 60 * 60 * 1000; // effectively never

        await env.DB.batch([
            env.DB.prepare("DELETE FROM family_links WHERE family_id = ? AND expires_at < ?").bind(session.familyId, now),
            env.DB.prepare(
                "INSERT INTO family_links (token, family_id, type, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
            ).bind(token, session.familyId, type, now, expiresAt)
        ]);

        return jsonResponse({ success: true, token, type, expiresAt });
    }

    // POST /api/family-links/join
    if (request.method === "POST" && url.pathname === "/api/family-links/join") {
        const { token } = await readJson(request);
        if (!isText(token)) return errorResponse("Missing token", 400);
        if (await tooManyTries(request, env, 'join')) return tooManyTriesResponse();

        const link = await env.DB.prepare("SELECT * FROM family_links WHERE token = ?").bind(token).first();
        if (!link) return errorResponse("This invite link was cancelled or isn't valid. Ask the family for a new one.", 404);
        if (link.expires_at < Date.now()) return errorResponse("This invite link has expired. Ask the family for a new one.", 403);
        if (link.type !== 'temporary' && link.type !== 'permanent') return errorResponse("Invalid link type", 400);

        const family = await env.DB.prepare("SELECT id, name FROM families WHERE id = ?").bind(link.family_id).first();
        if (!family) return errorResponse("Family not found", 404);

        // Issue token
        const deviceToken = await issueDeviceToken(env, family.id, false);

        return jsonResponse({ success: true, token: deviceToken, familyId: family.id, name: family.name });
    }

    // GET /api/family-links/view/:token
    if (request.method === "GET" && url.pathname.startsWith("/api/family-links/view/")) {
        const token = url.pathname.split('/').pop();
        if (!token) return errorResponse("Missing token", 400);

        const link = await env.DB.prepare("SELECT * FROM family_links WHERE token = ?").bind(token).first();
        if (!link) return errorResponse("Invalid link", 404);
        if (link.expires_at < Date.now()) return errorResponse("Link expired", 403);
        if (link.type !== 'view') return errorResponse("Invalid link type", 400);

        const family = await env.DB.prepare("SELECT id, name FROM families WHERE id = ?").bind(link.family_id).first();
        if (!family) return errorResponse("Family not found", 404);

        const { results } = await env.DB.prepare(
            "SELECT data FROM recipes WHERE is_archived = 0 AND share_to_family = 1 AND name != 'Deleted' AND (family_id = ? OR (family_id IS NULL AND tenant_id = ?))"
        ).bind(family.id, family.id).all();
        
        const recipes = results.map((row: any) => toPublicRecipe(JSON.parse(row.data)));
        
        return jsonResponse({ familyName: family.name, recipes });
    }

    return errorResponse("Not Found", 404);
}

// 10. The app's page, with a preview of the recipe when it's opened from a share link

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function getPreviewImage(image: unknown, origin: string): string | null {
    if (typeof image !== 'string') return null;
    const uploaded = image.match(/\/api\/images\?key=[a-zA-Z0-9._-]+/); // Also when it was saved with an older address
    if (uploaded) return origin + uploaded[0];
    if (/^\/samples\/[a-z-]+\.webp$/.test(image)) return origin + image;
    return /^https:\/\/\S+$/.test(image) ? image : null;
}

// Swaps the page's own title and preview tags (between the "preview" comments in index.html) for the recipe's
function addRecipePreview(html: string, recipe: any, url: URL): string {
    const title = escapeHtml(String(recipe.name || 'Recipe').slice(0, 120));
    const minutes = (Number(recipe.prepTime) || 0) + (Number(recipe.cookTime) || 0);
    const facts = [minutes > 0 ? `${minutes} minutes` : '', Number(recipe.servings) > 0 ? `serves ${Number(recipe.servings)}` : ''].filter(Boolean).join(', ');
    const description = escapeHtml((String(recipe.description || '').trim() || `A recipe on MyKitchen${facts ? `: ${facts}` : ''}.`).slice(0, 250));
    const image = getPreviewImage(recipe.image, url.origin);
    const tags = [
        `<title>${title} | MyKitchen</title>`,
        `<meta name="description" content="${description}" />`,
        `<meta name="robots" content="noindex" />`, // Only for people who have the link
        `<meta property="og:type" content="article" />`,
        `<meta property="og:site_name" content="MyKitchen" />`,
        `<meta property="og:title" content="${title}" />`,
        `<meta property="og:description" content="${description}" />`,
        `<meta property="og:image" content="${escapeHtml(image || `${url.origin}/og-image.jpg`)}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`
    ];
    return html.replace(/<!-- preview -->[\s\S]*?<!-- \/preview -->/, () => tags.join('\n    '));
}

async function handlePage(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const recipeId = url.searchParams.get('recipeId');
    if (request.method !== 'GET' || !recipeId) return env.ASSETS.fetch(request);

    try {
        await ensureSchema(env);
        const token = url.searchParams.get('share');
        const recipe = token ? await getRecipeByShareToken(env, recipeId, token) : await getRecipeByIdOnly(env, recipeId);
        if (recipe) {
            const page = await env.ASSETS.fetch(new Request(`${url.origin}/`));
            if (page.ok) {
                return new Response(addRecipePreview(await page.text(), recipe, url), {
                    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }
                });
            }
        }
    } catch (e) {
        console.warn("No preview for this link:", e); // The app itself still opens
    }
    return env.ASSETS.fetch(request);
}

// 11. AI: importing recipes, reading fridge photos, tidying the shopping list and answering questions

const NO_AI_KEY = "AI isn't switched on for this site yet. Add your own Gemini key in Settings, under AI Assistant, to use it now.";

const isMedia = (data: unknown, mimeType: unknown): boolean => isText(data, Infinity) && isText(mimeType) && /^(image|video|audio)\//.test(mimeType as string);

// Turns the answer for an uploaded clip or pasted text into what the app expects
function toImportedRecipe(answer: any) {
    const missingDetails = (Array.isArray(answer.missingDetails) ? answer.missingDetails : [answer.missingDetails]).filter((detail: unknown) => isText(detail, 1000));
    const found = answer.recipe;
    if (!answer.hasRecipe || !found) {
        return {
            hasRecipe: false, recipe: null, confidence: "none", missingDetails,
            evidenceSummary: answer.evidenceSummary || "",
            rejectionReason: answer.rejectionReason || "No cooking recipe was found in this file."
        };
    }
    const now = Date.now();
    return {
        hasRecipe: true,
        confidence: answer.confidence || "medium",
        evidenceSummary: answer.evidenceSummary || "",
        missingDetails,
        recipe: {
            name: found.name || "Imported recipe",
            description: found.description || "",
            prepTime: Number(found.prepTime) || 0,
            cookTime: Number(found.cookTime) || 0,
            servings: Number(found.servings) || 4,
            yieldUnit: found.yieldUnit || "servings",
            category: found.categories?.[0] || found.category || "Entrees",
            tags: found.tags || ["Imported"],
            ingredients: (found.ingredients || []).map((ing: any, i: number) => ({
                id: `ing-${now}-${i}`,
                amount: parseAmount(ing.amount ?? ing.quantity),
                unit: /^(unit|none|n\/a|null)$/i.test(ing.unit || '') ? '' : String(ing.unit || '').trim(),
                item: String(ing.item || ing.name || ing.original || ing).trim(),
                original: ing.original
            })),
            instructions: (found.instructions || []).map((step: any, i: number) => ({ id: `ins-${now}-${i}`, step: i + 1, text: String(step.text || step) })),
            cookware: found.cookware || [],
            storageNotes: found.storageNotes || ""
        }
    };
}

async function handleAI(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;

    if (path === '/api/ai/status') {
        return jsonResponse({
            status: "ok",
            hasPreinstalledKey: Boolean(env.GEMINI_API_KEY),
            recommendedProvider: "gemini",
            supportedProviders: ["gemini", "openai", "claude"],
            defaultModel: GEMINI_MODELS[0]
        });
    }
    if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);

    // The person's own key for the service they picked in Settings, or else the site's
    const picked = request.headers.get('x-ai-provider');
    const ownKeys = { gemini: request.headers.get('x-gemini-api-key'), openai: request.headers.get('x-openai-api-key'), claude: request.headers.get('x-claude-api-key') };
    const provider: Provider = picked === 'openai' && (ownKeys.openai || env.OPENAI_API_KEY) ? 'openai' : picked === 'claude' && ownKeys.claude ? 'claude' : 'gemini';
    const apiKey = ownKeys[provider] || (provider === 'gemini' ? env.GEMINI_API_KEY : provider === 'openai' ? env.OPENAI_API_KEY : '');

    const body = await readJson(request);
    // Links have their own import, which can read most recipe websites without a key
    if (path === '/api/ai/video-recipe' && body.url && !body.mediaBase64) return await importLink(request, env, body.url);

    if (!apiKey) return errorResponse(NO_AI_KEY, 503);
    if (!ownKeys[provider] && await tooManyTries(request, env, 'ai')) return tooManyTriesResponse();
    const ask = (system: string, prompt: string, media?: Media) => askAI(provider, apiKey, system, prompt, media);

    try {
        // A clip, a photo or pasted text
        if (path === '/api/ai/video-recipe') {
            const { mediaBase64, mimeType, textContent } = body;
            const media = isMedia(mediaBase64, mimeType) ? { mimeType, data: mediaBase64 } : undefined;
            if (!media && !isText(textContent, 100000)) return errorResponse("Add a clip, a photo or the recipe's text", 400);
            const prompt = `Extract the complete recipe from this ${media ? media.mimeType.split('/')[0] : 'text'}. Keep the language it is in.
${isText(textContent, 100000) ? `Caption or transcript:\n${textContent}` : ''}
Return JSON: { "hasRecipe": boolean, "rejectionReason": string, "confidence": "high" | "medium" | "low" | "none", "evidenceSummary": string, "missingDetails": string[],
"recipe": { "name": string, "description": string, "prepTime": integer minutes, "cookTime": integer minutes, "servings": integer, "yieldUnit": string, "categories": string[], "tags": string[],
"ingredients": [{ "amount": number, "unit": string, "item": string, "original": string }], "instructions": [{ "step": integer, "text": string }], "cookware": string[], "storageNotes": string } }`;
            return jsonResponse(toImportedRecipe(await ask(RECIPE_AGENT_RULES_TEXT, prompt, media)));
        }

        if (path === '/api/ai/scan-fridge') {
            const { imageBase64 } = body;
            const mimeType = body.mimeType || 'image/jpeg';
            if (!isMedia(imageBase64, mimeType)) return errorResponse("Missing image", 400);
            const prompt = `Identify all visible food items, produce, proteins, dairy, condiments, and pantry ingredients in this photo. Return JSON: { "detectedIngredients": string[], "suggestions": string[] }`;
            const answer = await ask("You identify ingredients from kitchen photos.", prompt, { mimeType, data: imageBase64 });
            return jsonResponse({ detectedIngredients: answer.detectedIngredients || [], suggestions: answer.suggestions || [] });
        }

        if (path === '/api/ai/normalize-ingredients') {
            const items = Array.isArray(body.items) ? body.items : [];
            if (items.length === 0) return jsonResponse({ normalizedItems: [], mergedCount: 0 });
            const prompt = `Clean and standardize this grocery shopping list. Combine items that are identical or overlapping. Do NOT merge distinct items (e.g. egg yolks vs whole eggs, chicken breasts vs chicken thighs).
Items: ${JSON.stringify(items.map((item: any) => ({ text: item.text, isChecked: item.isChecked })))}
Return JSON: { "items": [{ "text": string, "isChecked": boolean, "category": string }], "mergedCount": number }`;
            const answer = await ask("You are a grocery shopping list normalizer.", prompt);
            return jsonResponse({ normalizedItems: answer.items || items, mergedCount: answer.mergedCount || 0 });
        }

        if (path === '/api/ai/suggest-meals') {
            const { availableIngredients, existingRecipeNames } = body;
            const prompt = `A user asks: "What can I realistically cook tonight?"
Available ingredients: ${(availableIngredients || []).join(", ") || "Standard pantry staples"}
Saved recipes: ${(existingRecipeNames || []).join(", ") || "None"}
Generate 3-4 realistic dinner suggestions prioritizing the available ingredients.
Return JSON: { "suggestions": [{ "title": string, "description": string, "estimatedMinutes": number, "ingredientsUsed": string[], "missingIngredients": string[], "matchPercentage": number }] }`;
            const answer = await ask("You are a creative home chef.", prompt);
            return jsonResponse({ suggestions: answer.suggestions || [] });
        }

        if (path === '/api/ai/chef-chat') {
            const prompt = `Recipe Context: ${JSON.stringify(body.context || {})}. User Question: ${body.prompt}. Reply in 2-3 concise sentences. Return JSON: { "reply": string }`;
            const answer = await ask("You are a culinary assistant.", prompt);
            return jsonResponse({ reply: typeof answer === 'string' ? answer : answer.reply || answer.text || JSON.stringify(answer) });
        }
    } catch (e: any) {
        console.error("AI request failed:", path, e?.message || e);
        return errorResponse(e?.message || "The AI couldn't do that. Try again.", 502);
    }

    return errorResponse("AI endpoint not found", 404);
}

// A recipe from a YouTube, Instagram, TikTok or recipe website link
async function importLink(request: Request, env: Env, link: unknown): Promise<Response> {
    if (!isText(link, 2000)) return errorResponse("Missing 'url' parameter in request body", 400);
    const ownKey = request.headers.get('x-gemini-api-key');
    const apiKey = ownKey || env.GEMINI_API_KEY;
    if (!ownKey && await tooManyTries(request, env, 'ai')) return tooManyTriesResponse();

    try {
        const { socialImportService } = await import("./server/social/SocialImportService");
        const provider = socialImportService.getProvider(link);
        if (!provider) return errorResponse("That link isn't a web address the app can read.", 400);
        // Most recipe websites come with the recipe as data, so they work without a key
        if (!apiKey && provider.platform !== 'web') return errorResponse(NO_AI_KEY, 503);
        return jsonResponse(await socialImportService.importSocialUrl(link, { env, apiKey }));
    } catch (e: any) {
        console.error("Link import failed:", e?.message || e);
        return errorResponse(e?.message || "Failed to import this recipe", 502);
    }
}

// --- Main Router ---

export default {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        try {
            const url = new URL(request.url);

            if (request.method === "OPTIONS") {
                return new Response(null, { headers: corsHeaders });
            }

            // The app's page. Cloudflare serves every other file itself (see "assets" in wrangler.json).
            if (url.pathname === '/' && env.ASSETS) return await handlePage(request, env);

            // Health check route
            if (url.pathname === '/api/health' || url.pathname === '/health') {
                return jsonResponse({
                    status: "ok",
                    service: "MyKitchen API",
                    db: !!env.DB,
                    timestamp: Date.now()
                });
            }

            // AI Routes
            if (url.pathname === '/api/import/social') {
                return request.method === 'POST' ? await importLink(request, env, (await readJson(request)).url) : errorResponse("Method not allowed", 405);
            }
            if (url.pathname.startsWith('/api/ai')) return await handleAI(request, env);

            // New Routes
            if (url.pathname.startsWith('/api/auth')) return await handleAuth(request, env, ctx);
            if (url.pathname.startsWith('/api/admin')) return await handleAdmin(request, env, ctx);
            
            // Share Routes
            if (url.pathname.startsWith('/api/share')) return await handleShare(request, env);
            if (url.pathname.match(/^\/api\/recipes\/[^\/]+\/share$/)) return await handleRecipeShare(request, env);
            if (url.pathname.startsWith('/api/family-links')) return await handleFamilyLinks(request, env);

            // Updated Routes (now use token-based session)
            if (url.pathname.startsWith('/api/recipes')) return await handleRecipes(request, env, ctx);
            // Shopping list removed
            if (url.pathname.startsWith('/api/plans')) return await handlePlans(request, env);
            if (url.pathname.startsWith('/api/restaurants')) return await handleRestaurants(request, env);
            if (url.pathname.startsWith('/api/vote_sessions')) return await handleVoteSessions(request, env);
            if (url.pathname.startsWith('/api/votes')) return await handleVotes(request, env);
            if (url.pathname.startsWith('/api/images')) return await handleImages(request, env);

            return new Response("Not Found", { status: 404, headers: corsHeaders });
        } catch (e: any) {
            const errorMsg = (e && e.message) || String(e);
            console.error("Top-level worker error:", errorMsg, e.stack);
            return errorResponse(`Worker Error: ${errorMsg}`, 500);
        }
    }
}
