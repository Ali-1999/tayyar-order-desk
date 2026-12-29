import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, seed } from '../localdb.mjs';
import app, { inbound } from '../src/index.mjs';
import { escalate, act } from '../src/orders.mjs';
import { toGraph } from '../src/whatsapp.mjs';
import { hmac } from '../src/util.mjs';

const C = '966511111111', S1 = '966500000001', S2 = '966500000002', OW = '966500000009';
async function setup(extra = {}) { const env = { DB: openDb(), DEMO_MODE: 'true', ...extra }; await seed(env.DB); return env; }
const tap = (env, p, id) => inbound(env, p, 'Ali', { id, text: '' });
const type = (env, p, text) => inbound(env, p, 'Ali', { id: '', text });
const last = async (env, p) => JSON.parse((await env.DB.prepare("SELECT payload FROM messages WHERE phone=? AND dir='out' ORDER BY id DESC").bind(p).first()).payload);
const orders = async env => (await env.DB.prepare('SELECT * FROM orders').bind().all()).results;
async function order(env, get = 'pickup') {
  await type(env, C, 'hi'); await tap(env, C, 'menu'); await tap(env, C, 'cat:1:0'); await tap(env, C, 'item:1'); await tap(env, C, 'var:1'); await tap(env, C, 'add:1:2');
  await tap(env, C, 'checkout'); await tap(env, C, `get:${get}`);
  if (get === 'delivery') await type(env, C, 'Olaya Street, building 12');
  await tap(env, C, 'pay:cash');
}
test('customer orders in chat, staff accepts, ready, picked up, paid', async () => {
  const env = await setup(); await order(env);
  let [o] = await orders(env);
  assert.equal(o.total, 4800); assert.equal(o.name, 'Ali');
  assert.deepEqual((await last(env, S1)).buttons.map(b => b.title), ['Accept', 'Reject']);
  await tap(env, S1, 's:accept:1'); assert.match((await last(env, C)).text, /confirmed/);
  await tap(env, S1, 's:ready:1'); assert.match((await last(env, C)).text, /collect/);
  await tap(env, S1, 's:done:1'); await tap(env, S1, 's:paid:1');
  [o] = await orders(env); assert.equal(o.status, 'done'); assert.equal(o.paid, 1);
});
test('delivery takes an address and adds the fee', async () => {
  const env = await setup(); await order(env, 'delivery');
  const [o] = await orders(env); assert.equal(o.total, 5800); assert.match(o.address, /Olaya/);
});
test('typed quantity and search work', async () => {
  const env = await setup();
  await type(env, C, 'biryani'); assert.equal((await last(env, C)).list.rows[0].title, 'Chicken biryani');
  await tap(env, C, 'var:4'); await type(env, C, '7'); assert.match((await last(env, C)).text, /7 × Chicken biryani/);
  await tap(env, C, 'var:4'); await type(env, C, '999'); assert.match((await last(env, C)).text, /1 to 50/);
});
test('double tap on pay makes one order', async () => {
  const env = await setup(); await order(env); await tap(env, C, 'pay:cash'); assert.equal((await orders(env)).length, 1);
});
test('unanswered order moves staff 1, staff 2, owner, then stops', async () => {
  const env = await setup(); await order(env);
  const t = m => new Date(Date.now() + m * 60000);
  assert.equal(await escalate(env, t(4)), 0);
  assert.equal(await escalate(env, t(5.1)), 1); assert.match((await last(env, S2)).text, /T1001/);
  assert.equal(await escalate(env, t(10.2)), 1); assert.match((await last(env, OW)).text, /T1001/);
  assert.equal(await escalate(env, t(60)), 0);
});
test('only the first Accept wins and accepted orders do not escalate', async () => {
  const env = await setup(); await order(env);
  await tap(env, S2, 's:accept:1'); await tap(env, S1, 's:accept:1');
  assert.match((await last(env, S1)).text, /already accepted \(Sana\)/);
  assert.equal(await escalate(env, new Date(Date.now() + 9e6)), 0);
});
test('steps cannot be skipped and customers cannot use staff actions', async () => {
  const env = await setup(); await order(env);
  assert.ok((await act(env, 1, 'done', 'x')).error); assert.ok((await act(env, 1, 'constructor', 'x')).error);
  await tap(env, C, 's:accept:1'); assert.equal((await orders(env))[0].status, 'new');
});
test('closed shop and unavailable items block checkout', async () => {
  const env = await setup(); await tap(env, C, 'add:1:1');
  await env.DB.prepare("INSERT INTO settings VALUES('open','0')").bind().run();
  await tap(env, C, 'checkout'); assert.match((await last(env, C)).text, /closed/);
  await env.DB.prepare("UPDATE settings SET value='1' WHERE key='open'").bind().run();
  await tap(env, C, 'get:pickup'); await env.DB.prepare('UPDATE items SET available=0 WHERE id=1').bind().run();
  await tap(env, C, 'pay:cash'); assert.equal((await orders(env)).length, 0);
});
test('messages respect WhatsApp limits', () => {
  const g = toGraph('1', { text: 'x'.repeat(2000), buttons: Array(5).fill({ id: 'a', title: 'a very long button title here' }) });
  assert.equal(g.interactive.action.buttons.length, 3); assert.ok(g.interactive.action.buttons[0].reply.title.length <= 20); assert.equal(g.interactive.body.text.length, 1024);
});
test('webhook needs a valid signature and ignores repeats', async () => {
  const env = await setup({ WHATSAPP_APP_SECRET: 'k' });
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: C, profile: { name: 'Ali' } }], messages: [{ id: 'm1', from: C, type: 'text', text: { body: 'hi' } }] } }] }] });
  const hit = sig => app.fetch(new Request('https://x/webhook/whatsapp', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig } }), env);
  assert.equal((await hit('sha256=bad')).status, 401);
  const good = 'sha256=' + await hmac(raw, 'k'); await hit(good); await hit(good);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM messages WHERE dir='out'").bind().first()).n, 1);
});
test('dashboard is locked without the password, and simulator is off when live', async () => {
  const env = await setup({ ADMIN_PASSWORD: 'pw', DEMO_MODE: 'false' });
  const go = (p, body, cookie = '') => app.fetch(new Request('https://x/api/' + p, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', cookie } } : { headers: { cookie } }), env);
  assert.equal((await go('state')).status, 401); assert.equal((await go('login', { password: 'no' })).status, 401);
  const cookie = (await go('login', { password: 'pw' })).headers.get('set-cookie').split(';')[0];
  assert.equal((await go('state', null, cookie)).status, 200); assert.equal((await go('sim', { phone: C, text: 'hi' }, cookie)).status, 404);
  assert.equal((await go('state', null, 'tayyar=9999999999999.bad')).status, 401);
  delete env.ADMIN_PASSWORD; assert.equal((await go('state')).status, 401);
});
