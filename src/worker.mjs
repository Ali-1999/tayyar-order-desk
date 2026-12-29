// Cloudflare entry point: creates the tables the first time it runs.
import schema from '../migrations/0001_init.sql';
import app from './index.mjs';
let ready;
const prepare = db => ready ??= (async () => {
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='webhook_events'").first()) {
    if (!await db.prepare("SELECT 1 FROM pragma_table_info('tenants') WHERE name='demo'").first()) await db.prepare('ALTER TABLE tenants ADD COLUMN demo INTEGER NOT NULL DEFAULT 0').run();
    return;
  }
  await db.batch(schema.replace(/--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
})().catch(e => { ready = undefined; throw e; });
export default {
  async fetch(req, env, ctx) {
    try { await prepare(env.DB); } catch (e) { console.error(e); return new Response('Database is not ready', { status: 503 }); }
    return app.fetch(req, env, ctx);
  },
  async scheduled(c, env, ctx) { await prepare(env.DB); return app.scheduled(c, env, ctx); }
};
