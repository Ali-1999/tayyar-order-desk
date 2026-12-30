// Background queue kept in the database, so nothing is lost if the app restarts mid-way.
import { now } from './util.mjs';
const MAX_TRIES = 5;
export async function addJob(db, kind, payload, { key = null, delay = 0 } = {}) {
  const r = await db.prepare('INSERT INTO jobs(key,kind,payload,run_at,at) VALUES(?,?,?,?,?) ON CONFLICT(key) DO NOTHING RETURNING id').bind(key, kind, JSON.stringify(payload), new Date(Date.now() + delay).toISOString(), now()).first();
  return r?.id ?? null; // null: this key was already taken
}
export async function runJobs(env, handlers, only = null, at = new Date()) {
  const stuck = new Date(at.getTime() - 3 * 60000).toISOString(); // a copy of the app that stopped mid-job
  const due = only ? only.map(id => ({ id }))
    : (await env.DB.prepare("SELECT id FROM jobs WHERE (state='wait' AND run_at<=?) OR (state='run' AND run_at<=?) ORDER BY id LIMIT 8").bind(at.toISOString(), stuck).all()).results;
  let done = 0;
  for (const { id } of due) {
    const j = await env.DB.prepare("UPDATE jobs SET state='run',tries=tries+1,run_at=? WHERE id=? AND ((state='wait' AND run_at<=?) OR (state='run' AND run_at<=?)) RETURNING *").bind(at.toISOString(), id, at.toISOString(), stuck).first();
    if (!j) continue; // another copy took it
    const h = handlers[j.kind], p = JSON.parse(j.payload);
    try {
      await h.run(env, p, j);
      await env.DB.prepare("UPDATE jobs SET state='done',payload='{}',error=NULL WHERE id=?").bind(id).run(); done++;
    } catch (e) {
      console.error(j.kind, e);
      const dead = j.tries >= MAX_TRIES, next = new Date(at.getTime() + 60000 * 2 ** (j.tries - 1)).toISOString();
      await env.DB.prepare('UPDATE jobs SET state=?,run_at=?,error=? WHERE id=?').bind(dead ? 'dead' : 'wait', next, String(e.message).slice(0, 300), id).run();
      if (dead) await h.dead?.(env, p, String(e.message));
    }
  }
  return done;
}
