// A practice restaurant with invented people and orders. Nothing in it is ever sent to WhatsApp.
import { now, localDay, dayStart, vatOf, DEFAULTS } from './util.mjs';

const NAME = 'Demo Restaurant', TZ = 'Asia/Riyadh';
const MENU = {
  Grills: [['Chicken tikka plate', 'Six pieces, bread and salad', [['Regular', 2400], ['Family', 6500]], [['Extra bread', 200]]], ['Seekh kebab', 'Four skewers with mint sauce', [['', 2800]], [['Extra bread', 200], ['Extra sauce', 100]]], ['Mixed grill', 'For two to share', [['', 7200]]]],
  Rice: [['Chicken biryani', 'Served with raita', [['Single', 1900], ['Double', 3400]], [['Extra raita', 300], ['Boiled egg', 200]]], ['Mutton pulao', 'Slow cooked', [['', 3200]]], ['Kabsa', 'Half chicken with rice', [['', 2900]]]],
  Wraps: [['Chicken shawarma', 'Garlic sauce and pickles', [['Regular', 900], ['Large', 1400]], [['Extra cheese', 300]]], ['Falafel wrap', '', [['', 800]]]],
  Drinks: [['Karak tea', '', [['Small', 300], ['Large', 500]]], ['Mint lemonade', 'Fresh and cold', [['', 900]]], ['Laban', '', [['', 400]]]],
  Desserts: [['Kunafa', 'Warm, with syrup', [['', 1800]]], ['Umm Ali', '', [['', 1600]]]]
};
const STAFF = [['Bilal', '966500000001', 'staff', 1, 'en'], ['Sana', '966500000002', 'staff', 2, 'ur'], ['Owner', '966500000009', 'owner', 1, 'en'], ['Kamran', '966500000005', 'rider', 1, 'ur'], ['Yousef', '966500000006', 'rider', 2, 'ar']];
const ZONES = [['Olaya', 1000, 2000], ['Malaz', 1500, 4000], ['Sulai', 2000, 5000]];
const PEOPLE = ['Ahmed', 'Fatima', 'Omar', 'Noura', 'Hassan', 'Layla', 'Imran', 'Sara', 'Khalid', 'Maryam', 'Usman', 'Huda'];
const NOTES = ['No onions please', 'Less spicy', 'Call when you arrive', 'Extra napkins'];

export async function removeSample(db) {
  const { results } = await db.prepare('SELECT id FROM tenants WHERE demo=1').bind().all();
  for (const { id } of results) {
    for (const k of ['variants', 'addons']) await db.prepare(`DELETE FROM ${k} WHERE item_id IN (SELECT id FROM items WHERE tenant_id=?)`).bind(id).run();
    for (const k of ['items', 'categories', 'zones', 'staff', 'sessions', 'orders', 'messages', 'settings', 'users']) await db.prepare(`DELETE FROM ${k} WHERE tenant_id=?`).bind(id).run();
    await db.prepare('DELETE FROM tenants WHERE id=? AND demo=1').bind(id).run();
  }
}

export async function addSample(db, at = Date.now()) {
  await removeSample(db);
  const tid = (await db.prepare('INSERT INTO tenants(name,demo,created_at) VALUES(?,1,?) RETURNING id').bind(NAME, now()).first()).id;
  const s = { ...DEFAULTS, business: NAME, tz: TZ, pay_transfer: '1', transfer_details: 'Demo Bank (example only)', pay_link: '1', link_template: 'https://example.com/pay?amount={amount}&order={order}', vat_number: '300000000000003', address: 'Example Street, Riyadh' };
  // One JSON parameter per table keeps this well inside Cloudflare's free query limit.
  const put = (table, cols, rows, exprs = {}) => db.prepare(`INSERT INTO ${table}(tenant_id,${cols.join(',')}) SELECT ?1,${cols.map((c, i) => exprs[c] || `json_extract(value,'$[${i}]')`).join(',')} FROM json_each(?2)`).bind(tid, JSON.stringify(rows)).run();
  const kids = (table, rows) => db.prepare(`INSERT INTO ${table}(item_id,name,price) SELECT (SELECT id FROM items WHERE tenant_id=?1 AND name=json_extract(value,'$[0]')),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?2)`).bind(tid, JSON.stringify(rows)).run();
  const items = Object.entries(MENU).flatMap(([c, l]) => l.map(i => [c, ...i]));
  await put('settings', ['key', 'value'], Object.entries(s));
  await put('categories', ['name'], Object.keys(MENU).map(c => [c]));
  await put('items', ['category_id', 'name', 'description'], items.map(i => i.slice(0, 3)), { category_id: "(SELECT id FROM categories WHERE tenant_id=?1 AND name=json_extract(value,'$[0]'))" });
  await kids('variants', items.flatMap(i => i[3].map(v => [i[1], ...v])));
  await kids('addons', items.flatMap(i => (i[4] || []).map(v => [i[1], ...v])));
  await put('zones', ['name', 'fee', 'min_order'], ZONES);
  await put('staff', ['name', 'phone', 'role', 'position', 'lang'], STAFF);
  const vs = (await db.prepare('SELECT v.id,v.name AS size,v.price,i.name FROM variants v JOIN items i ON i.id=v.item_id WHERE i.tenant_id=? ORDER BY v.id').bind(tid).all()).results;
  const team = Object.fromEntries((await db.prepare('SELECT id,name FROM staff WHERE tenant_id=?').bind(tid).all()).results.map(p => [p.name, p.id]));

  let seed = 7;
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = l => l[rnd(l.length)];
  const plan = [];
  for (let d = 13; d >= 1; d--) {
    const start = Date.parse(dayStart(localDay(new Date(at - d * 864e5).toISOString(), TZ), TZ));
    for (let i = 0, n = 5 + rnd(6); i < n; i++) plan.push([start + (12 * 60 + rnd(11 * 60)) * 60000, rnd(12) === 0 ? pick(['cancelled', 'rejected']) : 'done']);
  }
  for (const [mins, status] of [[55, 'done'], [47, 'done'], [38, 'out'], [31, 'ready'], [22, 'accepted'], [14, 'accepted'], [3, 'new'], [1, 'new']]) plan.push([at - mins * 60000, status]);
  plan.sort((a, b) => a[0] - b[0]);
  const orders = plan.map(([ms, status], n) => {
    const who = rnd(PEOPLE.length), lines = new Map();
    for (let i = 0, k = 1 + rnd(3); i < k; i++) { const v = pick(vs); if (!lines.has(v.id)) lines.set(v.id, { v: v.id, a: [], name: v.size ? `${v.name} (${v.size})` : v.name, price: v.price, qty: 1 + rnd(2) }); }
    const list = [...lines.values()], sub = list.reduce((x, l) => x + l.price * l.qty, 0), zone = status === 'out' ? ZONES[0] : ZONES.find(z => z[2] <= sub), del = status === 'out' || (status !== 'ready' && !!zone && rnd(2) === 0);
    const total = sub + (del ? zone[1] : 0), iso = m => new Date(ms + m * 60000).toISOString(), hand = pick(['Bilal', 'Bilal', 'Sana']), took = 1 + rnd(4), rider = del && ['out', 'done'].includes(status) ? pick(['Kamran', 'Yousef']) : null;
    const h = [{ at: iso(0), what: 'Order placed' }], live = !['new', 'rejected', 'cancelled'].includes(status);
    if (live) h.push({ at: iso(took), what: `Accepted by ${hand}` });
    if (['ready', 'out', 'done'].includes(status)) h.push({ at: iso(took + 14), what: `Ready by ${hand}` });
    if (rider) h.push({ at: iso(took + 17), what: `Sent with ${rider} by ${hand}` });
    if (status === 'done') h.push({ at: iso(took + 30), what: `Done by ${rider || hand}` });
    if (status === 'rejected') h.push({ at: iso(took), what: `Rejected by ${hand}` });
    if (status === 'cancelled') h.push({ at: iso(1), what: 'Cancelled by customer' });
    return [1001 + n, `9665000001${String(who + 10)}`, PEOPLE[who], JSON.stringify(list), rnd(5) === 0 ? pick(NOTES) : '', del ? 'delivery' : 'pickup', del ? zone[0] : '', del ? `Example Street, building ${1 + rnd(40)}` : '', pick(['cash', 'cash', 'transfer', 'link']), status === 'done' ? 1 : 0, status, sub, total - sub, total, vatOf(total, s), team[hand], rider ? team[rider] : null,
      status === 'new' ? '' : status === 'cancelled' ? 'customer' : status === 'done' && rider ? rider : hand, JSON.stringify(h), iso(0), live ? iso(took) : null];
  });
  await put('orders', ['no', 'phone', 'name', 'items', 'note', 'fulfilment', 'zone', 'address', 'pay_method', 'paid', 'status', 'subtotal', 'fee', 'total', 'vat', 'staff_id', 'rider_id', 'handled_by', 'history', 'created_at', 'accepted_at'], orders);

  const t = m => new Date(at - m * 60000).toISOString();
  const chats = [['966500000110', 'Ahmed', 'en', 1, 1, [['in', 'hi', 9], ['out', 'You are now talking to our team. Type your message and we will reply here.', 8], ['in', 'Do you have a table for six tonight?', 6]]],
    ['966500000113', 'Noura', 'ar', 1, 1, [['in', 'هل يوجد توصيل إلى الملز؟', 18]]],
    ['966500000116', 'Imran', 'en', 0, 0, [['in', 'Can I get the biryani less spicy?', 95], ['out', 'Of course. Add it as a note when you order.', 92], ['in', 'Perfect, thank you!', 90]]]];
  await put('sessions', ['phone', 'name', 'lang', 'human', 'unread', 'last_in_at'], chats.map(c => [...c.slice(0, 5), t(c[5].filter(m => m[0] === 'in').at(-1)[2])]));
  await put('messages', ['phone', 'dir', 'payload', 'at'], chats.flatMap(c => c[5].map(m => [c[0], m[0], JSON.stringify({ text: m[1] }), t(m[2])])));
  return tid;
}
