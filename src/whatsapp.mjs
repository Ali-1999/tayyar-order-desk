import { cut, now, unseal, isDemo } from './util.mjs';
import { callService, Transient } from './service.mjs';
import { addJob } from './jobs.mjs';
// Internal message: {text, image?, buttons?:[{id,title}], list?:{button,rows:[{id,title,description?}]}}
// WhatsApp limits: 3 buttons (20 chars), 10 list rows (24/72 chars), 1024-char interactive body.
export function toGraph(to, m) {
  const base = { messaging_product: 'whatsapp', to };
  if (m.template) return { ...base, type: 'template', template: { name: m.template, language: { code: m.language }, components: [{ type: 'body', parameters: [{ type: 'text', text: m.param }] }] } };
  if (m.list) return { ...base, type: 'interactive', interactive: { type: 'list', body: { text: cut(m.text, 1024) }, action: { button: cut(m.list.button, 20), sections: [{ title: 'Options', rows: m.list.rows.slice(0, 10).map(r => ({ id: r.id, title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}) })) }] } } };
  if (m.buttons) return { ...base, type: 'interactive', interactive: { type: 'button', ...(m.image ? { header: { type: 'image', image: { link: m.image } } } : {}), body: { text: cut(m.text, 1024) }, action: { buttons: m.buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: cut(b.title, 20) } })) } } };
  return { ...base, type: 'text', text: { body: cut(m.text, 4096) } };
}

async function deliver(t, to, m) {
  const token = await unseal(t.env, t.tenant.wa_token) || t.env.WHATSAPP_TOKEN;
  if (!token || !t.tenant.wa_phone_id) throw new Error('WhatsApp is not connected for this restaurant');
  const res = await callService(t.env, 'WhatsApp', `https://graph.facebook.com/${t.env.GRAPH_API_VERSION || 'v23.0'}/${t.tenant.wa_phone_id}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(toGraph(to, m))
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Meta HTTP ${res.status}: ${body.error?.message || 'unknown error'}`);
  return body.messages?.[0]?.id || null;
}

// Returns false only when the message can never arrive. If WhatsApp is down it is queued and counts as sent.
export async function send(t, to, message, orderId = null) {
  const { env, db, tid, s } = t;
  let m = message, error = null, wamid = null, later = false;
  if (!isDemo(t)) {
    // Meta only allows free-form messages within 24h of the person's last message.
    const st = await db.prepare('SELECT last_in_at FROM staff WHERE tenant_id=? AND phone=?').bind(tid, to).first();
    if (st && s.staff_template && (!st.last_in_at || Date.now() - Date.parse(st.last_in_at) > 23.5 * 3600e3)) {
      m = { text: message.text, template: s.staff_template, language: env.TEMPLATE_LANGUAGE || 'en', param: message.ref || 'update' };
    }
    try { wamid = await deliver(t, to, m); }
    catch (e) { if (e instanceof Transient) later = true; else error = String(e.message).slice(0, 400); }
  }
  // A failed send is recorded, never thrown: the order itself must survive it.
  const row = await db.prepare("INSERT INTO messages(tenant_id,phone,dir,payload,wamid,order_id,error,at) VALUES(?,?,'out',?,?,?,?,?) RETURNING id").bind(tid, to, JSON.stringify(m), wamid, orderId, error, now()).first();
  if (later) await addJob(db, 'send', { tid, to, m, orderId, row: row.id }, { delay: 30000 });
  return !error;
}
export async function resend(t, p) {
  const wamid = await deliver(t, p.to, p.m);
  await t.db.prepare('UPDATE messages SET wamid=? WHERE id=?').bind(wamid, p.row).run();
}

export function parseInbound(msg) {
  const i = msg.interactive;
  const loc = msg.location;
  return {
    id: i?.button_reply?.id || i?.list_reply?.id || '',
    text: msg.text?.body || i?.button_reply?.title || i?.list_reply?.title || msg.button?.text ||
      (loc ? [loc.name, loc.address, `https://maps.google.com/?q=${loc.latitude},${loc.longitude}`].filter(Boolean).join(', ') : '')
  };
}
