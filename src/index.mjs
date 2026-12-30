import { context, quickContext, digits, validPhone, hmac, same, now } from './util.mjs';
import { parseInbound, resend } from './whatsapp.mjs';
import { customerMessage } from './customer.mjs';
import { staffMessage, escalate, deliveryFailed, pollPayments, confirmOnline, getOrder, hurry } from './orders.mjs';
import { addJob, runJobs } from './jobs.mjs';
import { createInvoice } from './pay.mjs';
import { send } from './whatsapp.mjs';
import { tr } from './i18n.mjs';
import { limited } from './limit.mjs';
import { BUILD } from './build.mjs';
import { api, json, Bad } from './api.mjs';
import { mark } from './checks.mjs';

export async function inbound(t, phone, name, msg, log = true) {
  if (log) await t.db.prepare("INSERT INTO messages(tenant_id,phone,dir,payload,at) VALUES(?,?,'in',?,?)").bind(t.tid, phone, JSON.stringify(msg), now()).run();
  const staff = await t.db.prepare('SELECT * FROM staff WHERE tenant_id=? AND phone=?').bind(t.tid, phone).first();
  return staff ? staffMessage(t, staff, msg) : customerMessage(t, phone, name, msg);
}

// What the background queue can do. Each piece of work is retried up to five times.
export const HANDLERS = {
  inbound: { async run(env, p, job) {
    const t = await (/^(pay|checkout|get|zone|nonote|s):?/.test(p.msg.id) ? context : quickContext)(env, p.tid);
    if (t) await inbound(t, p.phone, p.name, p.msg, job.tries === 1);
  } },
  status: { run: async (env, p) => deliveryFailed(await context(env, p.tid), p.wamid, p.why) },
  send: {
    run: async (env, p) => resend(await context(env, p.tid), p),
    async dead(env, p, why) {
      await env.DB.prepare('UPDATE messages SET error=? WHERE id=?').bind(why.slice(0, 400), p.row).run();
      if (p.orderId) await hurry(await context(env, p.tid), p.orderId, p.to);
    }
  },
  invoice: { async run(env, p) {
    const t = await context(env, p.tid), o = await getOrder(t, p.order);
    if (!o || o.paid || o.pay_ref || ['rejected', 'cancelled'].includes(o.status)) return;
    await send(t, o.phone, { text: tr(p.lang, 'paylink', { u: await createInvoice(t, o) }) }, o.id);
  } }
};

async function webhook(req, env, ctx) {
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
  const ids = [];
  for (const e of body.entry || []) for (const c of e.changes || []) {
    // The receiving number decides which restaurant this belongs to.
    const row = await env.DB.prepare('SELECT id FROM tenants WHERE wa_phone_id=? AND active=1').bind(String(c.value?.metadata?.phone_number_id || '')).first();
    if (!row) { const id = String(c.value?.metadata?.phone_number_id || ''); if (/^\d{5,30}$/.test(id)) await mark(env.DB, 'unknown_id', id); continue; }
    for (const st of c.value.statuses || []) if (st.status === 'failed' && st.id) {
      ids.push(await addJob(env.DB, 'status', { tid: row.id, wamid: st.id, why: `Not delivered: ${st.errors?.[0]?.title || 'unknown reason'} (${st.errors?.[0]?.code || '-'})` }, { key: `failed:${st.id}` }));
    }
    for (const m of c.value.messages || []) {
      const phone = digits(m.from);
      if (!m.id || !validPhone(phone) || await limited(env, `in:${row.id}:${phone}`, 40, 1)) continue;
      ids.push(await addJob(env.DB, 'inbound', { tid: row.id, phone, name: c.value.contacts?.find(x => x.wa_id === m.from)?.profile?.name || '', msg: parseInbound(m) }, { key: `msg:${m.id}` }));
    }
  }
  // Everything is stored, so Meta gets its answer now and the work goes on behind it.
  const work = runJobs(env, HANDLERS, ids.filter(Boolean), new Date(Date.now() + 5));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return new Response('OK');
}

export async function tidy(env, days = 90) {
  const before = n => new Date(Date.now() - n * 864e5).toISOString();
  await env.DB.prepare('DELETE FROM messages WHERE at<?').bind(before(days)).run();
  await env.DB.prepare("DELETE FROM jobs WHERE at<? AND state IN ('done','dead')").bind(before(7)).run();
  await env.DB.prepare('DELETE FROM idempotency WHERE at<?').bind(before(1)).run();
  await env.DB.prepare('DELETE FROM login_attempts WHERE reset_at<?').bind(now()).run();
}

export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    try {
      if (path === '/health') { await env.DB.prepare('SELECT 1 FROM jobs LIMIT 1').bind().first(); return json({ ok: true, build: BUILD }); }
      if (path === '/webhook/whatsapp') return await webhook(req, env, ctx);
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
      // One failing part must not stop the others.
      for (const part of [() => runJobs(env, HANDLERS), () => escalate(env), () => pollPayments(env)]) try { await part(); } catch (e) { console.error(e); }
      if (new Date(c.scheduledTime).getUTCMinutes() === 0) await tidy(env, Number(env.KEEP_MESSAGES_DAYS) || 90);
    })());
  }
};
