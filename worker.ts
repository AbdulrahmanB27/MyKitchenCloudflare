
interface Env {
  DB: any;
  IMAGES: any;
  TURNSTILE_SECRET: string;
  ASSETS: any;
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

function generateSalt(): string {
    return crypto.randomUUID();
}

function generateToken(): string {
    return crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
}

// --- Auth Middleware ---

async function getSession(request: Request, env: Env): Promise<{ familyId: string } | null> {
    const auth = request.headers.get('Authorization');
    if (!auth || !auth.startsWith('Bearer ')) return null;
    
    const token = auth.split(' ')[1];
    
    // Check DB for token
    try {
        const result = await env.DB.prepare("SELECT family_id FROM device_tokens WHERE token = ?").bind(token).first();
        if (result) {
            // Asynchronously update last_used_at timestamp to keep session active
            env.DB.prepare("UPDATE device_tokens SET last_used_at = ? WHERE token = ?").bind(Date.now(), token).run().catch(() => {});
            return { familyId: result.family_id };
        }
    } catch (e) {
        console.error("Session lookup failed", e);
    }
    return null;
}

// --- Schema Initialization & Migration ---
let schemaInitialized = false;
async function ensureSchema(env: Env) {
    if (schemaInitialized) return;
    try {
        if (!env.DB) {
            console.error("DB binding missing from env");
            return;
        }

        // 1. Create tables if they don't exist
        await env.DB.batch([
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
            env.DB.prepare(`CREATE TABLE IF NOT EXISTS social_recipe_cache (source_key TEXT PRIMARY KEY, platform TEXT NOT NULL, source_id TEXT NOT NULL, source_url TEXT NOT NULL, title TEXT, creator TEXT, recipe_json TEXT NOT NULL, extraction_method TEXT, model TEXT, extractor_version INTEGER DEFAULT 1, confidence REAL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`),
            env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_social_cache_platform ON social_recipe_cache(platform)`)
        ]);

        const migrations = [
            "ALTER TABLE recipes ADD COLUMN family_id TEXT",
            "ALTER TABLE recipes ADD COLUMN tenant_id TEXT DEFAULT 'global'",
            "ALTER TABLE meal_plans ADD COLUMN family_id TEXT",
            "ALTER TABLE restaurants ADD COLUMN family_id TEXT"
        ];

        for (const query of migrations) {
            try {
                await env.DB.prepare(query).run();
            } catch (e: any) {
                // Ignore "duplicate column name" error (SQLITE_ERROR code 1 or text matching)
                const errorMsg = (e && e.message) || "";
                if (!errorMsg.includes("duplicate column name")) {
                    console.error(`Migration failed (${query}):`, errorMsg);
                }
            }
        }
        schemaInitialized = true;
    } catch (e: any) {
        console.error("Schema init failed", (e && e.message) || e);
    }
}

// --- Handlers ---

// 1. Auth & Admin Handlers
async function handleAuth(request: Request, env: Env) {
    await ensureSchema(env); // Ensure schema on auth too, to create families table
    const url = new URL(request.url);
    const path = url.pathname.replace('/api/auth', ''); // /login, /register

    if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
    
    const body: any = await request.json();

    // REGISTER
    if (path === '/register') {
        const { familyName, password, adminPassword } = body;
        if (!familyName || !password || !adminPassword) return errorResponse("Missing fields", 400);

        try {
            // Check for existing family name (case-insensitive)
            const exists = await env.DB.prepare("SELECT id FROM families WHERE lower(name) = lower(?)").bind(familyName).first();
            if (exists) return errorResponse("Family name already exists", 409);

            const salt = generateSalt();
            const pwHash = await hashPassword(password, salt);
            const adminHash = await hashPassword(adminPassword, salt);
            const familyId = crypto.randomUUID();
            const now = Date.now();

            await env.DB.prepare(
                "INSERT INTO families (id, name, password_hash, admin_password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)"
            ).bind(familyId, familyName, pwHash, adminHash, salt, now).run();

            // Auto-login: Issue token
            const token = generateToken();
            await env.DB.prepare("INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?, ?, ?, ?)").bind(token, familyId, now, now).run();

            return jsonResponse({ success: true, token, familyId, name: familyName, isAdmin: true });
        } catch (e: any) {
            return errorResponse(e.message);
        }
    }

    // LOGIN
    if (path === '/login') {
        const { familyName, password } = body;
        if (!familyName || !password) return errorResponse("Missing credentials", 400);

        try {
            // Case-insensitive lookup for login convenience
            const family = await env.DB.prepare("SELECT * FROM families WHERE lower(name) = lower(?)").bind(familyName).first();
            if (!family) return errorResponse("Family not found", 404);

            let isAdmin = false;
            let isValid = false;

            // 1. Check if it's the access password
            const hash = await hashPassword(password, family.salt);
            if (hash === family.password_hash) {
                isValid = true;
            } else {
                // 1b. Check legacy PBKDF2 access password
                const legacyHash = await hashPasswordPBKDF2(password, family.salt);
                if (legacyHash === family.password_hash) {
                    isValid = true;
                    // Migrate
                    const newHash = await hashPassword(password, family.salt);
                    await env.DB.prepare("UPDATE families SET password_hash = ? WHERE id = ?").bind(newHash, family.id).run();
                }
            }

            // 2. Check if it's the admin password
            if (!isValid) {
                if (hash === family.admin_password_hash) {
                    isValid = true;
                    isAdmin = true;
                } else {
                    // 2b. Check legacy PBKDF2 admin password
                    const legacyHash = await hashPasswordPBKDF2(password, family.salt);
                    if (legacyHash === family.admin_password_hash) {
                        isValid = true;
                        isAdmin = true;
                        // Migrate
                        const newAdminHash = await hashPassword(password, family.salt);
                        await env.DB.prepare("UPDATE families SET admin_password_hash = ? WHERE id = ?").bind(newAdminHash, family.id).run();
                    }
                }
            }

            if (!isValid) return errorResponse("Incorrect password", 401);

            // Issue token
            const token = generateToken();
            const now = Date.now();
            await env.DB.prepare("INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?, ?, ?, ?)").bind(token, family.id, now, now).run();

            return jsonResponse({ success: true, token, familyId: family.id, name: family.name, isAdmin });
        } catch (e: any) {
            return errorResponse(e.message);
        }
    }

    return errorResponse("Not Found", 404);
}

// Admin Actions
async function handleAdmin(request: Request, env: Env) {
    const session = await getSession(request, env);
    if (!session) return errorResponse("Unauthorized", 401);

    const body: any = await request.json();
    const { action, adminPassword } = body; // action: 'update_password' | 'delete_family' | 'rename_family'

    try {
        // Verify Admin Password
        const family = await env.DB.prepare("SELECT * FROM families WHERE id = ?").bind(session.familyId).first();
        if (!family) return errorResponse("Family not found", 404);

        let adminHashCheck = await hashPassword(adminPassword, family.salt);
        if (adminHashCheck !== family.admin_password_hash) {
            adminHashCheck = await hashPasswordPBKDF2(adminPassword, family.salt);
            if (adminHashCheck !== family.admin_password_hash) {
                return errorResponse("Invalid Admin Password", 403);
            }
        }

        if (action === 'verify') {
            return jsonResponse({ success: true });
        }

        if (action === 'delete_family') {
            await env.DB.batch([
                env.DB.prepare("DELETE FROM families WHERE id = ?").bind(session.familyId),
                env.DB.prepare("DELETE FROM device_tokens WHERE family_id = ?").bind(session.familyId),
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

            let newPwHash = family.password_hash;
            let newAdminHash = family.admin_password_hash;

            if (newFamilyPassword) newPwHash = await hashPassword(newFamilyPassword, family.salt);
            if (newAdminPassword) newAdminHash = await hashPassword(newAdminPassword, family.salt);

            await env.DB.prepare("UPDATE families SET password_hash = ?, admin_password_hash = ? WHERE id = ?")
                .bind(newPwHash, newAdminHash, session.familyId).run();
            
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
            // Find all active recipes
            const { results: recipeRows } = await env.DB.prepare(
                "SELECT data FROM recipes WHERE name != 'Deleted'"
            ).all();

            const activeKeys = new Set<string>();
            for (const row of recipeRows) {
                try {
                    const data = typeof (row as any).data === 'string' ? JSON.parse((row as any).data) : (row as any).data;
                    if (data?.image) {
                        const m = data.image.match(/key=([a-zA-Z0-9._-]+)/);
                        if (m) activeKeys.add(m[1]);
                        else if (/^[a-f0-9]{32,64}\.[a-z0-9]+$/i.test(data.image)) activeKeys.add(data.image);
                    }
                    if (Array.isArray(data?.instructions)) {
                        for (const step of data.instructions) {
                            if (step?.image) {
                                const m = step.image.match(/key=([a-zA-Z0-9._-]+)/);
                                if (m) activeKeys.add(m[1]);
                                else if (/^[a-f0-9]{32,64}\.[a-z0-9]+$/i.test(step.image)) activeKeys.add(step.image);
                            }
                        }
                    }
                } catch (e) {}
            }

            const { results: d1Images } = await env.DB.prepare("SELECT key, size, created_at FROM images").all();
            const storedD1Keys = new Set<string>((d1Images || []).map((r: any) => String(r.key)));

            const orphanedKeys: string[] = [];
            for (const key of storedD1Keys) {
                if (!activeKeys.has(key)) {
                    orphanedKeys.push(key);
                }
            }

            return jsonResponse({
                success: true,
                totalImages: storedD1Keys.size,
                activeRecipesWithImages: activeKeys.size,
                orphanedCount: orphanedKeys.length,
                orphanedKeys: orphanedKeys.slice(0, 100)
            });
        }

        if (action === 'cleanup_images') {
            // Find all active recipes
            const { results: recipeRows } = await env.DB.prepare(
                "SELECT data FROM recipes WHERE name != 'Deleted'"
            ).all();

            const activeKeys = new Set<string>();
            for (const row of recipeRows) {
                try {
                    const data = typeof (row as any).data === 'string' ? JSON.parse((row as any).data) : (row as any).data;
                    if (data?.image) {
                        const m = data.image.match(/key=([a-zA-Z0-9._-]+)/);
                        if (m) activeKeys.add(m[1]);
                        else if (/^[a-f0-9]{32,64}\.[a-z0-9]+$/i.test(data.image)) activeKeys.add(data.image);
                    }
                    if (Array.isArray(data?.instructions)) {
                        for (const step of data.instructions) {
                            if (step?.image) {
                                const m = step.image.match(/key=([a-zA-Z0-9._-]+)/);
                                if (m) activeKeys.add(m[1]);
                                else if (/^[a-f0-9]{32,64}\.[a-z0-9]+$/i.test(step.image)) activeKeys.add(step.image);
                            }
                        }
                    }
                } catch (e) {}
            }

            const { results: d1Images } = await env.DB.prepare("SELECT key FROM images").all();
            let deletedCount = 0;

            for (const img of (d1Images || [])) {
                const key = (img as any).key;
                if (!activeKeys.has(key)) {
                    await env.DB.prepare("DELETE FROM images WHERE key = ?").bind(key).run();
                    if (env.IMAGES) {
                        try { await env.IMAGES.delete(key); } catch (e) {}
                    }
                    deletedCount++;
                }
            }

            // Also check R2 if available and listable
            if (env.IMAGES && typeof (env.IMAGES as any).list === 'function') {
                try {
                    const listed = await (env.IMAGES as any).list({ limit: 500 });
                    if (listed && Array.isArray(listed.objects)) {
                        for (const obj of listed.objects) {
                            if (!activeKeys.has(obj.key)) {
                                await env.IMAGES.delete(obj.key);
                                deletedCount++;
                            }
                        }
                    }
                } catch (e) {}
            }

            // Also clean up old tombstones
            try {
                await env.DB.prepare("DELETE FROM recipes WHERE name = 'Deleted'").run();
            } catch (e) {}

            return jsonResponse({ success: true, deletedCount });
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
            const now = Date.now();
            recipe.updatedAt = now;
            delete recipe.deleted;
            
            await env.DB.prepare(
                "INSERT INTO recipes (id, family_id, name, category, is_favorite, is_archived, share_to_family, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET family_id=excluded.family_id, name=excluded.name, category=excluded.category, is_favorite=excluded.is_favorite, is_archived=excluded.is_archived, share_to_family=excluded.share_to_family, data=excluded.data, updated_at=excluded.updated_at"
            ).bind(recipe.id, session.familyId, recipe.name, recipe.category, recipe.favorite?1:0, recipe.archived?1:0, 1, JSON.stringify(recipe), now).run();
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
            await env.DB.prepare(
                "INSERT INTO recipes (id, family_id, name, data, updated_at) VALUES (?, ?, 'Deleted', ?, ?) ON CONFLICT(id) DO UPDATE SET name='Deleted', data=excluded.data, updated_at=excluded.updated_at"
            ).bind(id, session.familyId, tombstone, now).run();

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
        await env.DB.prepare(
            "INSERT INTO meal_plans (id, family_id, date, slot, recipe_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at"
        ).bind(plan.id, session.familyId, plan.date, plan.slot, plan.recipeId, JSON.stringify(plan), Date.now()).run();
        return jsonResponse({ success: true });
    }

    if (request.method === 'DELETE') {
        const id = url.searchParams.get("id");
        if (!id) return errorResponse("Missing ID", 400);
        await env.DB.prepare("DELETE FROM meal_plans WHERE id = ? AND family_id = ?").bind(id, session.familyId).run();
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
        const now = Date.now();
        r.updatedAt = now;
        await env.DB.prepare(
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
             updated_at=excluded.updated_at`
        ).bind(r.id, session.familyId, r.name, JSON.stringify(r.cuisineTags||[]), r.stars||0, r.price||'', r.notes||'', r.goToOrder||'', r.lastVisitedAt||null, JSON.stringify(r), now, r.createdAt||now).run();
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

// 6. Vote Sessions & Votes (Public / Code based)
async function handleVoteSessions(request: Request, env: Env) {
    await ensureSchema(env);
    // No auth check for public voting functionality

    const url = new URL(request.url);

    if (request.method === 'GET') {
        const code = url.searchParams.get('code');
        if (!code) return errorResponse("Missing code", 400);

        const session = await env.DB.prepare("SELECT * FROM vote_sessions WHERE access_code = ? AND active = 1").bind(code.toUpperCase()).first();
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
        const body: any = await request.json();
        const now = Date.now();
        const id = crypto.randomUUID();
        // Generate 4-char alpha code
        const code = Math.random().toString(36).substring(2, 6).toUpperCase().replace(/[0-9O]/g, 'X'); // Simple cleanup
        
        // Use provided restaurants snapshot or empty
        const restaurantData = body.restaurants || [];

        await env.DB.prepare(
            "INSERT INTO vote_sessions (id, access_code, data, created_at, active) VALUES (?, ?, ?, ?, 1)"
        ).bind(id, code, JSON.stringify(restaurantData), now).run();
        
        return jsonResponse({ 
            id, 
            accessCode: code,
            createdAt: now, 
            active: true,
            snapshot: restaurantData 
        });
    }
    
    // Deleting a session (closing it) deletes it from DB completely
    if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) return errorResponse("Missing session ID", 400);

        await env.DB.prepare("DELETE FROM votes WHERE session_id = ?").bind(id).run();
        await env.DB.prepare("DELETE FROM vote_sessions WHERE id = ?").bind(id).run();

        return jsonResponse({ success: true });
    }

    return errorResponse("Method Not Allowed", 405);
}

async function handleVotes(request: Request, env: Env) {
    await ensureSchema(env);
    // Public endpoint for voting

    if (request.method === 'POST') {
        const body: any = await request.json();
        const now = Date.now();
        const id = crypto.randomUUID();
        
        await env.DB.prepare("DELETE FROM votes WHERE session_id = ? AND restaurant_id = ? AND device_id = ?").bind(body.sessionId, body.restaurantId, body.deviceId).run();
        await env.DB.prepare("INSERT INTO votes (id, session_id, restaurant_id, device_id, vote_value, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(id, body.sessionId, body.restaurantId, body.deviceId, body.voteValue, now).run();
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
                    body = row.data;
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
        if (etag) headers.set('ETag', etag);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        Object.entries(corsHeaders).forEach(([k, v]) => headers.set(k, v));
        return new Response(body, { headers });
    }

    if (request.method === 'POST') {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);

        const formData = await request.formData();
        const file = formData.get('file');
        if (!file || !(file instanceof File)) return errorResponse("No file uploaded", 400);

        try {
            const arrayBuffer = await file.arrayBuffer();
            const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashArray = Array.from(new Uint8Array(digest));
            const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
            
            let extension = file.name.split('.').pop()?.toLowerCase();
            if (!extension || extension === file.name || extension === 'blob') {
                extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
            }
            const uniqueKey = `${hashHex}.${extension}`;
            const mimeType = getImageMimeType(uniqueKey, file.type);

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

            // 1. Validate token
            const share = await env.DB.prepare(
                "SELECT * FROM recipe_share_links WHERE token = ? AND recipe_id = ? AND revoked_at IS NULL"
            ).bind(token, recipeId).first();

            if (!share) {
                return errorResponse("Invalid or revoked share link", 404);
            }

            // 2. Fetch recipe
            const recipe = await env.DB.prepare(
                "SELECT data FROM recipes WHERE id = ?"
            ).bind(recipeId).first();

            if (!recipe) {
                return errorResponse("Recipe not found", 404);
            }

            const recipeData = typeof recipe.data === 'string' ? JSON.parse(recipe.data) : recipe.data;
            return jsonResponse(recipeData);
        }

        // GET /api/share?id=... (Legacy/Public ID)
        if (url.pathname === '/api/share') {
            const id = url.searchParams.get("id");
            if (!id) return errorResponse("Missing ID", 400);

            const result = await env.DB.prepare("SELECT data FROM recipes WHERE id = ?").bind(id).first();
            if (!result) return errorResponse("Recipe not found", 404);

            const data = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
            return jsonResponse(data);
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
        const parts = url.pathname.split('/');
        const recipeId = parts[3]; // "", "api", "recipes", "ID", "share" -> index 3

        if (!recipeId) return errorResponse("Missing Recipe ID", 400);

        if (request.method === 'POST') {
            // Auth optional
            const session = await getSession(request, env);
            const familyId = session ? session.familyId : 'public';

            // 1. Verify recipe exists
            let recipe = await env.DB.prepare("SELECT id FROM recipes WHERE id = ?").bind(recipeId).first();
            
            if (!recipe) {
                // Try to read body to see if client sent recipe data
                try {
                    const body: any = await request.json();
                    if (body && body.id === recipeId) {
                        const now = Date.now();
                        // Insert recipe into DB so it can be shared
                        await env.DB.prepare(
                          "INSERT INTO recipes (id, family_id, name, category, is_favorite, is_archived, share_to_family, tenant_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at"
                        ).bind(
                          body.id, 
                          familyId === 'public' ? 'public' : familyId, // Use 'public' or actual familyId
                          body.name, 
                          body.category, 
                          0, // is_favorite
                          0, // is_archived
                          0, // share_to_family
                          'global',
                          JSON.stringify(body), 
                          now
                        ).run();
                        
                        recipe = { id: recipeId };
                    }
                } catch (e) {
                    // Ignore body parse errors or empty body
                }
            }
            
            if (!recipe) {
                return errorResponse("Recipe not found", 404);
            }

            // 2. Check if share link already exists
            const existing = await env.DB.prepare(
                "SELECT token FROM recipe_share_links WHERE recipe_id = ? AND revoked_at IS NULL"
            ).bind(recipeId).first();

            if (existing) {
                return jsonResponse({ token: existing.token, recipeId });
            }

            // 3. Generate new token
            const token = generateToken(); // Use existing helper
            const now = Date.now();

            await env.DB.prepare(
                "INSERT INTO recipe_share_links (token, family_id, recipe_id, created_at) VALUES (?, ?, ?, ?)"
            ).bind(token, familyId, recipeId, now).run();

            return jsonResponse({ token, recipeId });
        }

        return errorResponse("Method Not Allowed", 405);
    } catch (e: any) {
        console.error("handleRecipeShare error:", e);
        return errorResponse(e.message || String(e), 500);
    }
}

// 9. Family Links
async function handleFamilyLinks(request: Request, env: Env) {
    await ensureSchema(env);
    const url = new URL(request.url);

    // POST /api/family-links/generate (Auth required)
    if (request.method === "POST" && url.pathname === "/api/family-links/generate") {
        const session = await getSession(request, env);
        if (!session) return errorResponse("Unauthorized", 401);

        const body: any = await request.json();
        const type = body.type; // 'temporary', 'view', or 'permanent'
        if (type !== 'temporary' && type !== 'view' && type !== 'permanent') return errorResponse("Invalid type", 400);

        const token = generateToken();
        const now = Date.now();
        let expiresAt = now + 365 * 24 * 60 * 60 * 1000; // default 1 year for view
        if (type === 'temporary') expiresAt = now + 24 * 60 * 60 * 1000;
        if (type === 'permanent') expiresAt = now + 100 * 365 * 24 * 60 * 60 * 1000; // effectively never

        await env.DB.prepare(
            "INSERT INTO family_links (token, family_id, type, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(token, session.familyId, type, now, expiresAt).run();

        return new Response(JSON.stringify({ success: true, token, type, expiresAt }), { headers: corsHeaders });
    }

    // POST /api/family-links/join
    if (request.method === "POST" && url.pathname === "/api/family-links/join") {
        const body: any = await request.json();
        const token = body.token;
        if (!token) return errorResponse("Missing token", 400);

        const link = await env.DB.prepare("SELECT * FROM family_links WHERE token = ?").bind(token).first();
        if (!link) return errorResponse("Invalid link", 404);
        if (link.expires_at < Date.now()) return errorResponse("Link expired", 403);
        if (link.type !== 'temporary' && link.type !== 'permanent') return errorResponse("Invalid link type", 400);

        const family = await env.DB.prepare("SELECT id, name FROM families WHERE id = ?").bind(link.family_id).first();
        if (!family) return errorResponse("Family not found", 404);

        // Issue token
        const deviceToken = generateToken();
        await env.DB.prepare(
            "INSERT INTO device_tokens (token, family_id, created_at, last_used_at) VALUES (?, ?, ?, ?)"
        ).bind(deviceToken, family.id, Date.now(), Date.now()).run();

        return new Response(JSON.stringify({ success: true, token: deviceToken, familyId: family.id, name: family.name }), { headers: corsHeaders });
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

        const query = "SELECT data FROM recipes WHERE is_archived = 0 AND share_to_family = 1 AND (family_id = ? OR tenant_id = ? OR data LIKE ?)";
        const params: any[] = [family.id, family.id, `%"${family.id}"%`];

        const { results } = await env.DB.prepare(query).bind(...params).all();
        
        const recipes = results.map((row: any) => JSON.parse(row.data));
        
        return new Response(JSON.stringify({ familyName: family.name, recipes }), { headers: corsHeaders });
    }

    return errorResponse("Not Found", 404);
}

// --- AI Handlers ---

const WORKER_DEFAULT_GEMINI_KEY = "";

async function callGeminiWorker(apiKey: string, promptText: string, inlineData?: { mimeType: string; data: string }) {
    const models = ["gemini-3-flash-preview", "gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.8-flash"];
    const parts: any[] = [];
    if (inlineData) {
        parts.push({ inlineData: { mimeType: inlineData.mimeType, data: inlineData.data } });
    }
    parts.push({ text: promptText });

    let lastError: any = null;
    for (const model of models) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contents: [{ parts }],
                    generationConfig: {
                        responseMimeType: "application/json"
                    }
                })
            });
            if (!res.ok) {
                const errText = await res.text();
                throw new Error(`Gemini status ${res.status}: ${errText}`);
            }
            const data: any = await res.json();
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
            if (!text) throw new Error("Empty candidate from Gemini");
            return JSON.parse(text);
        } catch (e: any) {
            lastError = e;
        }
    }
    throw lastError;
}

async function handleAI(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
        return new Response(null, { headers: corsHeaders });
    }

    if (path === '/api/ai/status') {
        return jsonResponse({
            status: "ok",
            hasPreinstalledKey: true,
            recommendedProvider: "gemini",
            supportedProviders: ["gemini", "openai", "claude"],
            defaultModel: "gemini-3.1-flash-lite"
        });
    }

    if (request.method !== "POST") {
        return errorResponse("Method Not Allowed", 405);
    }

    const geminiKey = request.headers.get('x-gemini-api-key') || env.GEMINI_API_KEY || WORKER_DEFAULT_GEMINI_KEY;
    const openaiKey = request.headers.get('x-openai-api-key') || env.OPENAI_API_KEY || '';
    const provider = request.headers.get('x-ai-provider') || 'gemini';

    let body: any = {};
    try {
        body = await request.json();
    } catch {
        body = {};
    }

    // 1. Social Video / Website URL / Uploaded Media to Recipe
    if (path === '/api/ai/video-recipe') {
        try {
            const { url: videoUrl, mediaBase64, mimeType, textContent } = body;
            if (videoUrl && typeof videoUrl === "string" && !mediaBase64) {
                try {
                    const { socialImportService } = await import("./server/social/SocialImportService");
                    const instagramCookie = request.headers.get("x-instagram-cookie") || body.instagramCookie || undefined;
                    const result = await socialImportService.importSocialUrl(videoUrl, { env, apiKey: geminiKey, instagramCookie });
                    return jsonResponse(result);
                } catch (socialErr: any) {
                    console.warn("Worker socialImportService fallback:", socialErr?.message || socialErr);
                }
            }

            let externalContext = "";
            let detectedSource = "Social Media";

            if (videoUrl && typeof videoUrl === "string") {
                const lower = videoUrl.toLowerCase();
                if (lower.includes("instagram.com")) {
                    detectedSource = "Instagram";
                    try {
                        const oembed = await fetch(`https://api.instagram.com/oembed/?url=${encodeURIComponent(videoUrl)}`, {
                            headers: { 'User-Agent': 'Mozilla/5.0' },
                            signal: AbortSignal.timeout(3500)
                        });
                        if (oembed.ok) {
                            const data: any = await oembed.json();
                            externalContext += `\nPost Title: ${data.title || ''}\nAuthor: ${data.author_name || ''}`;
                        }
                    } catch {}
                } else if (lower.includes("tiktok.com")) {
                    detectedSource = "TikTok";
                    try {
                        const oembed = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(videoUrl)}`, {
                            signal: AbortSignal.timeout(3500)
                        });
                        if (oembed.ok) {
                            const data: any = await oembed.json();
                            externalContext += `\nCaption: ${data.title || ''}\nAuthor: ${data.author_name || ''}`;
                        }
                    } catch {}
                } else if (lower.includes("youtube.com") || lower.includes("youtu.be")) {
                    detectedSource = "YouTube";
                    try {
                        const oembed = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`, {
                            signal: AbortSignal.timeout(3500)
                        });
                        if (oembed.ok) {
                            const data: any = await oembed.json();
                            externalContext += `\nVideo Title: ${data.title || ''}\nChannel: ${data.author_name || ''}`;
                        }
                    } catch {}
                } else {
                    detectedSource = "Web Recipe";
                }
            }

            const promptText = `
You are an expert culinary specialist.
Extract a complete, delicious, structured recipe from this video/photo/caption/transcript or link content.

Input Info:
Source Type: ${detectedSource}
Original URL: ${videoUrl || 'None'}
${externalContext ? `Extracted Metadata:\n${externalContext}` : ''}
${textContent ? `User Provided Caption / Transcript:\n${textContent}` : ''}

Output format:
Return JSON with fields:
name (string), description (string), prepTime (integer), cookTime (integer), servings (integer), yieldUnit (string), categories (array of strings), tags (array of strings),
ingredients (array of {amount, unit, item, original}), instructions (array of {step, text}), cookware (array of strings), storageNotes (string).
`;

            let parsed: any;
            if (provider === 'openai' && openaiKey) {
                const res = await fetch("https://api.openai.com/v1/chat/completions", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${openaiKey}` },
                    body: JSON.stringify({
                        model: "gpt-4o-mini",
                        messages: [
                            { role: "system", content: "You extract structured JSON recipes." },
                            { role: "user", content: promptText }
                        ],
                        response_format: { type: "json_object" }
                    })
                });
                const data: any = await res.json();
                parsed = JSON.parse(data.choices?.[0]?.message?.content || "{}");
            } else {
                const inlineData = (mediaBase64 && mimeType) ? { mimeType, data: mediaBase64 } : undefined;
                parsed = await callGeminiWorker(geminiKey, promptText, inlineData);
            }

            const recipe = {
                name: parsed.name || "Imported Recipe",
                description: parsed.description || "",
                prepTime: Number(parsed.prepTime) || 15,
                cookTime: Number(parsed.cookTime) || 20,
                servings: Number(parsed.servings) || 4,
                yieldUnit: parsed.yieldUnit || "servings",
                category: (parsed.categories?.[0] || parsed.category || "Entrees") as any,
                categories: parsed.categories || ["Entrees"],
                tags: parsed.tags || ["Imported"],
                ingredients: (parsed.ingredients || []).map((ing: any, idx: number) => {
                    const itemText = String(ing.item || ing.name || (typeof ing === "string" ? ing : "Ingredient")).trim();
                    const rawQty = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
                    const numQty = typeof rawQty === "number" && !Number.isNaN(rawQty) ? rawQty : Number(rawQty) || 0;
                    const rawUnit = String(ing.unit || "").trim();
                    const cleanUnit = rawUnit.toLowerCase() === "unit" || rawUnit.toLowerCase() === "none" ? "" : rawUnit;
                    return {
                        id: `ing-${Date.now()}-${idx}`,
                        amount: numQty,
                        quantity: numQty,
                        unit: cleanUnit,
                        item: itemText,
                        name: itemText,
                        original: ing.original || `${numQty > 0 ? numQty : ""} ${cleanUnit} ${itemText}`.replace(/\s+/g, " ").trim(),
                    };
                }),
                instructions: (parsed.instructions || []).map((ins: any, idx: number) => ({
                    id: `ins-${Date.now()}-${idx}`,
                    step: ins.step || idx + 1,
                    text: ins.text || (typeof ins === "string" ? ins : ""),
                })),
                cookware: parsed.cookware || [],
                storageNotes: parsed.storageNotes || "",
                source: videoUrl ? { name: detectedSource, url: videoUrl } : undefined,
            };

            return jsonResponse({
                hasRecipe: true,
                recipe,
                detectedSource,
                sourceUrl: videoUrl,
                confidence: "high"
            });
        } catch (err: any) {
            console.error("Worker Video Recipe Error:", err);
            return errorResponse(err.message || "Failed to extract recipe", 500);
        }
    }

    // 2. Fridge Scan
    if (path === '/api/ai/scan-fridge') {
        try {
            const { imageBase64, mimeType } = body;
            if (!imageBase64) return errorResponse("Missing image", 400);

            const prompt = `Identify visible edible ingredients, produce, and condiments. Return JSON with { "detectedIngredients": string[], "suggestions": string[] }`;
            const parsed = await callGeminiWorker(geminiKey, prompt, { mimeType: mimeType || 'image/jpeg', data: imageBase64 });
            return jsonResponse(parsed);
        } catch (err: any) {
            return errorResponse(err.message || "Failed to scan fridge", 500);
        }
    }

    // 3. Normalize Ingredients
    if (path === '/api/ai/normalize-ingredients') {
        try {
            const { items } = body;
            const prompt = `Standardize this grocery list. Merge duplicates. Return JSON: { "items": [{ "text": string, "isChecked": boolean, "category": string }], "mergedCount": number }.\nItems: ${JSON.stringify(items || [])}`;
            const parsed = await callGeminiWorker(geminiKey, prompt);
            return jsonResponse({
                normalizedItems: parsed.items || items || [],
                mergedCount: parsed.mergedCount || 0
            });
        } catch (err: any) {
            return errorResponse(err.message || "Failed to normalize", 500);
        }
    }

    // 4. Suggest Meals
    if (path === '/api/ai/suggest-meals') {
        try {
            const { availableIngredients, existingRecipeNames } = body;
            const prompt = `Generate 3-4 dinner suggestions prioritizing: ${(availableIngredients || []).join(', ')}. Return JSON: { "suggestions": [{ "title": string, "description": string, "estimatedMinutes": number, "ingredientsUsed": string[], "missingIngredients": string[], "matchPercentage": number }] }`;
            const parsed = await callGeminiWorker(geminiKey, prompt);
            return jsonResponse(parsed);
        } catch (err: any) {
            return errorResponse(err.message || "Failed to suggest meals", 500);
        }
    }

    // 5. Chef Chat
    if (path === '/api/ai/chef-chat') {
        try {
            const { prompt, context } = body;
            const fullPrompt = `You are a culinary assistant. Recipe Context: ${JSON.stringify(context || {})}. User Question: ${prompt}. Reply in 2-3 concise sentences.`;
            const res = await callGeminiWorker(geminiKey, fullPrompt);
            const reply = typeof res === 'string' ? res : (res.reply || res.text || JSON.stringify(res));
            return jsonResponse({ reply });
        } catch (err: any) {
            return errorResponse(err.message || "Chat failed", 500);
        }
    }

    return errorResponse("AI endpoint not found", 404);
}

// Social Import & Debug Handlers
async function handleSocialImport(request: Request, env: Env) {
    if (request.method !== 'POST') return errorResponse("Method not allowed", 405);
    try {
        const body: any = await request.json();
        const { url, instagramCookie: bodyCookie } = body || {};
        if (!url || typeof url !== 'string') {
            return errorResponse("Missing 'url' parameter in request body", 400);
        }
        const { socialImportService } = await import("./server/social/SocialImportService");
        const apiKey =
            request.headers.get("x-gemini-api-key") ||
            env.GEMINI_API_KEY ||
            (typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY || process.env?.GOOGLE_API_KEY || process.env?.API_KEY : undefined);
        const instagramCookie =
            request.headers.get("x-instagram-cookie") || bodyCookie || undefined;
        const result = await socialImportService.importSocialUrl(url, { env, apiKey, instagramCookie });
        return jsonResponse(result);
    } catch (err: any) {
        console.error("handleSocialImport error:", err);
        return errorResponse(err.message || "Failed to import social recipe", 500);
    }
}

async function handleDebugGeminiYoutube(request: Request, env: Env) {
    if (request.method !== 'POST') return errorResponse("Method not allowed", 405);
    try {
        const body: any = await request.json();
        const { url } = body || {};
        if (!url || typeof url !== 'string') {
            return errorResponse("Missing 'url' parameter in request body", 400);
        }
        const { handleDebugGeminiYoutube: execDebug } = await import("./server/social/debugEndpoint");
        const apiKey = env.GEMINI_API_KEY || (typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : undefined);
        const debugResult = await execDebug(url, apiKey);
        return jsonResponse(debugResult);
    } catch (err: any) {
        console.error("handleDebugGeminiYoutube error:", err);
        return errorResponse(err.message || "Failed to execute debug test", 500);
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

            // Health check route
            if (url.pathname === '/api/health' || url.pathname === '/health') {
                return jsonResponse({
                    status: "ok",
                    service: "MyKitchen API",
                    db: !!env.DB,
                    timestamp: Date.now()
                });
            }

            // Social Import & Debug Routes
            if (url.pathname === '/api/import/social' || url.pathname.startsWith('/api/import/')) {
                return await handleSocialImport(request, env);
            }
            if (url.pathname === '/api/debug/gemini-youtube') {
                return await handleDebugGeminiYoutube(request, env);
            }

            // AI Routes
            if (url.pathname.startsWith('/api/ai')) return await handleAI(request, env);

            // New Routes
            if (url.pathname.startsWith('/api/auth')) return await handleAuth(request, env);
            if (url.pathname.startsWith('/api/admin')) return await handleAdmin(request, env);
            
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

            // Default fallback for SPA (Single Page Application)
            // If the URL doesn't match an API route and we are in a worker that serves assets,
            // we should let Cloudflare handle it or serve index.html if it's a browser request.
            if (env.ASSETS) {
                // If it's not an API request, return index.html for SPA routing
                const indexUrl = new URL(url);
                indexUrl.pathname = '/index.html';
                const indexReq = new Request(indexUrl, request);
                try {
                    return await env.ASSETS.fetch(indexReq);
                } catch (assetErr) {
                    // Fallback to 404 if asset fetching fails
                    return new Response("Not Found", { status: 404, headers: corsHeaders });
                }
            }

            return new Response("Not Found", { status: 404, headers: corsHeaders });
        } catch (e: any) {
            const errorMsg = (e && e.message) || String(e);
            console.error("Top-level worker error:", errorMsg, e.stack);
            return errorResponse(`Worker Error: ${errorMsg}`, 500);
        }
    }
}
