import { cut } from './util.mjs';
// Internal message: {text, image?, buttons?:[{id,title}], list?:{button,rows:[{id,title,description?}]}}
// WhatsApp limits: 3 buttons (20 chars), 10 list rows (24/72 chars), 1024-char interactive body.
export function toGraph(to, m) {
  const base = { messaging_product: 'whatsapp', to };
  if (m.template) return { ...base, type: 'template', template: { name: m.template, language: { code: m.language }, components: [{ type: 'body', parameters: [{ type: 'text', text: m.param }] }] } };
  if (m.list) return { ...base, type: 'interactive', interactive: { type: 'list', body: { text: cut(m.text, 1024) }, action: { button: cut(m.list.button, 20), sections: [{ title: 'Options', rows: m.list.rows.slice(0, 10).map(r => ({ id: r.id, title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}) })) }] } } };
  if (m.buttons) return { ...base, type: 'interactive', interactive: { type: 'button', ...(m.image ? { header: { type: 'image', image: { link: m.image } } } : {}), body: { text: cut(m.text, 1024) }, action: { buttons: m.buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: cut(b.title, 20) } })) } } };
  return { ...base, type: 'text', text: { body: cut(m.text, 4096) } };
}

export async function send(env, to, message) {
  let m = message, error = null;
  if (env.DEMO_MODE !== 'true') {
    // Meta only allows free-form messages within 24h of the person's last message.
    const st = await env.DB.prepare('SELECT last_in_at FROM staff WHERE phone=?').bind(to).first();
    if (st && env.STAFF_TEMPLATE && (!st.last_in_at || Date.now() - Date.parse(st.last_in_at) > 23.5 * 3600e3)) {
      m = { text: message.text, template: env.STAFF_TEMPLATE, language: env.TEMPLATE_LANGUAGE || 'en', param: message.ref || 'update' };
    }
    try {
      const res = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION || 'v23.0'}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(toGraph(to, m))
      });
      if (!res.ok) error = `Meta HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`;
    } catch (e) { error = String(e.message).slice(0, 400); }
  }
  // A failed send is recorded, never thrown: the order itself must survive it.
  await env.DB.prepare("INSERT INTO messages(phone,dir,payload,error,at) VALUES(?,'out',?,?,?)").bind(to, JSON.stringify(m), error, new Date().toISOString()).run();
  return !error;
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
