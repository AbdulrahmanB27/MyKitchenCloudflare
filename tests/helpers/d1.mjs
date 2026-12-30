// A small stand-in for Cloudflare D1 and R2, so the Worker can run in plain Node tests.
import { DatabaseSync } from 'node:sqlite';

function toSqlite(value) {
    if (value === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return value;
}

// D1 hands BLOB columns back as plain arrays of numbers
function fromSqlite(row) {
    if (!row) return null;
    const out = {};
    for (const [key, value] of Object.entries(row)) out[key] = value instanceof Uint8Array ? Array.from(value) : value;
    return out;
}

class Statement {
    constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
    bind(...params) { return new Statement(this.db, this.sql, params.map(toSqlite)); }
    exec() {
        const stmt = this.db.prepare(this.sql);
        if (/^\s*(select|with|pragma)/i.test(this.sql)) {
            return { success: true, results: stmt.all(...this.params).map(fromSqlite), meta: { changes: 0 } };
        }
        const info = stmt.run(...this.params);
        return { success: true, results: [], meta: { changes: Number(info.changes) } };
    }
    async run() { return this.exec(); }
    async all() { return this.exec(); }
    async first(column) {
        const row = this.exec().results[0] ?? null;
        return row && column ? row[column] : row;
    }
}

export function createD1() {
    const sqlite = new DatabaseSync(':memory:');
    return {
        sqlite,
        prepare: (sql) => new Statement(sqlite, sql),
        async batch(statements) {
            sqlite.exec('BEGIN');
            try {
                const results = statements.map((s) => s.exec());
                sqlite.exec('COMMIT');
                return results;
            } catch (e) {
                sqlite.exec('ROLLBACK');
                throw e;
            }
        }
    };
}

export function createR2() {
    const objects = new Map();
    return {
        objects,
        async get(key) {
            const o = objects.get(key);
            return o ? { body: o.body, httpEtag: `"${key}"`, httpMetadata: o.httpMetadata } : null;
        },
        async head(key) { return objects.has(key) ? { key } : null; },
        async put(key, body, options = {}) { objects.set(key, { body: new Uint8Array(body), httpMetadata: options.httpMetadata }); },
        async delete(key) { objects.delete(key); },
        async list() { return { objects: [...objects.keys()].map((key) => ({ key })) }; }
    };
}
