import { now } from './util.mjs';
// Counts this try in the database, shared by every copy of the app; true when over the limit.
export async function limited(env, key, max, minutes = 15) {
  const reset = new Date(Date.now() + minutes * 60000).toISOString(), t = now();
  const r = await env.DB.prepare('INSERT INTO login_attempts(key,n,reset_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET n=CASE WHEN reset_at<? THEN 1 ELSE n+1 END, reset_at=CASE WHEN reset_at<? THEN excluded.reset_at ELSE reset_at END RETURNING n').bind(key, reset, t, t).first();
  return r.n > max;
}
// Cheap memory counter for ordinary dashboard traffic.
const hits = new Map();
export function tooFast(key, max = 300) {
  const slot = Math.floor(Date.now() / 60000), h = hits.get(key);
  if (hits.size > 5000) hits.clear();
  if (!h || h.slot !== slot) { hits.set(key, { slot, n: 1 }); return false; }
  return ++h.n > max;
}
