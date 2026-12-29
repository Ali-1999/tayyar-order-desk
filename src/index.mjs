import { context, digits, validPhone, hmac, same, now } from './util.mjs';
import { parseInbound } from './whatsapp.mjs';
import { customerMessage } from './customer.mjs';
import { staffMessage, escalate, deliveryFailed, pollPayments, confirmOnline } from './orders.mjs';
import { api, json, Bad } from './api.mjs';
import { mark } from './checks.mjs';

export async function inbound(t, phone, name, msg) {
  await t.db.prepare("INSERT INTO messages(tenant_id,phone,dir,payload,at) VALUES(?,?,'in',?,?)").bind(t.tid, phone, JSON.stringify(msg), now()).run();
  const staff = await t.db.prepare('SELECT * FROM staff WHERE tenant_id=? AND phone=?').bind(t.tid, phone).first();
  return staff ? staffMessage(t, staff, msg) : customerMessage(t, phone, name, msg);
}

async function webhook(req, env) {
  if (req.method === 'GET') {
    const q = new URL(req.url).searchParams;
    if (!env.WHATSAPP_VERIFY_TOKEN || q.get('hub.mode') !== 'subscribe' || q.get('hub.verify_token') !== env.WHATSAPP_VERIFY_TOKEN) return new Response('Forbidden', { status: 403 });
    await mark(env.DB, 'hook_verified_at');
    return new Response(q.get('hub.challenge') || '');
  }
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const raw = await req.text();
  if (!env.WHATSAPP_APP_SECRET || !same(req.headers.get('x-hub-signature-256') || '', 'sha256=' + await hmac(raw, env.WHATSAPP_APP_SECRET))) {
    if (req.headers.has('x-hub-signature-256')) await mark(env.DB, 'hook_refused_at');
    return new Response('Unauthorized', { status: 401 });
  }
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Invalid JSON', { status: 400 }); }
  await mark(env.DB, 'hook_at');
  for (const e of body.entry || []) for (const c of e.changes || []) {
    // The receiving number decides which restaurant this belongs to.
    const row = await env.DB.prepare('SELECT id FROM tenants WHERE wa_phone_id=? AND active=1').bind(String(c.value?.metadata?.phone_number_id || '')).first();
    if (!row) { const id = String(c.value?.metadata?.phone_number_id || ''); if (/^\d{5,30}$/.test(id)) await mark(env.DB, 'unknown_id', id); continue; }
    const t = await context(env, row.id);
    for (const st of c.value.statuses || []) if (st.status === 'failed' && st.id) await deliveryFailed(t, st.id, `Not delivered: ${st.errors?.[0]?.title || 'unknown reason'} (${st.errors?.[0]?.code || '-'})`);
    for (const m of c.value.messages || []) {
      const phone = digits(m.from);
      if (!m.id || !validPhone(phone)) continue;
      const seen = await env.DB.prepare('INSERT OR IGNORE INTO webhook_events(event_id,at) VALUES(?,?)').bind(m.id, now()).run();
      if (seen.meta.changes !== 1) continue;
      try {
        await inbound(t, phone, c.value.contacts?.find(x => x.wa_id === m.from)?.profile?.name || '', parseInbound(m));
      } catch (err) {
        console.error(err);
        await env.DB.prepare('DELETE FROM webhook_events WHERE event_id=?').bind(m.id).run(); // let Meta retry it
        return new Response('Retry', { status: 500 });
      }
    }
  }
  return new Response('OK');
}

export async function tidy(env, days = 90) {
  const before = n => new Date(Date.now() - n * 864e5).toISOString();
  await env.DB.prepare('DELETE FROM messages WHERE at<?').bind(before(days)).run();
  await env.DB.prepare('DELETE FROM webhook_events WHERE at<?').bind(before(7)).run();
  await env.DB.prepare('DELETE FROM login_attempts WHERE reset_at<?').bind(now()).run();
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    try {
      if (path === '/health') return json({ ok: true });
      if (path === '/webhook/whatsapp') return await webhook(req, env);
      const pay = /^\/pay\/moyasar\/(\d+)$/.exec(path);
      if (pay && req.method === 'POST') {
        const o = await env.DB.prepare("SELECT * FROM orders WHERE id=? AND paid=0 AND pay_ref<>''").bind(Number(pay[1])).first();
        if (o) await confirmOnline(await context(env, o.tenant_id), o);
        return new Response('OK');
      }
      if (path.startsWith('/api/')) return await api(req, env, path.slice(5));
    } catch (e) {
      if (e instanceof Bad) return json({ error: e.message }, 400);
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(c, env, ctx) {
    ctx.waitUntil((async () => {
      await mark(env.DB, 'cron_at');
      await escalate(env);
      await pollPayments(env);
      if (new Date(c.scheduledTime).getUTCMinutes() === 0) await tidy(env, Number(env.KEEP_MESSAGES_DAYS) || 90);
    })());
  }
};
