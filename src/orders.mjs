import { context, money, code, now, isDemo } from './util.mjs';
import { tr } from './i18n.mjs';
import { send } from './whatsapp.mjs';
import { isPaid } from './pay.mjs';

const RULES = {
  accept: { from: ['new'], to: 'accepted' }, reject: { from: ['new'], to: 'rejected' }, withdraw: { from: ['new'], to: 'cancelled' },
  ready: { from: ['accepted'], to: 'ready' }, done: { from: ['ready', 'out'], to: 'done' }, cancel: { from: ['accepted', 'ready', 'out'], to: 'cancelled' }
};
const OPEN = "('new','accepted','ready','out')";
export const chain = async t => (await t.db.prepare("SELECT * FROM staff WHERE tenant_id=? AND role<>'rider' ORDER BY role='owner', position, id").bind(t.tid).all()).results;
export const riders = async t => (await t.db.prepare("SELECT * FROM staff WHERE tenant_id=? AND role='rider' ORDER BY position, id").bind(t.tid).all()).results;
export const getOrder = (t, id) => t.db.prepare('SELECT * FROM orders WHERE id=? AND tenant_id=?').bind(id, t.tid).first();
const person = (t, id) => t.db.prepare('SELECT * FROM staff WHERE id=? AND tenant_id=?').bind(id, t.tid).first();
const log = (o, what) => JSON.stringify([...JSON.parse(o.history), { at: now(), what }]);

async function tell(t, o, key, v = {}) {
  const ses = await t.db.prepare('SELECT lang FROM sessions WHERE tenant_id=? AND phone=?').bind(t.tid, o.phone).first(), lang = ses?.lang || 'en';
  const refund = ['reject', 'cancel'].includes(key) && o.paid === 1 ? ' ' + tr(lang, 'refund') : '';
  return send(t, o.phone, { text: tr(lang, key, { code: code(o), b: t.s.business, ...v }) + refund }, o.id);
}

export function staffCard(t, o, p, hasRiders = false) {
  const L = (k, v) => tr(p.lang, k, v), rider = p.role === 'rider', b = [];
  const text = [`*${code(o)}* · ${L(o.status === 'new' ? 's_new' : 'st_' + o.status)}`, ...JSON.parse(o.items).map(i => `${i.qty} × ${i.name}`), o.note && L('notel', { n: o.note }), '',
    `${L('total', { m: money(o.total, t.s) })} · ${L(o.pay_method === 'cash' ? (o.fulfilment === 'delivery' ? 'b_cod' : 'b_cash') : 'b_' + o.pay_method)} · ${L(o.paid ? 'yes' : 'no')}`,
    o.fulfilment === 'delivery' ? L('to', { a: [o.zone, o.address].filter(Boolean).join(', ') }) : L('b_pickup'), `${o.name} · +${o.phone}`].join('\n').replace(/\n{3,}/g, '\n\n');
  const add = (a, k) => b.push({ id: `s:${a}:${o.id}`, title: L(k) });
  if (!rider && o.status === 'new') { add('accept', 'bs_accept'); add('reject', 'bs_reject'); }
  if (!rider && o.status === 'accepted') add('ready', 'bs_ready');
  if (!rider && o.status === 'ready' && o.fulfilment === 'delivery' && hasRiders) add('rider', 'bs_rider');
  if (['ready', 'out'].includes(o.status)) add('done', o.fulfilment === 'delivery' ? 'bs_done' : 'bs_donep');
  if (!o.paid && ['accepted', 'ready', 'out', 'done'].includes(o.status)) add('paid', 'bs_paid');
  return { text, ref: code(o), ...(b.length ? { buttons: b } : {}) };
}
const card = async (t, id, p) => staffCard(t, await getOrder(t, id), p, (await riders(t)).length > 0);

export async function routeNew(t, id) {
  const staff = await chain(t);
  if (!staff.length) return;
  const next = staff.length > 1 ? new Date(Date.now() + Number(t.s.escalate_minutes) * 60000).toISOString() : null;
  await t.db.prepare('UPDATE orders SET staff_id=?,escalate_at=? WHERE id=?').bind(staff[0].id, next, id).run();
  if (!await send(t, staff[0].phone, await card(t, id, staff[0]), id)) await hurry(t, id, staff[0].phone);
}
// The message never reached this person, so do not wait the full time.
export async function hurry(t, id, phone) {
  const r = await t.db.prepare("UPDATE orders SET escalate_at=? WHERE id=? AND tenant_id=? AND status='new' AND escalate_at IS NOT NULL AND staff_id=(SELECT id FROM staff WHERE tenant_id=? AND phone=?)").bind(now(), id, t.tid, t.tid, phone).run();
  if (r.meta.changes === 1) await escalate(t.env, new Date(Date.now() + 1), id);
}
export async function deliveryFailed(t, wamid, why) {
  const m = await t.db.prepare('SELECT phone,order_id FROM messages WHERE tenant_id=? AND wamid=? AND error IS NULL').bind(t.tid, wamid).first();
  if (!m) return;
  await t.db.prepare('UPDATE messages SET error=? WHERE tenant_id=? AND wamid=?').bind(why.slice(0, 400), t.tid, wamid).run();
  if (m.order_id) await hurry(t, m.order_id, m.phone);
}

export async function escalate(env, at = new Date(), only = null) {
  const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE status='new' AND escalate_at IS NOT NULL AND escalate_at<=? ${only ? 'AND id=?' : ''} LIMIT 20`).bind(at.toISOString(), ...(only ? [only] : [])).all();
  let moved = 0;
  for (const o of results) {
    const t = await context(env, o.tenant_id), staff = await chain(t);
    const i = staff.findIndex(p => p.id === o.staff_id), next = staff[i + 1];
    const later = staff[i + 2] ? new Date(at.getTime() + Number(t.s.escalate_minutes) * 60000).toISOString() : null;
    // The guard means an Accept that lands at the same moment always wins.
    const r = await env.DB.prepare("UPDATE orders SET staff_id=?,escalate_at=?,history=? WHERE id=? AND status='new' AND escalate_at=?")
      .bind(next?.id ?? o.staff_id, later, log(o, next ? `No answer, passed to ${next.name}` : 'No answer from anyone'), o.id, o.escalate_at).run();
    if (r.meta.changes !== 1 || !next) continue;
    if (!await send(t, next.phone, await card(t, o.id, next), o.id)) await hurry(t, o.id, next.phone);
    moved++;
  }
  return moved;
}

export async function act(t, id, action, who) {
  const o = await getOrder(t, id);
  if (!o) return { error: 'Order not found.' };
  if (action === 'paid') {
    const r = await t.db.prepare("UPDATE orders SET paid=1,history=? WHERE id=? AND paid=0 AND status NOT IN ('new','rejected','cancelled')").bind(log(o, `Marked paid by ${who}`), id).run();
    if (r.meta.changes !== 1) return { error: `${code(o)} can't be marked paid right now.`, order: o };
    await tell(t, o, 'paid');
    return { order: await getOrder(t, id) };
  }
  if (action === 'refunded') {
    const r = await t.db.prepare("UPDATE orders SET paid=2,history=? WHERE id=? AND paid=1 AND status IN ('rejected','cancelled')").bind(log(o, `Refund recorded by ${who}`), id).run();
    return r.meta.changes === 1 ? { order: await getOrder(t, id) } : { error: `${code(o)} has no refund due.` };
  }
  const rule = Object.hasOwn(RULES, action) ? RULES[action] : null;
  if (!rule) return { error: 'Unknown action.' };
  const r = rule.from.includes(o.status)
    ? await t.db.prepare('UPDATE orders SET status=?,handled_by=?,escalate_at=NULL,history=?,accepted_at=COALESCE(accepted_at,?) WHERE id=? AND status=?').bind(rule.to, who, log(o, `${rule.to[0].toUpperCase()}${rule.to.slice(1)} by ${who}`), action === 'accept' ? now() : null, id, o.status).run()
    : null;
  if (r?.meta.changes !== 1) {
    const cur = await getOrder(t, id);
    return { error: `${code(o)} is already ${cur.status}${cur.handled_by ? ` (${cur.handled_by})` : ''}.`, order: cur, already: true };
  }
  await tell(t, o, action === 'withdraw' ? 'cancel' : action === 'ready' ? (o.fulfilment === 'delivery' ? 'readyd' : 'readyp') : action);
  if (action === 'withdraw' && o.staff_id) { const p = await person(t, o.staff_id); if (p) await send(t, p.phone, { text: tr(p.lang, 's_withdrawn', { code: code(o) }), ref: code(o) }, id); }
  return { order: await getOrder(t, id) };
}

export async function assign(t, id, riderId, who) {
  const o = await getOrder(t, id), r = await person(t, riderId);
  if (!o || r?.role !== 'rider') return { error: 'Choose a rider.' };
  const u = await t.db.prepare("UPDATE orders SET rider_id=?,status='out',history=? WHERE id=? AND fulfilment='delivery' AND status=?").bind(r.id, log(o, `Sent with ${r.name} by ${who}`), id, ['ready', 'out'].includes(o.status) ? o.status : '-').run();
  if (u.meta.changes !== 1) return { error: `${code(o)} is not ready for a rider.`, order: o };
  await send(t, r.phone, await card(t, id, r), id);
  await tell(t, o, 'out', { r: r.name });
  return { order: await getOrder(t, id) };
}

export async function confirmOnline(t, o) {
  if (!o.pay_ref || o.paid || !await isPaid(t, o)) return false;
  const r = await t.db.prepare('UPDATE orders SET paid=1,history=? WHERE id=? AND paid=0').bind(log(o, 'Paid online (checked with Moyasar)'), o.id).run();
  if (r.meta.changes !== 1) return false;
  await tell(t, o, 'paid');
  const p = o.staff_id && await person(t, o.staff_id);
  if (p) await send(t, p.phone, { text: tr(p.lang, 's_paid', { code: code(o) }), ref: code(o) }, o.id);
  return true;
}
export async function pollPayments(env) {
  const { results } = await env.DB.prepare("SELECT * FROM orders WHERE paid=0 AND pay_ref<>'' AND created_at>? ORDER BY id DESC LIMIT 15").bind(new Date(Date.now() - 3 * 3600e3).toISOString()).all();
  for (const o of results) try { await confirmOnline(await context(env, o.tenant_id), o); } catch (e) { console.error(e); }
}

export async function reply(t, phone, text) {
  const ses = await t.db.prepare('SELECT * FROM sessions WHERE tenant_id=? AND phone=?').bind(t.tid, phone).first();
  if (!isDemo(t) && (!ses?.last_in_at || Date.now() - Date.parse(ses.last_in_at) > 24 * 3600e3)) return 'window';
  await t.db.prepare('UPDATE sessions SET human=1,unread=0 WHERE tenant_id=? AND phone=?').bind(t.tid, phone).run();
  return await send(t, phone, { text }) ? 'ok' : 'failed';
}

export async function staffMessage(t, p, { id, text }) {
  await t.db.prepare("UPDATE staff SET last_in_at=?,reply_to='' WHERE id=?").bind(now(), p.id).run();
  const L = (k, v) => tr(p.lang, k, v), say = m => send(t, p.phone, m), rider = p.role === 'rider';
  if (!id && p.reply_to && text.trim()) return say({ text: L({ ok: 's_sent', window: 's_window', failed: 's_window' }[await reply(t, p.reply_to, text.trim())]) });
  const m = /^s:(\w+):(\d+)(?::(\d+))?$/.exec(id);
  if (m) {
    const [, a, x, y] = m;
    if (a === 'reply' && !rider) { await t.db.prepare('UPDATE staff SET reply_to=? WHERE id=?').bind(x, p.id).run(); return say({ text: L('s_type', { p: x }) }); }
    const o = await getOrder(t, Number(x));
    if (!o) return say({ text: L('s_none', { n: p.name }) });
    const allowed = rider ? o.rider_id === p.id && ['done', 'paid'].includes(a) : ['accept', 'reject', 'ready', 'done', 'paid', 'rider', 'ride'].includes(a);
    if (!allowed) return say({ text: L('s_no', { code: code(o) }) });
    if (a === 'rider') {
      const rs = await riders(t);
      return say(rs.length ? { text: L('s_rider', { code: code(o) }), list: { button: L('b_choose'), rows: rs.slice(0, 10).map(r => ({ id: `s:ride:${o.id}:${r.id}`, title: r.name })) } } : { text: L('s_norider') });
    }
    const r = a === 'ride' ? await assign(t, o.id, Number(y), p.name) : await act(t, o.id, a, p.name);
    if (r.error) return say({ text: r.order ? L('s_already', { code: code(o), st: L('st_' + r.order.status), by: r.order.handled_by ? `(${r.order.handled_by})` : '' }) : L('s_no', { code: code(o) }) });
    return say(await card(t, o.id, p));
  }
  const { results } = await t.db.prepare(`SELECT id FROM orders WHERE tenant_id=? AND status IN ${OPEN} ${rider ? 'AND rider_id=?' : ''} ORDER BY id LIMIT 5`).bind(t.tid, ...(rider ? [p.id] : [])).all();
  if (!results.length) return say({ text: L('s_none', { n: p.name }) });
  for (const o of results) await say(await card(t, o.id, p));
}
