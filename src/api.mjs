import { DEFAULTS, context, digits, validPhone, hmac, same, seal, now, code, localDay, dayStart, isOpen, isDemo } from './util.mjs';
import { LANGS } from './i18n.mjs';
import { act, assign, chain, riders, reply, escalate } from './orders.mjs';
import { addSample, removeSample } from './sample.mjs';
import { runChecks } from './checks.mjs';
import { inbound } from './index.mjs';
import { hashPassword, checkPassword } from './password.mjs';
import { limited, tooFast } from './limit.mjs';
import { forget } from './cache.mjs';

export const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
export class Bad extends Error {}
const text = (v, max, label, required = true) => {
  const x = String(v ?? '').trim();
  if (required && !x) throw new Bad(`${label} is required.`);
  if (x.length > max) throw new Bad(`${label} is too long (max ${max}).`);
  return x;
};
const https = (v, label) => { if (v && !/^https:\/\/\S+$/.test(v)) throw new Bad(`${label} must start with https://`); return v; };
const int = (v, min, max, label) => { const n = Number(v); if (v === '' || v == null || !Number.isInteger(n) || n < min || n > max) throw new Bad(`${label} is not valid.`); return n; };
const idOf = v => int(v, 1, 1e12, 'Id');
const email = v => { const e = text(v, 120, 'Email').toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(e)) throw new Bad('Email is not valid.'); return e; };
const password = v => { const p = String(v ?? ''); if (p.length < 10 || p.length > 200) throw new Bad('Use a password of at least 10 characters.'); return p; };

// ---- sign in ----
const demoOpen = env => env.DEMO_MODE === 'true' && !env.ADMIN_PASSWORD;
const stamp = (env, id, exp, proof) => hmac(`session:${id}:${exp}:${proof}`, env.MASTER_KEY);
async function whoIs(req, env) {
  if (demoOpen(env)) return { id: 0, super: true };
  if (!env.MASTER_KEY || !env.ADMIN_PASSWORD) return null;
  const [id, exp, sig] = (/(?:^|;\s*)tayyar=([^;]+)/.exec(req.headers.get('cookie') || '')?.[1] || '').split('.');
  if (!sig || !(Number(exp) > Date.now())) return null;
  const u = id === '0' ? { id: 0, super: true, hash: env.ADMIN_PASSWORD } : await env.DB.prepare('SELECT u.*,t.active FROM users u JOIN tenants t ON t.id=u.tenant_id WHERE u.id=?').bind(Number(id)).first();
  return u && (u.super || u.active) && same(sig, await stamp(env, u.id, exp, u.hash)) ? u : null;
}
async function login(req, env, b, secure) {
  if (!env.ADMIN_PASSWORD || (env.MASTER_KEY || '').length < 32) return json({ error: 'Sign-in is not set up yet. Set ADMIN_PASSWORD and MASTER_KEY (32+ characters).' }, 503);
  const name = String(b.email || '').trim().toLowerCase().slice(0, 120), pw = String(b.password ?? '').slice(0, 200), ip = req.headers.get('cf-connecting-ip') || 'local';
  if (await limited(env, `ip:${ip}`, 20) | await limited(env, `u:${ip}:${name}`, 5)) return json({ error: 'Too many tries. Please wait 15 minutes.' }, 429);
  let u = null;
  if (name === 'admin') { if (same(await hmac(pw, 'login'), await hmac(env.ADMIN_PASSWORD, 'login'))) u = { id: 0, hash: env.ADMIN_PASSWORD }; }
  else {
    const row = await env.DB.prepare('SELECT u.* FROM users u JOIN tenants t ON t.id=u.tenant_id WHERE u.email=? AND t.active=1').bind(name).first();
    const c = await checkPassword(pw, row);
    if (c.upgrade) { await env.DB.prepare("UPDATE users SET hash=?,salt='' WHERE id=?").bind(c.upgrade, row.id).run(); row.hash = c.upgrade; }
    if (c.ok) u = row;
  }
  if (!u) return json({ error: 'Wrong email or password.' }, 401);
  await env.DB.prepare('DELETE FROM login_attempts WHERE key=?').bind(`u:${ip}:${name}`).run();
  const exp = Date.now() + 7 * 864e5;
  return json({ ok: true }, 200, { 'set-cookie': `tayyar=${u.id}.${exp}.${await stamp(env, u.id, exp, u.hash)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}` });
}
async function addUser(db, tid, b) {
  const e = email(b.email), p = await hashPassword(password(b.password));
  if (await db.prepare('SELECT 1 FROM users WHERE email=?').bind(e).first()) throw new Bad('That email already has a login.');
  await db.prepare("INSERT INTO users(tenant_id,email,salt,hash,role) VALUES(?,?,'',?,?)").bind(tid, e, p, b.role === 'staff' ? 'staff' : 'manager').run();
}

// ---- saving ----
async function syncPrices(db, table, itemId, list) {
  const old = (await db.prepare(`SELECT id FROM ${table} WHERE item_id=? AND deleted=0`).bind(itemId).all()).results.map(v => v.id);
  for (const v of list) {
    if (old.includes(v.id)) await db.prepare(`UPDATE ${table} SET name=?,price=? WHERE id=?`).bind(v.name, v.price, v.id).run();
    else await db.prepare(`INSERT INTO ${table}(item_id,name,price) VALUES(?,?,?)`).bind(itemId, v.name, v.price).run();
  }
  for (const gone of old.filter(x => !list.some(v => v.id === x))) await db.prepare(`UPDATE ${table} SET deleted=1 WHERE id=?`).bind(gone).run();
}
async function saveItem({ db, tid }, b) {
  const name = text(b.name, 60, 'Name'), description = text(b.description, 200, 'Description', false), image = https(text(b.image_url, 500, 'Photo link', false), 'Photo link'), cat = text(b.category, 24, 'Category');
  if (!Array.isArray(b.variants) || !b.variants.length || b.variants.length > 10) throw new Bad('Add between 1 and 10 prices.');
  if (!Array.isArray(b.addons ?? []) || (b.addons || []).length > 9) throw new Bad('Use at most 9 extras.');
  const vs = b.variants.map(v => ({ id: Number(v.id) || 0, name: text(v.name, 20, 'Size', b.variants.length > 1), price: int(v.price, 0, 1e8, 'Price') }));
  const as = (b.addons || []).map(v => ({ id: Number(v.id) || 0, name: text(v.name, 24, 'Extra name'), price: int(v.price, 0, 1e8, 'Extra price') }));
  const c = await db.prepare('SELECT id FROM categories WHERE tenant_id=? AND name=? COLLATE NOCASE').bind(tid, cat).first() || await db.prepare('INSERT INTO categories(tenant_id,name) VALUES(?,?) RETURNING id').bind(tid, cat).first();
  let id = Number(b.id) || 0;
  if (id) {
    const r = await db.prepare('UPDATE items SET category_id=?,name=?,description=?,image_url=? WHERE id=? AND tenant_id=? AND deleted=0').bind(c.id, name, description, image, id, tid).run();
    if (r.meta.changes !== 1) throw new Bad('That item no longer exists.');
  } else id = (await db.prepare('INSERT INTO items(tenant_id,category_id,name,description,image_url) VALUES(?,?,?,?,?) RETURNING id').bind(tid, c.id, name, description, image).first()).id;
  await syncPrices(db, 'variants', id, vs); await syncPrices(db, 'addons', id, as);
}
async function saveSettings(t, b) {
  const n = { ...t.s };
  for (const k of Object.keys(DEFAULTS)) if (k in b) n[k] = String(b[k]).trim();
  text(n.business, 60, 'Business name');
  if (!/^[A-Z]{3}$/.test(n.currency) || ['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'IQD', 'LYD', 'JPY', 'KRW'].includes(n.currency)) throw new Bad('Use a three-letter currency with two decimals, like SAR or AED.');
  try { new Intl.DateTimeFormat('en', { timeZone: n.tz }); } catch { throw new Bad('Time zone is not valid. Example: Asia/Riyadh'); }
  let h; try { h = JSON.parse(n.hours); } catch { h = null; }
  if (!Array.isArray(h) || h.length !== 7 || !h.every(d => d && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.from) && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.to))) throw new Bad('Opening hours are not valid.');
  n.hours = JSON.stringify(h.map(d => ({ on: d.on ? 1 : 0, from: d.from, to: d.to })));
  int(n.escalate_minutes, 1, 120, 'Minutes'); int(n.delivery_fee, 0, 1e7, 'Delivery fee'); int(n.min_order, 0, 1e8, 'Minimum order'); int(n.vat_rate, 0, 50, 'VAT rate');
  if (n.vat_number && !/^\d{15}$/.test(n.vat_number)) throw new Bad('VAT number must be 15 digits.');
  text(n.address, 200, 'Address', false); text(n.staff_template, 100, 'Template name', false); text(n.transfer_details, 500, 'Transfer details', n.pay_transfer === '1');
  let payKey = null;
  if (b.pay_key) { if (!/^sk_(test|live)_\w{10,}$/.test(b.pay_key)) throw new Bad('That is not a Moyasar secret key (it starts with sk_).'); payKey = await seal(t.env, b.pay_key); }
  const hasKey = payKey || (t.tenant.pay_key && !b.pay_key_remove);
  https(text(n.link_template, 500, 'Moyasar key or payment link', n.pay_link === '1' && !hasKey), 'Payment link');
  for (const k of ['open', 'hours_on', 'delivery', 'pay_cash', 'pay_transfer', 'pay_link']) if (!['0', '1'].includes(n[k])) throw new Bad(`${k} is not valid.`);
  if (![n.pay_cash, n.pay_transfer, n.pay_link].includes('1')) throw new Bad('Keep at least one payment method on.');
  for (const k of Object.keys(DEFAULTS)) await t.db.prepare('INSERT INTO settings(tenant_id,key,value) VALUES(?,?,?) ON CONFLICT(tenant_id,key) DO UPDATE SET value=excluded.value').bind(t.tid, k, n[k]).run();
  if (payKey || b.pay_key_remove) await t.db.prepare('UPDATE tenants SET pay_key=? WHERE id=?').bind(payKey || '', t.tid).run();
}

// ---- reports ----
const view = o => ({ ...o, code: code(o), items: JSON.parse(o.items), history: JSON.parse(o.history) });
async function range(t, q) {
  const from = q.get('from'), to = q.get('to'), ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(Date.parse(d));
  if (!ok(from) || !ok(to) || from > to || Date.parse(to) - Date.parse(from) > 366 * 864e5) throw new Bad('Choose a valid date range of up to one year.');
  const end = new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10);
  return (await t.db.prepare('SELECT * FROM orders WHERE tenant_id=? AND created_at>=? AND created_at<? ORDER BY id').bind(t.tid, dayStart(from, t.s.tz), dayStart(end, t.s.tz)).all()).results;
}
function report(t, rows) {
  const sales = rows.filter(o => !['rejected', 'cancelled'].includes(o.status)), days = {}, items = {}, pay = {}, wait = [];
  for (const o of sales) {
    const d = days[localDay(o.created_at, t.s.tz)] ??= { orders: 0, total: 0 }; d.orders++; d.total += o.total;
    const p = pay[o.pay_method] ??= { orders: 0, total: 0, unpaid: 0 }; p.orders++; p.total += o.total; if (!o.paid) p.unpaid += o.total;
    for (const i of JSON.parse(o.items)) { const x = items[i.name.split(' + ')[0]] ??= { qty: 0, total: 0 }; x.qty += i.qty; x.total += i.qty * i.price; }
    if (o.accepted_at) wait.push(Date.parse(o.accepted_at) - Date.parse(o.created_at));
  }
  const total = sales.reduce((n, o) => n + o.total, 0);
  return { orders: sales.length, lost: rows.length - sales.length, total, vat: sales.reduce((n, o) => n + o.vat, 0), average: sales.length ? Math.round(total / sales.length) : 0,
    accept_seconds: wait.length ? Math.round(wait.reduce((a, b) => a + b, 0) / wait.length / 1000) : null,
    days: Object.entries(days).map(([day, v]) => ({ day, ...v })), pay, top: Object.entries(items).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.qty - a.qty).slice(0, 10) };
}
// A leading = + - @ would run as a formula in Excel, so it is neutralised.
export const cell = v => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return `"${x.replaceAll('"', '""')}"`; };
function csv(t, rows) {
  const m = n => (n / 100).toFixed(2), head = ['Order', 'Date', 'Time', 'Customer', 'Phone', 'Items', 'Note', 'Type', 'Area', 'Address', 'Payment', 'Paid', 'Status', 'Subtotal', 'Delivery', 'Total', 'VAT included', 'Handled by'];
  const time = iso => new Date(iso).toLocaleTimeString('en-GB', { timeZone: t.s.tz, hour: '2-digit', minute: '2-digit' });
  return '\uFEFF' + [head, ...rows.map(o => [code(o), localDay(o.created_at, t.s.tz), time(o.created_at), o.name, o.phone, JSON.parse(o.items).map(i => `${i.qty} x ${i.name}`).join('; '), o.note, o.fulfilment, o.zone, o.address, o.pay_method, ['No', 'Yes', 'Refunded'][o.paid], o.status, m(o.subtotal), m(o.fee), m(o.total), m(o.vat), o.handled_by])].map(r => r.map(cell).join(',')).join('\r\n');
}

// What a 'staff' login may do. Everything not listed here needs a manager.
const STAFF_MAY = { get: /^(state|chats|chats\/\d+|search|sim\/\d+)$/, post: /^(orders\/\d+\/(accept|reject|ready|done|paid|assign|cancel)|items\/available|chats\/\d+(\/close)?|sim|sim\/skip)$/ };
const BACKUP = ['settings', 'categories', 'items', 'zones', 'staff', 'sessions', 'orders', 'messages'];

export async function api(req, env, path) {
  const db = env.DB, post = req.method === 'POST', url = new URL(req.url);
  if (post && !(req.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'JSON only' }, 415);
  const b = post ? await req.json().catch(() => null) : {};
  if (!b || typeof b !== 'object') throw new Bad('Invalid JSON');
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  if (post && path === 'login') return login(req, env, b, secure);
  if (post && path === 'logout') return json({ ok: true }, 200, { 'set-cookie': `tayyar=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
  const me = await whoIs(req, env);
  if (!me) return json({ error: 'Please sign in.' }, 401);
  if (tooFast(`${me.id}:${req.headers.get('cf-connecting-ip') || ''}`)) return json({ error: 'Too many requests. Please wait a minute.' }, 429);
  if (!me.super && me.role !== 'manager' && path !== 'me' && !STAFF_MAY[post ? 'post' : 'get'].test(path)) return json({ error: 'Only a manager can do this.' }, 403);
  const given = post && req.headers.get('idempotency-key');
  if (!given || !/^[\w-]{8,80}$/.test(given)) return route(req, env, path, me, b);
  // Same key again (double tap, or a retry after a lost connection): give the first answer, do nothing twice.
  const key = `${me.id}|${req.headers.get('x-tenant') || ''}|${path}|${given}`;
  await db.prepare('DELETE FROM idempotency WHERE key=? AND status=0 AND at<?').bind(key, new Date(Date.now() - 60000).toISOString()).run();
  if ((await db.prepare('INSERT INTO idempotency(key,at) VALUES(?,?) ON CONFLICT(key) DO NOTHING').bind(key, now()).run()).meta.changes !== 1) {
    const first = await db.prepare('SELECT status,body FROM idempotency WHERE key=?').bind(key).first();
    return first?.status ? json(JSON.parse(first.body), first.status, { 'idempotent-replay': 'true' }) : json({ error: 'Still working on it. Please wait a moment.' }, 409);
  }
  try {
    const res = await route(req, env, path, me, b), body = await res.clone().text();
    await db.prepare('UPDATE idempotency SET status=?,body=? WHERE key=?').bind(res.status, body, key).run();
    return res;
  } catch (e) { await db.prepare('DELETE FROM idempotency WHERE key=?').bind(key).run(); throw e; }
}

async function route(req, env, path, me, b) {
  const db = env.DB, post = req.method === 'POST', url = new URL(req.url), manager = me.super || me.role === 'manager';

  if (path === 'me' && !post) {
    const list = me.super ? (await db.prepare('SELECT id,name,active,demo,wa_phone_id,wa_token<>\'\' AS has_token FROM tenants ORDER BY id').bind().all()).results : [];
    return json({ super: !!me.super, manager, demo: env.DEMO_MODE === 'true', locked: !demoOpen(env), email: me.email || 'admin', tenants: list });
  }
  if (post && (path === 'tenants/sample' || path === 'tenants/sample/delete')) {
    if (!me.super) return json({ error: 'Not allowed.' }, 403);
    if (path.endsWith('delete')) { await removeSample(db); return json({ ok: true }); }
    return json({ ok: true, id: await addSample(db) });
  }
  if (path === 'checks' && !post) return me.super ? json(await runChecks(env)) : json({ error: 'Not allowed.' }, 403);
  if (path === 'tenants' && post) {
    if (!me.super) return json({ error: 'Not allowed.' }, 403);
    const name = text(b.name, 60, 'Restaurant name'), wa = digits(b.wa_phone_id) || null, token = text(b.wa_token, 1000, 'Token', false);
    if (wa && await db.prepare('SELECT 1 FROM tenants WHERE wa_phone_id=? AND id<>?').bind(wa, Number(b.id) || 0).first()) throw new Bad('That WhatsApp number is already connected to another restaurant.');
    if (!b.id && b.email) { email(b.email); password(b.password); if (await db.prepare('SELECT 1 FROM users WHERE email=?').bind(email(b.email)).first()) throw new Bad('That email already has a login.'); }
    if (b.id && wa && await db.prepare('SELECT 1 FROM tenants WHERE id=? AND demo=1').bind(Number(b.id)).first()) throw new Bad('The demo restaurant cannot use a real WhatsApp number.');
    let id = Number(b.id);
    if (id) await db.prepare('UPDATE tenants SET name=?,active=?,wa_phone_id=? WHERE id=?').bind(name, b.active ? 1 : 0, wa, id).run();
    else {
      id = (await db.prepare('INSERT INTO tenants(name,wa_phone_id,created_at) VALUES(?,?,?) RETURNING id').bind(name, wa, now()).first()).id;
      if (b.email) await addUser(db, id, b);
    }
    if (token) await db.prepare('UPDATE tenants SET wa_token=? WHERE id=?').bind(await seal(env, token), id).run();
    return json({ ok: true, id });
  }

  // Everything below belongs to one restaurant. Managers can only ever reach their own.
  const tid = me.super ? Number(req.headers.get('x-tenant')) : me.tenant_id, t = tid ? await context(env, tid) : null;
  if (!t) return json({ error: 'Choose a restaurant first.' }, 400);
  if (post) forget(db, tid); // the next customer sees the change
  const own = (table, extra = '') => db.prepare(`SELECT * FROM ${table} WHERE tenant_id=? ${extra}`).bind(tid).all().then(r => r.results);
  const drop = async table => { await db.prepare(`DELETE FROM ${table} WHERE id=? AND tenant_id=?`).bind(idOf(b.id), tid).run(); return json({ ok: true }); };
  let m;

  if (path === 'state' && !post) {
    const today = dayStart(localDay(now(), t.s.tz), t.s.tz);
    const kids = table => db.prepare(`SELECT x.id,x.item_id,x.name,x.price FROM ${table} x JOIN items i ON i.id=x.item_id WHERE i.tenant_id=? AND x.deleted=0 ORDER BY x.price,x.id`).bind(tid).all().then(r => r.results);
    const [orders, items, variants, addons, staff, rs, zones, failed, unread, sum, users] = await Promise.all([
      db.prepare("SELECT * FROM orders WHERE tenant_id=? AND (status IN ('new','accepted','ready','out') OR id IN (SELECT id FROM orders WHERE tenant_id=? AND status IN ('done','rejected','cancelled') ORDER BY id DESC LIMIT 40)) ORDER BY id DESC").bind(tid, tid).all(),
      db.prepare('SELECT i.*,c.name AS category FROM items i JOIN categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.deleted=0 ORDER BY c.id,i.id').bind(tid).all(),
      kids('variants'), kids('addons'), chain(t), riders(t), own('zones', 'ORDER BY name'),
      db.prepare('SELECT m.phone,m.error,m.at,s.name FROM messages m LEFT JOIN staff s ON s.tenant_id=m.tenant_id AND s.phone=m.phone WHERE m.tenant_id=? AND m.error IS NOT NULL AND m.at>? ORDER BY m.id DESC LIMIT 5').bind(tid, new Date(Date.now() - 864e5).toISOString()).all(),
      db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE tenant_id=? AND unread>0').bind(tid).first(),
      db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(total),0) AS total,COALESCE(SUM(CASE WHEN paid=0 THEN total END),0) AS unpaid FROM orders WHERE tenant_id=? AND created_at>=? AND status NOT IN ('rejected','cancelled')").bind(tid, today).first(),
      db.prepare('SELECT id,email,role FROM users WHERE tenant_id=? ORDER BY id').bind(tid).all()
    ]);
    const body = JSON.stringify({ tid, demo: isDemo(t), name: t.tenant.name, settings: t.s, is_open: isOpen(t.s), today: localDay(now(), t.s.tz), has_pay_key: !!t.tenant.pay_key, connected: !!t.tenant.wa_phone_id, staff, riders: rs, zones, failed: failed.results, unread: unread.n, sum: manager ? sum : null, users: manager ? users.results : [],
      orders: orders.results.map(view), items: items.results.map(i => ({ ...i, variants: variants.filter(v => v.item_id === i.id), addons: addons.filter(v => v.item_id === i.id) })) });
    // Unchanged since last time? Then there is nothing to send.
    const tag = `"${(await hmac(body, 'state')).slice(0, 32)}"`, h = { 'content-type': 'application/json', 'cache-control': 'no-store', etag: tag };
    return req.headers.get('if-none-match') === tag ? new Response(null, { status: 304, headers: h }) : new Response(body, { headers: h });
  }
  if (post && (m = /^orders\/(\d+)\/(\w+)$/.exec(path))) {
    if (m[2] === 'withdraw') throw new Bad('Unknown action.');
    const who = me.super ? 'Admin' : me.email, r = m[2] === 'assign' ? await assign(t, Number(m[1]), idOf(b.rider), who) : await act(t, Number(m[1]), m[2], who);
    return r.error ? json({ error: r.error }, 409) : json({ ok: true });
  }
  if (post && path === 'items') { await saveItem(t, b); return json({ ok: true }); }
  if (post && path === 'items/available') { await db.prepare('UPDATE items SET available=? WHERE id=? AND tenant_id=?').bind(b.available ? 1 : 0, idOf(b.id), tid).run(); return json({ ok: true }); }
  if (post && path === 'items/delete') { await db.prepare('UPDATE items SET deleted=1 WHERE id=? AND tenant_id=?').bind(idOf(b.id), tid).run(); return json({ ok: true }); }
  if (post && path === 'staff') {
    const phone = digits(b.phone), name = text(b.name, 24, 'Name'), role = ['owner', 'rider'].includes(b.role) ? b.role : 'staff', pos = int(b.position || 1, 1, 99, 'Turn'), lang = Object.hasOwn(LANGS, b.lang) ? b.lang : 'en';
    if (!validPhone(phone)) throw new Bad('Phone needs the country code, for example 9665XXXXXXXX.');
    const clash = await db.prepare('SELECT id FROM staff WHERE tenant_id=? AND phone=?').bind(tid, phone).first();
    if (clash && clash.id !== Number(b.id)) throw new Bad('That number is already on the list.');
    if (b.id) await db.prepare('UPDATE staff SET name=?,phone=?,role=?,position=?,lang=? WHERE id=? AND tenant_id=?').bind(name, phone, role, pos, lang, idOf(b.id), tid).run();
    else await db.prepare('INSERT INTO staff(tenant_id,name,phone,role,position,lang) VALUES(?,?,?,?,?,?)').bind(tid, name, phone, role, pos, lang).run();
    return json({ ok: true });
  }
  if (post && path === 'staff/delete') return drop('staff');
  if (post && path === 'zones') {
    const v = [text(b.name, 24, 'Area'), int(b.fee, 0, 1e7, 'Fee'), int(b.min_order, 0, 1e8, 'Minimum order')];
    if (b.id) await db.prepare('UPDATE zones SET name=?,fee=?,min_order=? WHERE id=? AND tenant_id=?').bind(...v, idOf(b.id), tid).run();
    else await db.prepare('INSERT INTO zones(name,fee,min_order,tenant_id) VALUES(?,?,?,?)').bind(...v, tid).run();
    return json({ ok: true });
  }
  if (post && path === 'zones/delete') return drop('zones');
  if (post && path === 'settings') { await saveSettings(t, b); return json({ ok: true }); }
  if (post && path === 'users') { await addUser(db, tid, b); return json({ ok: true }); }
  if (post && path === 'users/password') {
    const p = await hashPassword(password(b.password)); // also ends that person's other sessions
    await db.prepare("UPDATE users SET salt='',hash=? WHERE id=? AND tenant_id=?").bind(p, idOf(b.id), tid).run(); return json({ ok: true });
  }
  if (post && path === 'users/delete') { if (Number(b.id) === me.id) throw new Bad("You can't remove your own login."); return drop('users'); }

  const show = Math.min(300, Math.max(20, Number(url.searchParams.get('show')) || 40));
  if (path === 'chats' && !post) { const l = (await db.prepare("SELECT s.phone,s.name,s.human,s.unread,s.last_in_at,(SELECT payload FROM messages m WHERE m.tenant_id=s.tenant_id AND m.phone=s.phone ORDER BY m.id DESC LIMIT 1) AS last FROM sessions s WHERE s.tenant_id=? ORDER BY s.unread>0 DESC,s.last_in_at DESC LIMIT ?").bind(tid, show + 1).all()).results.map(c => ({ ...c, last: c.last ? JSON.parse(c.last).text : '' })); return json({ chats: l.slice(0, show), more: l.length > show }); }
  if ((m = /^chats\/(\d+)(\/close)?$/.exec(path))) {
    if (post && m[2]) { await db.prepare('UPDATE sessions SET human=0,unread=0 WHERE tenant_id=? AND phone=?').bind(tid, m[1]).run(); return json({ ok: true }); }
    if (post) {
      const r = await reply(t, m[1], text(b.text, 2000, 'Message'));
      return r === 'ok' ? json({ ok: true }) : json({ error: r === 'window' ? 'This customer last wrote over 24 hours ago. WhatsApp only allows replies within 24 hours.' : 'WhatsApp did not accept the message.' }, 409);
    }
    return json(await thread(t, m[1], show));
  }
  if (path === 'report' && !post) return json(report(t, await range(t, url.searchParams)));
  if (path === 'export' && !post) return new Response(csv(t, await range(t, url.searchParams)), { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' } });
  if (path === 'backup' && !post) {
    const out = { made_at: now(), restaurant: t.tenant.name, note: 'Passwords, WhatsApp tokens and payment keys are left out on purpose.' };
    for (const k of BACKUP) out[k] = await own(k);
    for (const k of ['variants', 'addons']) out[k] = (await db.prepare(`SELECT x.* FROM ${k} x JOIN items i ON i.id=x.item_id WHERE i.tenant_id=?`).bind(tid).all()).results;
    return json(out);
  }
  if (path === 'search' && !post) {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 40), like = `%${q.replace(/^\+/, '').replace(/[\\%_]/g, '\\$&')}%`, p = Math.max(0, Number(url.searchParams.get('page')) || 0);
    const { results } = await db.prepare("SELECT * FROM orders WHERE tenant_id=? AND ('T'||no LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\') ORDER BY id DESC LIMIT 31 OFFSET ?").bind(tid, like, like, like, Math.floor(p) * 30).all();
    return json({ orders: results.slice(0, 30).map(view), more: results.length > 30 });
  }

  if (isDemo(t)) {
    if (post && path === 'sim') {
      const phone = digits(b.phone);
      if (!validPhone(phone)) throw new Bad('Bad phone');
      await inbound(t, phone, text(b.name, 40, 'Name', false), { id: String(b.id || ''), text: String(b.text || '').slice(0, 1000) });
      return json({ ok: true });
    }
    if (post && path === 'sim/skip') {
      const { results } = await db.prepare("UPDATE orders SET escalate_at=? WHERE tenant_id=? AND status='new' AND escalate_at IS NOT NULL RETURNING id").bind(new Date(0).toISOString(), tid).all();
      let moved = 0; for (const o of results) moved += await escalate(env, new Date(), o.id);
      return json({ moved });
    }
    if (!post && (m = /^sim\/(\d+)$/.exec(path))) return json(await thread(t, m[1]));
  }
  return json({ error: 'Not found' }, 404);
}
const thread = async (t, phone, show = 80) => (await t.db.prepare('SELECT * FROM (SELECT * FROM messages WHERE tenant_id=? AND phone=? ORDER BY id DESC LIMIT ?) ORDER BY id').bind(t.tid, phone, show).all()).results
  .map(r => { const p = JSON.parse(r.payload); return { ...p, key: r.dir === 'in' ? p.id : '', id: r.id, dir: r.dir, at: r.at, error: r.error }; });
