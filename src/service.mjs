// Calls to other companies' servers: always with a time limit, and paused for a minute after repeated failures.
import { now } from './util.mjs';
const LIMIT = 5, PAUSE = 60000;
export class Transient extends Error {} // worth trying again later

const known = new WeakMap();
async function circuit(env, name) {
  let m = known.get(env.DB); if (!m) known.set(env.DB, m = new Map());
  const hit = m.get(name);
  if (hit && hit.at > Date.now() - 3000) return hit;
  const row = await env.DB.prepare('SELECT fails,open_until FROM circuits WHERE name=?').bind(name).first();
  const c = { fails: row?.fails || 0, open: row?.open_until || '', at: Date.now() };
  m.set(name, c); return c;
}
async function failed(env, name) {
  known.get(env.DB)?.delete(name);
  const until = new Date(Date.now() + PAUSE).toISOString();
  await env.DB.prepare("INSERT INTO circuits(name,fails) VALUES(?1,1) ON CONFLICT(name) DO UPDATE SET fails=fails+1, open_until=CASE WHEN fails+1>=?2 THEN ?3 ELSE open_until END").bind(name, LIMIT, until).run();
}
export async function callService(env, name, url, options = {}, ms = 8000) {
  const c = await circuit(env, name);
  if (c.open > now()) throw new Transient(`${name} is paused after repeated failures`);
  let res;
  try { res = await fetch(url, { ...options, signal: AbortSignal.timeout(ms) }); }
  catch (e) { await failed(env, name); throw new Transient(e.name === 'TimeoutError' ? `${name} took too long to answer` : `${name} could not be reached`); }
  if (res.status >= 500 || res.status === 429) { await failed(env, name); throw new Transient(`${name} HTTP ${res.status}`); }
  if (c.fails) { known.get(env.DB)?.delete(name); await env.DB.prepare('DELETE FROM circuits WHERE name=?').bind(name).run(); }
  return res;
}
