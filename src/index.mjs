import { DEFAULTS, getSettings, digits, validPhone, hmac, same } from './util.mjs';
import { parseInbound } from './whatsapp.mjs';
import { customerMessage } from './customer.mjs';
import { staffMessage, act, escalate, chain } from './orders.mjs';

const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
class Bad extends Error {}

export async function inbound(env, phone, name, msg) {
  await env.DB.prepare("INSERT INTO messages(phone,dir,payload,at) VALUES(?,'in',?,?)").bind(phone, JSON.stringify(msg), new Date().toISOString()).run();
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE phone=?').bind(phone).first();
  return staff ? staffMessage(env, staff, msg) : customerMessage(env, phone, name, msg);
}

async function webhook(req, env) {
  if (req.method === 'GET') {
    const q = new URL(req.url).searchParams;
    return env.WHATSAPP_VERIFY_TOKEN && q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === env.WHATSAPP_VERIFY_TOKEN
      ? new Response(q.get('hub.challenge') || '') : new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const raw = await req.text();
  if (!env.WHATSAPP_APP_SECRET || !same(req.headers.get('x-hub-signature-256') || '', 'sha256=' + await hmac(raw, env.WHATSAPP_APP_SECRET))) return new Response('Unauthorized', { status: 401 });
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Invalid JSON', { status: 400 }); }
  for (const e of body.entry || []) for (const c of e.changes || []) for (const m of c.value?.messages || []) {
    const phone = digits(m.from);
    if (!m.id || !validPhone(phone)) continue;
    const seen = await env.DB.prepare('INSERT OR IGNORE INTO webhook_events(event_id,at) VALUES(?,?)').bind(m.id, new Date().toISOString()).run();
    if (seen.meta.changes !== 1) continue;
    try {
      await inbound(env, phone, c.value.contacts?.find(x => x.wa_id === m.from)?.profile?.name || '', parseInbound(m));
    } catch (err) {
      console.error(err);
      await env.DB.prepare('DELETE FROM webhook_events WHERE event_id=?').bind(m.id).run(); // let Meta retry it
      return new Response('Retry', { status: 500 });
    }
  }
  return new Response('OK');
}

async function signedIn(req, env) {
  if (!env.ADMIN_PASSWORD) return env.DEMO_MODE === 'true';
  const [exp, sig] = (/(?:^|;\s*)tayyar=([^;]+)/.exec(req.headers.get('cookie') || '')?.[1] || '').split('.');
  return Number(exp) > Date.now() && same(sig || '', await hmac(`session:${exp}`, env.ADMIN_PASSWORD));
}

const text = (v, max, label, required = true) => {
  const t = String(v ?? '').trim();
  if (required && !t) throw new Bad(`${label} is required.`);
  if (t.length > max) throw new Bad(`${label} is too long (max ${max}).`);
  return t;
};
const https = (v, label) => { if (v && !/^https:\/\/\S+$/.test(v)) throw new Bad(`${label} must start with https://`); return v; };
const int = (v, min, max, label) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Bad(`${label} is not valid.`); return n; };

async function saveItem(db, b) {
  const name = text(b.name, 60, 'Name'), description = text(b.description, 200, 'Description', false), image = https(text(b.image_url, 500, 'Photo link', false), 'Photo link');
  const cat = text(b.category, 24, 'Category');
  if (!Array.isArray(b.variants) || !b.variants.length || b.variants.length > 10) throw new Bad('Add between 1 and 10 prices.');
  const vs = b.variants.map(v => ({ id: Number(v.id) || 0, name: text(v.name, 20, 'Size', b.variants.length > 1), price: int(v.price, 0, 1e8, 'Price') }));
  const c = await db.prepare('SELECT id FROM categories WHERE name=? COLLATE NOCASE').bind(cat).first() || await db.prepare('INSERT INTO categories(name) VALUES(?) RETURNING id').bind(cat).first();
  let id = Number(b.id) || 0;
  if (id) {
    const r = await db.prepare('UPDATE items SET category_id=?,name=?,description=?,image_url=? WHERE id=? AND deleted=0').bind(c.id, name, description, image, id).run();
    if (r.meta.changes !== 1) throw new Bad('That item no longer exists.');
  } else id = (await db.prepare('INSERT INTO items(category_id,name,description,image_url) VALUES(?,?,?,?) RETURNING id').bind(c.id, name, description, image).first()).id;
  const old = (await db.prepare('SELECT id FROM variants WHERE item_id=? AND deleted=0').bind(id).all()).results.map(v => v.id);
  for (const v of vs) {
    if (old.includes(v.id)) await db.prepare('UPDATE variants SET name=?,price=? WHERE id=?').bind(v.name, v.price, v.id).run();
    else await db.prepare('INSERT INTO variants(item_id,name,price) VALUES(?,?,?)').bind(id, v.name, v.price).run();
  }
  for (const gone of old.filter(x => !vs.some(v => v.id === x))) await db.prepare('UPDATE variants SET deleted=1 WHERE id=?').bind(gone).run();
}

async function api(req, env, path) {
  const db = env.DB, post = req.method === 'POST';
  if (post && !(req.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'JSON only' }, 415);
  const b = post ? await req.json().catch(() => { throw new Bad('Invalid JSON'); }) : {};
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  if (post && path === 'login') {
    if (!env.ADMIN_PASSWORD || !same(await hmac(String(b.password ?? ''), 'login'), await hmac(env.ADMIN_PASSWORD, 'login'))) return json({ error: 'Wrong password.' }, 401);
    const exp = Date.now() + 7 * 864e5;
    return json({ ok: true }, 200, { 'set-cookie': `tayyar=${exp}.${await hmac(`session:${exp}`, env.ADMIN_PASSWORD)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}` });
  }
  if (post && path === 'logout') return json({ ok: true }, 200, { 'set-cookie': `tayyar=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
  if (!await signedIn(req, env)) return json({ error: 'Please sign in.' }, 401);

  if (path === 'state' && !post) {
    const [orders, items, variants, staff, settings, failed] = await Promise.all([
      db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').bind().all(),
      db.prepare('SELECT i.*,c.name AS category FROM items i JOIN categories c ON c.id=i.category_id WHERE i.deleted=0 ORDER BY c.id,i.id').bind().all(),
      db.prepare('SELECT id,item_id,name,price FROM variants WHERE deleted=0 ORDER BY price').bind().all(),
      chain(db), getSettings(db),
      db.prepare('SELECT COUNT(*) AS n FROM messages WHERE error IS NOT NULL AND at>?').bind(new Date(Date.now() - 864e5).toISOString()).first()
    ]);
    return json({ demo: env.DEMO_MODE === 'true', locked: !!env.ADMIN_PASSWORD, settings, staff, failed: failed.n,
      orders: orders.results.map(o => ({ ...o, items: JSON.parse(o.items), history: JSON.parse(o.history) })),
      items: items.results.map(i => ({ ...i, variants: variants.results.filter(v => v.item_id === i.id) })) });
  }
  let m;
  if (post && (m = /^orders\/(\d+)\/(\w+)$/.exec(path))) {
    const r = await act(env, Number(m[1]), m[2], 'Dashboard');
    return r.error ? json(r, 409) : json({ ok: true });
  }
  if (post && path === 'items') { await saveItem(db, b); return json({ ok: true }); }
  if (post && path === 'items/available') { await db.prepare('UPDATE items SET available=? WHERE id=?').bind(b.available ? 1 : 0, int(b.id, 1, 1e12, 'Item')).run(); return json({ ok: true }); }
  if (post && path === 'items/delete') { await db.prepare('UPDATE items SET deleted=1 WHERE id=?').bind(int(b.id, 1, 1e12, 'Item')).run(); return json({ ok: true }); }
  if (post && path === 'staff') {
    const phone = digits(b.phone), name = text(b.name, 40, 'Name'), role = b.role === 'owner' ? 'owner' : 'staff', pos = int(b.position || 1, 1, 99, 'Turn');
    if (!validPhone(phone)) throw new Bad('Phone needs the country code, for example 9665XXXXXXXX.');
    const clash = await db.prepare('SELECT id FROM staff WHERE phone=?').bind(phone).first();
    if (clash && clash.id !== Number(b.id)) throw new Bad('That number is already on the list.');
    if (b.id) await db.prepare('UPDATE staff SET name=?,phone=?,role=?,position=? WHERE id=?').bind(name, phone, role, pos, Number(b.id)).run();
    else await db.prepare('INSERT INTO staff(name,phone,role,position) VALUES(?,?,?,?)').bind(name, phone, role, pos).run();
    return json({ ok: true });
  }
  if (post && path === 'staff/delete') { await db.prepare('DELETE FROM staff WHERE id=?').bind(int(b.id, 1, 1e12, 'Staff')).run(); return json({ ok: true }); }
  if (post && path === 'settings') {
    const n = { ...await getSettings(db) };
    for (const k of Object.keys(DEFAULTS)) if (k in b) n[k] = String(b[k]).trim();
    text(n.business, 60, 'Business name'); text(n.currency, 5, 'Currency'); text(n.transfer_details, 500, 'Transfer details', n.pay_transfer === '1');
    https(text(n.link_template, 500, 'Payment link', n.pay_link === '1'), 'Payment link');
    int(n.escalate_minutes, 1, 120, 'Minutes'); int(n.delivery_fee, 0, 1e7, 'Delivery fee');
    for (const k of ['open', 'delivery', 'pay_cash', 'pay_transfer', 'pay_link']) if (!['0', '1'].includes(n[k])) throw new Bad(`${k} is not valid.`);
    if (![n.pay_cash, n.pay_transfer, n.pay_link].includes('1')) throw new Bad('Keep at least one payment method on.');
    for (const [k, v] of Object.entries(n)) if (k in DEFAULTS) await db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, v).run();
    return json({ ok: true });
  }
  if (env.DEMO_MODE === 'true') {
    if (post && path === 'sim') {
      const phone = digits(b.phone);
      if (!validPhone(phone)) throw new Bad('Bad phone');
      await inbound(env, phone, text(b.name, 40, 'Name', false), { id: String(b.id || ''), text: String(b.text || '').slice(0, 1000) });
      return json({ ok: true });
    }
    if (post && path === 'sim/skip') {
      await db.prepare("UPDATE orders SET escalate_at=? WHERE status='new' AND escalate_at IS NOT NULL").bind(new Date(0).toISOString()).run();
      return json({ moved: await escalate(env) });
    }
    if (!post && (m = /^sim\/(\d+)$/.exec(path))) {
      const { results } = await db.prepare('SELECT * FROM (SELECT * FROM messages WHERE phone=? ORDER BY id DESC LIMIT 60) ORDER BY id').bind(m[1]).all();
      return json(results.map(r => ({ id: r.id, dir: r.dir, at: r.at, ...JSON.parse(r.payload), key: r.dir === 'in' ? JSON.parse(r.payload).id : '' })));
    }
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    try {
      if (path === '/health') return json({ ok: true });
      if (path === '/webhook/whatsapp') return await webhook(req, env);
      if (path.startsWith('/api/')) return await api(req, env, path.slice(5));
    } catch (e) {
      if (e instanceof Bad) return json({ error: e.message }, 400);
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(_c, env, ctx) { ctx.waitUntil(escalate(env)); }
};
