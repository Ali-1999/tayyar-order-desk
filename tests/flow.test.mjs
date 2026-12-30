import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, seed } from '../localdb.mjs';
import app, { inbound, tidy, HANDLERS } from '../src/index.mjs';
import { escalate, act, pollPayments, reply as sendReply } from '../src/orders.mjs';
import { cell } from '../src/api.mjs';
import { toGraph } from '../src/whatsapp.mjs';
import { T, detect } from '../src/i18n.mjs';
import { hmac, context, isOpen, DEFAULTS, dayStart, seal, unseal, oldHash } from '../src/util.mjs';
import { runJobs, addJob } from '../src/jobs.mjs';

const C = '966511111111', S1 = '966500000001', S2 = '966500000002', OW = '966500000009', RD = '966500000005', KEY = 'k'.repeat(40);
async function setup(extra = {}) { const env = { DB: openDb(), DEMO_MODE: 'true', MASTER_KEY: KEY, ...extra }; await seed(env.DB); return env; }
const tap = async (env, p, id, tid = 1) => inbound(await context(env, tid), p, 'Ali', { id, text: '' });
const type = async (env, p, text, tid = 1) => inbound(await context(env, tid), p, 'Ali', { id: '', text });
const sent = async (env, p) => (await env.DB.prepare("SELECT payload FROM messages WHERE phone=? AND dir='out' ORDER BY id").bind(p).all()).results.map(r => JSON.parse(r.payload));
const last = async (env, p) => (await sent(env, p)).at(-1);
const orders = async env => (await env.DB.prepare('SELECT * FROM orders ORDER BY id').bind().all()).results;
const conf = (env, k, v, tid = 1) => env.DB.prepare('INSERT INTO settings VALUES(?,?,?) ON CONFLICT(tenant_id,key) DO UPDATE SET value=excluded.value').bind(tid, k, v).run();
async function order(env, { get = 'pickup', note, pay = 'cash' } = {}) {
  for (const x of ['menu', 'cat:1:0', 'item:1', 'var:1', 'add:1:2', 'checkout', `get:${get}`]) await tap(env, C, x);
  if (get === 'delivery') { await tap(env, C, 'zone:1'); await type(env, C, 'Olaya Street, building 12'); }
  note ? await type(env, C, note) : await tap(env, C, 'nonote');
  await tap(env, C, `pay:${pay}`);
}
const call = (env, p, body, h = {}) => app.fetch(new Request('https://x/api/' + p, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...h } } : { headers: h }), env);
const hook = async (env, value) => { const raw = JSON.stringify({ entry: [{ changes: [{ value }] }] }); return app.fetch(new Request('https://x/webhook/whatsapp', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=' + await hmac(raw, 'k') } }), env); };
async function withFetch(fn, run) { const old = globalThis.fetch; globalThis.fetch = fn; try { return await run(); } finally { globalThis.fetch = old; } }
const reply = (o, status = 200) => new Response(JSON.stringify(o), { status });

test('pickup order, note, accept, ready, collected, paid', async () => {
  const env = await setup(); await order(env, { note: 'no onions' });
  let [o] = await orders(env); assert.equal(o.total, 4800); assert.equal(o.no, 1001); assert.equal(o.note, 'no onions'); assert.equal(o.vat, 626);
  assert.match((await last(env, S1)).text, /no onions/);
  await tap(env, S1, 's:accept:1'); assert.match((await last(env, C)).text, /confirmed/);
  await tap(env, S1, 's:ready:1'); assert.match((await last(env, C)).text, /collect/);
  await tap(env, S1, 's:done:1'); await tap(env, S1, 's:paid:1');
  [o] = await orders(env); assert.equal(o.status, 'done'); assert.equal(o.paid, 1); assert.ok(o.accepted_at);
});
test('delivery area sets the fee and minimum; rider gets it and delivers', async () => {
  const env = await setup(); await order(env, { get: 'delivery' });
  let [o] = await orders(env); assert.equal(o.total, 5800); assert.equal(o.zone, 'Olaya');
  await tap(env, RD, 's:done:1'); assert.equal((await orders(env))[0].status, 'new');
  await tap(env, S1, 's:accept:1'); await tap(env, S1, 's:ready:1'); await tap(env, S1, 's:rider:1');
  await tap(env, S1, (await last(env, S1)).list.rows[0].id);
  assert.match((await last(env, C)).text, /Kamran/); assert.match((await last(env, RD)).text, /T1001/);
  await tap(env, RD, 's:done:1'); assert.equal((await orders(env))[0].status, 'done');
  await tap(env, C, 'add:7:1'); await tap(env, C, 'zone:2'); assert.match((await last(env, C)).text, /minimum/);
});
test('extras change the price and stay separate in the cart', async () => {
  const env = await setup(); await tap(env, C, 'var:4'); await tap(env, C, 'ex:4:3'); await tap(env, C, 'exd:4'); await type(env, C, '2'); await tap(env, C, 'add:4:1');
  const x = (await last(env, C)).text; assert.match(x, /2 × Chicken biryani \(Single\) \+ Extra raita: SAR 44.00/); assert.match(x, /1 × Chicken biryani \(Single\): SAR 19.00/);
});
test('order again and customer cancel', async () => {
  const env = await setup(); await order(env); await tap(env, C, 'orders'); assert.equal((await last(env, C)).buttons[0].id, 'cancel:1');
  await inbound(await context(env, 1), '966522222222', 'Other', { id: 'cancel:1', text: '' }); assert.equal((await orders(env))[0].status, 'new');
  await tap(env, C, 'cancel:1'); assert.equal((await orders(env))[0].status, 'cancelled'); assert.match((await last(env, S1)).text, /cancelled by the customer/);
  await tap(env, C, 'again'); assert.match((await last(env, C)).text, /2 × Chicken tikka/);
});
test('customer can reach a person, staff reply from WhatsApp, bot stays quiet', async () => {
  const env = await setup(); await type(env, C, 'where is my parcel?'); assert.equal((await last(env, C)).buttons[0].id, 'talk');
  await tap(env, C, 'talk'); assert.match((await last(env, S1)).text, /where is my parcel/);
  await tap(env, S1, `s:reply:${C}`); await type(env, S1, 'On its way!'); assert.equal((await last(env, C)).text, 'On its way!');
  const n = (await sent(env, C)).length; await type(env, C, 'biryani thanks'); assert.equal((await sent(env, C)).length, n + 1); assert.doesNotMatch((await last(env, C)).text, /Found/);
  await type(env, C, 'menu'); assert.ok((await last(env, C)).list);
  await env.DB.prepare("UPDATE sessions SET last_in_at='2020-01-01T00:00:00Z'").bind().run();
  env.DEMO_MODE = 'false'; assert.equal(await sendReply(await context(env, 1), C, 'hi'), 'window');
});
test('languages: detected, complete, and inside WhatsApp limits', async () => {
  assert.equal(detect('مرحبا'), 'ar'); assert.equal(detect('مینو'), 'ur'); assert.equal(detect('hi'), 'en');
  for (const l of ['ar', 'ur']) {
    assert.deepEqual(Object.keys(T[l]).sort(), Object.keys(T.en).sort());
    for (const k of Object.keys(T.en)) assert.deepEqual((T[l][k].match(/\{\w+\}/g) || []).sort(), (T.en[k].match(/\{\w+\}/g) || []).sort(), `${l}.${k}`);
  }
  for (const l of Object.keys(T)) for (const [k, v] of Object.entries(T[l])) if (/^bs?_/.test(k)) assert.ok([...v.replace('{code}', 'T1001')].length <= 20, `${l}.${k}`);
  const env = await setup(); await type(env, C, 'مرحبا'); assert.match((await last(env, C)).text, /أهلاً/); await tap(env, C, 'lang:ur'); assert.match((await last(env, C)).text, /خوش آمدید/);
});
test('escalation goes staff 1, staff 2, owner, then stops; riders are skipped', async () => {
  const env = await setup(); await order(env); const at = m => new Date(Date.now() + m * 60000);
  assert.equal(await escalate(env, at(4)), 0);
  assert.equal(await escalate(env, at(5.1)), 1); assert.match((await last(env, S2)).text, /T1001/);
  assert.equal(await escalate(env, at(10.2)), 1); assert.match((await last(env, OW)).text, /T1001/);
  assert.equal(await escalate(env, at(60)), 0); assert.equal(await last(env, RD), undefined);
});
test('first Accept wins; steps cannot be skipped; customers cannot act as staff; double tap is one order', async () => {
  const env = await setup(); await order(env); await tap(env, C, 'pay:cash'); assert.equal((await orders(env)).length, 1);
  await tap(env, C, 's:accept:1'); assert.equal((await orders(env))[0].status, 'new');
  const t = await context(env, 1); assert.ok((await act(t, 1, 'done', 'x')).error); assert.ok((await act(t, 1, 'constructor', 'x')).error);
  await tap(env, S2, 's:accept:1'); await tap(env, S1, 's:accept:1'); assert.match((await last(env, S1)).text, /already.*Sana/);
});
test('a message Meta later fails to deliver moves the order on and raises an alert', async () => {
  const env = await setup({ DEMO_MODE: 'false', WHATSAPP_APP_SECRET: 'k', WHATSAPP_TOKEN: 'tok', ADMIN_PASSWORD: 'pw' });
  await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  let n = 0; await withFetch(async () => reply({ messages: [{ id: 'w' + ++n }] }), async () => {
    await order(env);
    const m = await env.DB.prepare('SELECT wamid FROM messages WHERE phone=?').bind(S1).first();
    await hook(env, { metadata: { phone_number_id: '111' }, statuses: [{ id: m.wamid, status: 'failed', errors: [{ code: 131047, title: 'Re-engagement message' }] }] });
  });
  assert.match((await last(env, S2)).text, /T1001/);
  assert.match((await env.DB.prepare('SELECT error FROM messages WHERE phone=? AND error IS NOT NULL').bind(S1).first()).error, /131047/);
});
test('online payment is confirmed only when Moyasar itself says so', async () => {
  const env = await setup({ DEMO_MODE: 'false', WHATSAPP_TOKEN: 'tok', PUBLIC_URL: 'https://shop.example' });
  await env.DB.prepare("UPDATE tenants SET wa_phone_id='111',pay_key=? WHERE id=1").bind(await seal(env, 'sk_test_abcdefghijk')).run();
  let status = 'initiated', amount = 4800, made;
  await withFetch(async (u, o) => {
    if (!String(u).includes('moyasar')) return reply({ messages: [{ id: 'w' }] });
    assert.equal(o.headers.Authorization, 'Basic ' + btoa('sk_test_abcdefghijk:'));
    if (o.method === 'POST') { made = JSON.parse(o.body); return reply({ id: 'inv1', url: 'https://pay.example/inv1' }); }
    return reply({ id: 'inv1', status, amount, currency: 'SAR' });
  }, async () => {
    await order(env, { pay: 'link' }); assert.equal(made.amount, 4800); assert.match((await last(env, C)).text, /pay\.example/);
    const cb = () => app.fetch(new Request('https://x/pay/moyasar/1', { method: 'POST', body: '{"status":"paid"}' }), env);
    await cb(); assert.equal((await orders(env))[0].paid, 0);
    status = 'paid'; amount = 100; await cb(); assert.equal((await orders(env))[0].paid, 0);
    amount = 4800; await pollPayments(env); assert.equal((await orders(env))[0].paid, 1); assert.match((await last(env, C)).text, /Payment received/);
  });
});
test('opening hours, including past midnight', () => {
  const s = { ...DEFAULTS, hours_on: '1', hours: JSON.stringify(Array(7).fill({ on: 1, from: '18:00', to: '02:00' })) };
  assert.equal(isOpen(s, new Date('2026-12-29T17:00:00Z')), true); assert.equal(isOpen(s, new Date('2026-12-29T22:30:00Z')), true); assert.equal(isOpen(s, new Date('2026-12-29T10:00:00Z')), false);
  assert.equal(isOpen({ ...s, open: '0' }, new Date('2026-12-29T17:00:00Z')), false);
  assert.equal(dayStart('2026-12-29', 'Asia/Riyadh'), '2026-12-28T21:00:00.000Z'); assert.equal(dayStart('2026-07-01', 'Europe/London'), '2026-06-30T23:00:00.000Z');
});
test('closed shop and unavailable items block the order', async () => {
  const env = await setup(); await tap(env, C, 'add:1:1'); await conf(env, 'open', '0'); await tap(env, C, 'checkout'); assert.match((await last(env, C)).text, /closed/);
  await conf(env, 'open', '1'); await tap(env, C, 'get:pickup'); await tap(env, C, 'nonote'); await env.DB.prepare('UPDATE items SET available=0 WHERE id=1').bind().run();
  await tap(env, C, 'pay:cash'); assert.equal((await orders(env)).length, 0);
});
test('restaurants are fully separate', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw' }); await order(env);
  await tap(env, C, 'item:1', 2); assert.match((await last(env, C)).text, /no longer available/);
  const admin = { cookie: (await call(env, 'login', { email: 'admin', password: 'pw' })).headers.get('set-cookie').split(';')[0] };
  assert.equal((await call(env, 'users', { email: 'b@x.com', password: 'long-enough-1' }, { ...admin, 'x-tenant': '2' })).status, 200);
  const mgr = { cookie: (await call(env, 'login', { email: 'B@x.com', password: 'long-enough-1' })).headers.get('set-cookie').split(';')[0], 'x-tenant': '1' };
  const st = await (await call(env, 'state', null, mgr)).json(); assert.equal(st.tid, 2); assert.equal(st.orders.length, 0); assert.ok(!JSON.stringify(st).includes('"hash"'));
  assert.equal((await call(env, 'orders/1/accept', {}, mgr)).status, 409); assert.equal((await call(env, 'tenants', { name: 'x' }, mgr)).status, 403);
  await call(env, 'items/delete', { id: 1 }, mgr); assert.equal((await env.DB.prepare('SELECT deleted FROM items WHERE id=1').bind().first()).deleted, 0);
  assert.equal((await call(env, 'items', { id: 1, name: 'h', category: 'c', variants: [{ price: 1 }] }, mgr)).status, 400);
  await env.DB.prepare('UPDATE tenants SET active=0 WHERE id=2').bind().run(); assert.equal((await call(env, 'state', null, mgr)).status, 401);
});
test('sign-in locks after five wrong tries, and fails closed when not set up', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw', DEMO_MODE: 'false' });
  assert.equal((await call(env, 'state')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await call(env, 'login', { email: 'admin', password: 'no' })).status, 401);
  assert.equal((await call(env, 'login', { email: 'admin', password: 'pw' })).status, 429);
  assert.equal((await call(env, 'me', null, { cookie: 'tayyar=0.9999999999999.bad' })).status, 401);
  delete env.ADMIN_PASSWORD; assert.equal((await call(env, 'login', { email: 'admin', password: '' })).status, 503); assert.equal((await call(env, 'me')).status, 401);
});
test('webhook: signature, unknown numbers, repeats', async () => {
  const env = await setup({ WHATSAPP_APP_SECRET: 'k' }); await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  assert.equal((await app.fetch(new Request('https://x/webhook/whatsapp', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=bad' } }), env)).status, 401);
  const v = id => ({ metadata: { phone_number_id: id }, contacts: [{ wa_id: C, profile: { name: 'Ali' } }], messages: [{ id: 'm1', from: C, type: 'text', text: { body: 'hi' } }] });
  await hook(env, v('999')); assert.equal((await sent(env, C)).length, 0); await hook(env, v('111')); await hook(env, v('111')); assert.equal((await sent(env, C)).length, 1);
});
test('report, export, search, refund, tidy, secrets', async () => {
  const env = await setup(), h = { 'x-tenant': '1' }; await order(env); await order(env, { note: '=1+1' });
  const t = await context(env, 1); await act(t, 1, 'accept', 'x'); await act(t, 1, 'paid', 'x'); await act(t, 1, 'cancel', 'x'); assert.match((await last(env, C)).text, /refund/);
  assert.equal((await act(t, 1, 'refunded', 'x')).order.paid, 2);
  const day = (await (await call(env, 'state', null, h)).json()).today, r = await (await call(env, `report?from=${day}&to=${day}`, null, h)).json();
  assert.equal(r.orders, 1); assert.equal(r.lost, 1); assert.equal(r.total, 4800); assert.equal(r.top[0].qty, 2);
  const csv = await (await call(env, `export?from=${day}&to=${day}`, null, h)).text(); assert.match(csv, /"'=1\+1"/); assert.equal(cell('a"b'), '"a""b"');
  assert.equal((await (await call(env, 'search?q=T1002', null, h)).json()).orders.length, 1);
  assert.equal((await call(env, 'report?from=2020-01-01&to=2026-01-01', null, h)).status, 400);
  await tidy(env, -1); assert.equal((await sent(env, C)).length, 0);
  assert.equal(await unseal(env, await seal(env, 'secret')), 'secret');
});
test('messages respect WhatsApp limits', () => {
  const g = toGraph('1', { text: 'x'.repeat(2000), buttons: Array(5).fill({ id: 'a', title: 'a very long button title here' }) });
  assert.equal(g.interactive.action.buttons.length, 3); assert.ok(g.interactive.action.buttons[0].reply.title.length <= 20); assert.equal(g.interactive.body.text.length, 1024);
});
test('demo restaurant works on a live system, sends nothing, and never touches real data', async () => {
  const env = await setup({ DEMO_MODE: 'false', ADMIN_PASSWORD: 'pw' }); let calls = 0;
  const h = { cookie: (await call(env, 'login', { email: 'admin', password: 'pw' })).headers.get('set-cookie').split(';')[0] };
  await withFetch(async () => { calls++; return reply({}); }, async () => {
    const { id } = await (await call(env, 'tenants/sample', {}, h)).json(), th = { ...h, 'x-tenant': String(id) };
    const st = await (await call(env, 'state', null, th)).json();
    assert.equal(st.demo, true); assert.equal(st.items.length, 13); assert.equal(st.unread, 2); assert.equal(st.orders.filter(o => o.status === 'new').length, 2);
    for (const o of st.orders) assert.equal(o.total, o.items.reduce((n, i) => n + i.price * i.qty, 0) + o.fee);
    const from = new Date(Date.parse(st.today) - 13 * 864e5).toISOString().slice(0, 10), r = await (await call(env, `report?from=${from}&to=${st.today}`, null, th)).json();
    assert.ok(r.orders > 60 && r.days.length >= 13);
    assert.equal((await call(env, `orders/${st.orders.find(o => o.status === 'new').id}/accept`, {}, th)).status, 200);
    assert.equal((await call(env, 'sim', { phone: C, text: 'hi' }, th)).status, 200); assert.equal((await call(env, 'sim', { phone: C, text: 'hi' }, { ...h, 'x-tenant': '1' })).status, 404);
    assert.equal((await call(env, 'tenants', { id, name: 'x', active: true, wa_phone_id: '555' }, h)).status, 400);
    await call(env, 'tenants/sample', {}, h); assert.equal((await env.DB.prepare('SELECT COUNT(*) n FROM tenants').bind().first()).n, 3);
    await call(env, 'tenants/sample/delete', {}, h);
  });
  assert.equal(calls, 0);
  for (const k of ['tenants', 'orders', 'items']) assert.equal((await env.DB.prepare(`SELECT COUNT(*) n FROM ${k}`).bind().first()).n, { tenants: 2, orders: 0, items: 7 }[k], k);
});
test('connection check reports real problems and never leaks a secret', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw', DEMO_MODE: 'false', WHATSAPP_APP_SECRET: 'k', WHATSAPP_VERIFY_TOKEN: 'verify-me' });
  const h = { cookie: (await call(env, 'login', { email: 'admin', password: 'pw' })).headers.get('set-cookie').split(';')[0] };
  const run = async () => { const r = await (await call(env, 'checks', null, h)).json(); return { r, of: (n, g) => r.find(c => c.name === n && (!g || c.group === g)) }; };
  let { of } = await run(); assert.equal(of('Webhook address').state, 'bad'); assert.equal(of('Incoming messages').state, 'bad'); assert.equal(of('Timer for unanswered orders').state, 'bad');
  await app.fetch(new Request('https://x/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=1'), env);
  await app.fetch(new Request('https://x/webhook/whatsapp', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=bad' } }), env);
  ({ of } = await run()); assert.match(of('Incoming messages').text, /signature/);
  await new Promise(r => setTimeout(r, 3)); await hook(env, { metadata: { phone_number_id: '99999' } });
  let job; app.scheduled({ scheduledTime: Date.parse('2026-01-01T00:05:00Z') }, env, { waitUntil: p => job = p }); await job;
  await env.DB.prepare("UPDATE tenants SET wa_phone_id='111',wa_token=?,pay_key=? WHERE id=1").bind(await seal(env, 'tok-secret'), await seal(env, 'sk_test_abcdefghijk')).run();
  await withFetch(async u => String(u).includes('moyasar') ? reply({ invoices: [] }) : reply({ display_phone_number: '+1 555', verified_name: 'Test' }), async () => {
    const x = await run(); of = x.of; assert.ok(!/tok-secret|abcdefghijk|verify-me/.test(JSON.stringify(x.r)));
  });
  assert.equal(of('Incoming messages').state, 'ok'); assert.match(of('Number without a restaurant').text, /99999/); assert.equal(of('Timer for unanswered orders').state, 'ok');
  assert.match(of('WhatsApp number', 'Demo Kitchen').text, /\+1 555/); assert.match(of('Online payment', 'Demo Kitchen').text, /test mode/);
  await withFetch(async () => reply({ error: { code: 190 } }, 401), async () => { ({ of } = await run()); }); assert.match(of('WhatsApp number', 'Demo Kitchen').text, /expired/);
  assert.equal((await call(env, 'checks')).status, 401);
});

const signIn = async (env, email, password) => ({ cookie: (await call(env, 'login', { email, password })).headers.get('set-cookie').split(';')[0] });
const live = extra => setup({ DEMO_MODE: 'false', ADMIN_PASSWORD: 'pw', WHATSAPP_APP_SECRET: 'k', WHATSAPP_TOKEN: 'tok', ...extra });
const say = (id, text = 'hi') => ({ metadata: { phone_number_id: '111' }, messages: [{ id, from: C, type: 'text', text: { body: text } }] });
test('passwords use Argon2id, and older logins are upgraded on sign-in', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw' }), a = await signIn(env, 'admin', 'pw');
  await call(env, 'users', { email: 'n@x.com', password: 'long-enough-1' }, { ...a, 'x-tenant': '1' });
  const hash = async e => (await env.DB.prepare('SELECT hash FROM users WHERE email=?').bind(e).first()).hash;
  assert.match(await hash('n@x.com'), /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  const salt = 'ab'.repeat(16); await env.DB.prepare('INSERT INTO users(tenant_id,email,salt,hash) VALUES(1,?,?,?)').bind('old@x.com', salt, await oldHash('old-password-1', salt)).run();
  assert.equal((await call(env, 'login', { email: 'old@x.com', password: 'wrong-password' })).status, 401);
  const old = await signIn(env, 'old@x.com', 'old-password-1'); assert.match(await hash('old@x.com'), /^\$argon2id/);
  assert.equal((await call(env, 'state', null, old)).status, 200); assert.equal((await call(env, 'login', { email: 'old@x.com', password: 'old-password-1' })).status, 200);
});
test('staff logins can work orders but not see sales or change settings', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw' }); await order(env);
  await call(env, 'users', { email: 's@x.com', password: 'long-enough-1', role: 'staff' }, { ...await signIn(env, 'admin', 'pw'), 'x-tenant': '1' });
  const s = await signIn(env, 's@x.com', 'long-enough-1'), st = await (await call(env, 'state', null, s)).json();
  assert.equal(st.sum, null); assert.deepEqual(st.users, []);
  assert.equal((await call(env, 'orders/1/accept', {}, s)).status, 200); assert.equal((await call(env, 'items/available', { id: 1, available: false }, s)).status, 200);
  for (const [p, b] of [['settings', { open: '0' }], ['items', {}], ['users', {}], ['staff', {}], ['orders/1/refunded', {}], ['report?from=2026-01-01&to=2026-01-02'], ['export?from=2026-01-01&to=2026-01-02'], ['backup'], ['checks'], ['tenants', {}]]) assert.equal((await call(env, p, b, s)).status, 403, p);
});
test('the same idempotency key does the work once and repeats the first answer', async () => {
  const env = await setup(), h = { 'x-tenant': '1', 'idempotency-key': 'abcd-1234-efgh' }, body = { name: 'Zed', phone: '966500000077', role: 'staff', position: 3 };
  const [a, b] = await Promise.all([call(env, 'staff', body, h), call(env, 'staff', body, h)]); assert.ok([200, 409].includes(b.status)); assert.equal(a.status, 200);
  const again = await call(env, 'staff', body, h); assert.equal(again.status, 200); assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.equal((await call(env, 'staff', body, { ...h, 'idempotency-key': 'another-key-1' })).status, 400);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM staff WHERE name='Zed'").bind().first()).n, 1);
});
test('when WhatsApp is down: order is kept, calls pause, messages are sent later in full', async () => {
  const env = await live(); await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  let calls = 0; await withFetch(async () => { calls++; return reply({}, 503); }, async () => { await order(env); });
  assert.equal((await orders(env)).length, 1); assert.equal(calls, 5); // the circuit opened after five failures
  assert.equal((await orders(env))[0].staff_id, 1); // an outage does not rush the order through the whole team
  const waiting = (await env.DB.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='send' AND state='wait'").bind().first()).n; assert.ok(waiting > 5);
  await env.DB.prepare('UPDATE circuits SET open_until=?').bind('2020-01-01T00:00:00Z').run(); await new Promise(r => setTimeout(r, 3100));
  let n = 0; await withFetch(async () => reply({ messages: [{ id: 'w' + ++n }] }), async () => { for (let i = 0; i < 4; i++) await runJobs(env, HANDLERS, null, new Date(Date.now() + 60000)); });
  assert.equal(n, waiting); assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM messages WHERE dir='out' AND wamid IS NULL").bind().first()).n, 0);
  assert.equal(await env.DB.prepare('SELECT * FROM circuits').bind().first(), null);
});
test('a message that can never be delivered ends as a warning and moves the order on', async () => {
  const env = await live(); await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  await withFetch(async () => reply({}, 500), async () => { await order(env); for (let i = 1; i <= 5; i++) { await env.DB.prepare("UPDATE jobs SET run_at='2020-01-01T00:00:00Z' WHERE state='wait'").bind().run(); for (let k = 0; k < 4; k++) await runJobs(env, HANDLERS); } });
  assert.ok((await env.DB.prepare("SELECT COUNT(*) n FROM jobs WHERE state='dead'").bind().first()).n > 0);
  assert.ok((await env.DB.prepare('SELECT COUNT(*) n FROM messages WHERE error IS NOT NULL').bind().first()).n > 0); assert.notEqual((await orders(env))[0].staff_id, 1);
});
test('the webhook answers before the work is done, and a failed message is retried', async () => {
  const env = await setup({ WHATSAPP_APP_SECRET: 'k' }); await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  const raw = JSON.stringify({ entry: [{ changes: [{ value: say('q1') }] }] }); let work;
  const res = await app.fetch(new Request('https://x/webhook/whatsapp', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=' + await hmac(raw, 'k') } }), env, { waitUntil: p => work = p });
  assert.equal(res.status, 200); await work; assert.equal((await sent(env, C)).length, 1);
  let tries = 0; const bad = { ...HANDLERS, inbound: { run: async (...a) => { if (++tries === 1) throw new Error('hiccup'); return HANDLERS.inbound.run(...a); } } };
  await addJob(env.DB, 'inbound', { tid: 1, phone: C, name: 'Ali', msg: { id: '', text: 'hi' } }, { key: 'msg:q2' }); assert.equal(await addJob(env.DB, 'inbound', {}, { key: 'msg:q2' }), null);
  await runJobs(env, bad); assert.equal((await sent(env, C)).length, 1); await runJobs(env, bad, null, new Date(Date.now() + 120000)); assert.equal((await sent(env, C)).length, 2);
});
test('one phone cannot flood the bot', async () => {
  const env = await setup({ WHATSAPP_APP_SECRET: 'k' }); await env.DB.prepare("UPDATE tenants SET wa_phone_id='111' WHERE id=1").bind().run();
  for (let i = 0; i < 45; i++) await hook(env, say('f' + i)); assert.equal((await sent(env, C)).length, 40);
});
test('SQL typed by a customer or a manager is only ever text', async () => {
  const env = await setup(), evil = "x'); DROP TABLE orders;--"; await order(env, { note: evil }); assert.equal((await orders(env))[0].note, evil);
  await type(env, C, evil); assert.equal((await (await call(env, 'search?q=' + encodeURIComponent("' OR 1=1 --"), null, { 'x-tenant': '1' })).json()).orders.length, 0); assert.equal((await orders(env)).length, 1);
});
test('menu cache is fresh right after a change; unchanged state is not sent again', async () => {
  const env = await setup(), h = { 'x-tenant': '1' }; await tap(env, C, 'cat:1:0'); assert.equal((await last(env, C)).list.rows.length, 2);
  await call(env, 'items/available', { id: 1, available: false }, h); await tap(env, C, 'cat:1:0'); assert.equal((await last(env, C)).list.rows.length, 1);
  const a = await call(env, 'state', null, h), t = a.headers.get('etag'); assert.equal((await call(env, 'state', null, { ...h, 'if-none-match': t })).status, 304);
  await call(env, 'items/available', { id: 1, available: true }, h); assert.equal((await call(env, 'state', null, { ...h, 'if-none-match': t })).status, 200);
});
test('chats come in pages; backup leaves secrets out; health reports the database', async () => {
  const env = await setup(), h = { 'x-tenant': '1' }; for (let i = 0; i < 25; i++) await inbound(await context(env, 1), '9665222222' + (10 + i), 'P' + i, { id: '', text: 'hi' });
  const p = await (await call(env, 'chats?show=20', null, h)).json(); assert.equal(p.chats.length, 20); assert.equal(p.more, true); assert.equal((await (await call(env, 'chats?show=60', null, h)).json()).chats.length, 25);
  await env.DB.prepare("UPDATE tenants SET wa_token='TOPSECRET',pay_key='TOPSECRET' WHERE id=1").bind().run();
  const b = await (await call(env, 'backup', null, h)).text(); assert.ok(!/TOPSECRET|argon2|"users"/.test(b)); assert.equal(JSON.parse(b).items.length, 6); assert.equal(JSON.parse(b).staff.every(x => x.tenant_id === 1), true);
  assert.equal((await app.fetch(new Request('https://x/health'), env)).status, 200);
  assert.equal((await app.fetch(new Request('https://x/health'), { DB: { prepare() { throw new Error('down'); } } })).status, 500);
});
