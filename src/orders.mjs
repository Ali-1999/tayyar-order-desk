import { getSettings, money, orderCode, PAY } from './util.mjs';
import { send } from './whatsapp.mjs';

const RULES = {
  accept: { from: ['new'], to: 'accepted' },
  reject: { from: ['new'], to: 'rejected' },
  ready: { from: ['accepted'], to: 'ready' },
  done: { from: ['ready'], to: 'done' },
  cancel: { from: ['accepted', 'ready'], to: 'cancelled' }
};
export const chain = async db => (await db.prepare("SELECT * FROM staff ORDER BY role='owner', position, id").bind().all()).results;
export const getOrder = (db, id) => db.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();

export function staffCard(o, s) {
  const lines = JSON.parse(o.items).map(i => `${i.qty} × ${i.name}`);
  const text = [`*${orderCode(o.id)}* · ${o.status.toUpperCase()}`, ...lines, '',
    `Total ${money(o.total, s)} · ${PAY[o.pay_method]} · ${o.paid ? 'PAID' : 'unpaid'}`,
    o.fulfilment === 'delivery' ? `Deliver to: ${o.address}` : 'Pickup', `${o.name} · +${o.phone}`].join('\n');
  const b = [];
  if (o.status === 'new') b.push({ id: `s:accept:${o.id}`, title: 'Accept' }, { id: `s:reject:${o.id}`, title: 'Reject' });
  if (o.status === 'accepted') b.push({ id: `s:ready:${o.id}`, title: 'Ready' });
  if (o.status === 'ready') b.push({ id: `s:done:${o.id}`, title: o.fulfilment === 'delivery' ? 'Delivered' : 'Picked up' });
  if (!o.paid && ['accepted', 'ready', 'done'].includes(o.status)) b.push({ id: `s:paid:${o.id}`, title: 'Mark paid' });
  return { text, ref: orderCode(o.id), ...(b.length ? { buttons: b } : {}) };
}

export async function routeNew(env, id, now = new Date()) {
  const s = await getSettings(env.DB), staff = await chain(env.DB);
  if (!staff.length) return;
  const next = staff.length > 1 ? new Date(now.getTime() + Number(s.escalate_minutes) * 60000).toISOString() : null;
  await env.DB.prepare('UPDATE orders SET staff_id=?,escalate_at=? WHERE id=?').bind(staff[0].id, next, id).run();
  await send(env, staff[0].phone, staffCard(await getOrder(env.DB, id), s));
}

export async function escalate(env, now = new Date()) {
  const { results } = await env.DB.prepare("SELECT * FROM orders WHERE status='new' AND escalate_at IS NOT NULL AND escalate_at<=? LIMIT 20").bind(now.toISOString()).all();
  if (!results.length) return 0;
  const s = await getSettings(env.DB), staff = await chain(env.DB);
  let moved = 0;
  for (const o of results) {
    const at = staff.findIndex(p => p.id === o.staff_id), next = staff[at + 1];
    const later = staff[at + 2] ? new Date(now.getTime() + Number(s.escalate_minutes) * 60000).toISOString() : null;
    const history = JSON.stringify([...JSON.parse(o.history), { at: now.toISOString(), what: next ? `No answer, passed to ${next.name}` : 'No answer from anyone' }]);
    // The guard means an Accept that lands at the same moment always wins.
    const r = await env.DB.prepare("UPDATE orders SET staff_id=?,escalate_at=?,history=? WHERE id=? AND status='new' AND escalate_at=?")
      .bind(next?.id ?? o.staff_id, later, history, o.id, o.escalate_at).run();
    if (r.meta.changes !== 1 || !next) continue;
    await send(env, next.phone, staffCard(await getOrder(env.DB, o.id), s));
    moved++;
  }
  return moved;
}

export async function act(env, id, action, who) {
  const o = await getOrder(env.DB, id);
  if (!o) return { error: 'Order not found.' };
  const s = await getSettings(env.DB), code = orderCode(o.id);
  const history = what => JSON.stringify([...JSON.parse(o.history), { at: new Date().toISOString(), what: `${what} by ${who}` }]);
  if (action === 'paid') {
    const r = await env.DB.prepare("UPDATE orders SET paid=1,history=? WHERE id=? AND paid=0 AND status NOT IN ('rejected','cancelled')").bind(history('Marked paid'), id).run();
    if (r.meta.changes !== 1) return { error: `${code} can't be marked paid (already paid or closed).` };
    await send(env, o.phone, { text: `Payment received for order ${code}. Thank you!` });
    return { order: await getOrder(env.DB, id) };
  }
  const rule = Object.hasOwn(RULES, action) ? RULES[action] : null;
  if (!rule) return { error: 'Unknown action.' };
  const r = rule.from.includes(o.status)
    ? await env.DB.prepare('UPDATE orders SET status=?,handled_by=?,escalate_at=NULL,history=? WHERE id=? AND status=?').bind(rule.to, who, history(rule.to[0].toUpperCase() + rule.to.slice(1)), id, o.status).run()
    : null;
  if (r?.meta.changes !== 1) {
    const now = await getOrder(env.DB, id);
    return { error: `${code} is already ${now.status}${now.handled_by ? ` (${now.handled_by})` : ''}.` };
  }
  const notice = {
    accept: `Order ${code} is confirmed. We're preparing it now.`,
    reject: `Sorry, we can't take order ${code} right now.${o.paid ? ' We will contact you about your payment.' : ''}`,
    ready: o.fulfilment === 'delivery' ? `Order ${code} is ready and heading out to you.` : `Order ${code} is ready. Come and collect it!`,
    done: `Order ${code} is complete. Thank you for ordering from ${s.business}!`,
    cancel: `Order ${code} has been cancelled.${o.paid ? ' We will contact you about your payment.' : ''}`
  }[action];
  await send(env, o.phone, { text: notice });
  return { order: await getOrder(env.DB, id) };
}

export async function staffMessage(env, staff, { id }) {
  await env.DB.prepare('UPDATE staff SET last_in_at=? WHERE id=?').bind(new Date().toISOString(), staff.id).run();
  const s = await getSettings(env.DB), m = /^s:(\w+):(\d+)$/.exec(id);
  if (m && m[1] !== 'cancel') {
    const r = await act(env, Number(m[2]), m[1], staff.name);
    return send(env, staff.phone, r.error ? { text: r.error } : staffCard(r.order, s));
  }
  const { results } = await env.DB.prepare("SELECT * FROM orders WHERE status IN ('new','accepted','ready') ORDER BY id LIMIT 5").bind().all();
  if (!results.length) return send(env, staff.phone, { text: `Hi ${staff.name}. No open orders right now.` });
  for (const o of results) await send(env, staff.phone, staffCard(o, s));
}
