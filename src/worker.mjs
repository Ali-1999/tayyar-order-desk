// Cloudflare entry point: prepares the database and Argon2 the first time it runs.
import first from '../migrations/0001_init.sql';
import second from '../migrations/0002_reliability.sql';
import argon2WASM from './vendor/argon2/argon2.wasm';
import blake2bWASM from './vendor/argon2/blake2b.wasm';
import { setWASMModules } from './vendor/argon2/index.mjs';
import app from './index.mjs';
setWASMModules({ argon2WASM, blake2bWASM });

const statements = sql => sql.replace(/--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean);
const has = (db, table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
let ready;
const prepare = db => ready ??= (async () => {
  if (await has(db, 'jobs')) return;
  const sql = [];
  if (!await has(db, 'webhook_events')) sql.push(...statements(first));
  else if (!await db.prepare("SELECT 1 FROM pragma_table_info('tenants') WHERE name='demo'").first()) sql.push('ALTER TABLE tenants ADD COLUMN demo INTEGER NOT NULL DEFAULT 0');
  sql.push(...statements(second));
  // A batch is all or nothing. If another copy got there first, its tables are the ones we want.
  try { await db.batch(sql.map(s => db.prepare(s))); } catch (e) { if (!await has(db, 'jobs')) throw e; }
})().catch(e => { ready = undefined; throw e; });
export default {
  async fetch(req, env, ctx) {
    try { await prepare(env.DB); } catch (e) { console.error(e); return new Response('Database is not ready', { status: 503 }); }
    return app.fetch(req, env, ctx);
  },
  async scheduled(c, env, ctx) { await prepare(env.DB); return app.scheduled(c, env, ctx); }
};
