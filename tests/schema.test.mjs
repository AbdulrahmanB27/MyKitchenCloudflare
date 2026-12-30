import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { globSync, readFileSync } from 'node:fs';
import { createServer, sampleRecipe } from './helpers/server.mjs';

const columns = (query) => Object.fromEntries(query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .map(({ name }) => [name, query(`PRAGMA table_info(${name})`).map(c => c.name).sort()]));

test('schema.sql describes the tables the server makes', async () => {
    const server = await createServer();
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync('migrations/schema.sql', 'utf8'));
    assert.deepEqual(columns((q) => db.prepare(q).all()), columns((q) => server.sql(q)));
});

test('no migration can erase data', async () => {
    const server = await createServer();
    const family = await server.register('alpha');
    await server.call('/api/recipes', { method: 'POST', token: family.token, body: sampleRecipe() });
    for (const file of globSync('migrations/*.sql')) {
        const sql = readFileSync(file, 'utf8');
        assert.doesNotMatch(sql, /\b(DROP|DELETE|TRUNCATE)\b/i, file);
        server.env.DB.sqlite.exec(sql);
    }
    assert.equal((await server.call('/api/recipes', { token: family.token })).data.length, 1);
});
