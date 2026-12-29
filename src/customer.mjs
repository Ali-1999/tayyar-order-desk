import { getSettings, money, orderCode, PAY } from './util.mjs';
import { send } from './whatsapp.mjs';
import { routeNew } from './orders.mjs';

const MAX_QTY = 50;
const MENU = { id: 'menu', title: 'Browse menu' }, CART = { id: 'cart', title: 'View cart' }, MINE = { id: 'orders', title: 'My orders' };
const LIVE = 'i.available=1 AND i.deleted=0 AND v.deleted=0';

// Lists hold 10 rows; keep one for "More".
function page(rows, n, prefix) {
  if (rows.length <= 10) return rows;
  const out = rows.slice(n * 9, n * 9 + 9);
  if (rows.length > (n + 1) * 9) out.push({ id: `${prefix}:${n + 1}`, title: 'More…' });
  return out;
}

export async function cartLines(db, cart) {
  const out = [];
  for (const c of cart) {
    const v = await db.prepare(`SELECT v.id,v.name AS size,v.price,i.name FROM variants v JOIN items i ON i.id=v.item_id WHERE v.id=? AND ${LIVE}`).bind(c.v).first();
    if (v) out.push({ v: v.id, name: v.size ? `${v.name} (${v.size})` : v.name, price: v.price, qty: c.q });
  }
  return out;
}
const sum = lines => lines.reduce((t, l) => t + l.price * l.qty, 0);

export async function customerMessage(env, phone, name, { id, text }) {
  const db = env.DB, s = await getSettings(db);
  await db.prepare('INSERT INTO sessions(phone,name) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET name=CASE WHEN excluded.name=\'\' THEN name ELSE excluded.name END').bind(phone, name || '').run();
  const ses = await db.prepare('SELECT * FROM sessions WHERE phone=?').bind(phone).first();
  const cart = JSON.parse(ses.cart), draft = JSON.parse(ses.draft);
  const say = m => send(env, phone, m);
  const set = (state, d = draft, c = cart) => db.prepare('UPDATE sessions SET state=?,draft=?,cart=? WHERE phone=?').bind(state, JSON.stringify(d), JSON.stringify(c), phone).run();
  const typed = text.trim();
  const [cmd, a, b] = id ? id.split(':') : [''];

  const home = () => say({ text: `Welcome to ${s.business}! What would you like to do?\n\nYou can also type a dish name to search.`, buttons: [MENU, cart.length ? CART : MINE] });

  async function showCart() {
    const lines = await cartLines(db, cart);
    if (!lines.length) return say({ text: 'Your cart is empty.', buttons: [MENU] });
    return say({ text: `*Your cart*\n${lines.map(l => `${l.qty} × ${l.name}: ${money(l.price * l.qty, s)}`).join('\n')}\n\nSubtotal ${money(sum(lines), s)}`,
      buttons: [{ id: 'checkout', title: 'Checkout' }, { id: 'menu', title: 'Add more' }, { id: 'edit', title: 'Edit cart' }] });
  }

  async function askPayment(d) {
    const lines = await cartLines(db, cart), sub = sum(lines), fee = d.fulfilment === 'delivery' ? Number(s.delivery_fee) : 0;
    const buttons = Object.keys(PAY).filter(k => s[`pay_${k}`] === '1').map(k => ({ id: `pay:${k}`, title: k === 'cash' ? (d.fulfilment === 'delivery' ? 'Cash on delivery' : 'Pay at pickup') : PAY[k] }));
    if (!buttons.length) return say({ text: 'Ordering is unavailable right now. Please contact us directly.' });
    await set('pay', d);
    return say({ text: `*Almost done* (order not placed yet)\n${lines.map(l => `${l.qty} × ${l.name}`).join('\n')}\n\nSubtotal ${money(sub, s)}${fee ? `\nDelivery ${money(fee, s)}` : ''}\n*Total ${money(sub + fee, s)}*\n${d.fulfilment === 'delivery' ? `Deliver to: ${d.address}` : 'Pickup'}\n\nChoose how to pay to place your order.`, buttons });
  }

  if (!id && /^(hi|hello|hey|salam|start|menu|assalam.*|السلام.*|مرحبا)[!. ]*$/iu.test(typed)) { await set('', {}); return home(); }

  // Typed answers to a question we asked
  if (!id && ses.state === 'address') {
    if (typed.length < 8) return say({ text: 'Please send your full address (area, street, building) or share your location.' });
    return askPayment({ fulfilment: 'delivery', address: typed.slice(0, 400) });
  }
  if (!id && ses.state === 'qty' && /^\d+$/.test(typed)) {
    const q = Number(typed);
    if (q < 1 || q > MAX_QTY) return say({ text: `Please send a number from 1 to ${MAX_QTY}.` });
    return add(draft.v, q);
  }

  async function add(v, q) {
    const ok = await cartLines(db, [{ v, q }]);
    if (!ok.length) return say({ text: 'Sorry, that item just became unavailable.', buttons: [MENU] });
    const line = cart.find(c => c.v === v);
    if (line) line.q = Math.min(MAX_QTY, line.q + q); else cart.push({ v, q });
    await set('', {}, cart);
    return showCart();
  }
  async function askQty(v) {
    const [l] = await cartLines(db, [{ v, q: 1 }]);
    if (!l) return say({ text: 'Sorry, that item just became unavailable.', buttons: [MENU] });
    await set('qty', { v });
    return say({ text: `*${l.name}* · ${money(l.price, s)}\nHow many? Tap below or type a number.`, buttons: [1, 2, 3].map(q => ({ id: `add:${v}:${q}`, title: `Add ${q}` })) });
  }

  switch (cmd) {
    case 'menu': {
      const { results } = await db.prepare(`SELECT DISTINCT c.id,c.name FROM categories c JOIN items i ON i.category_id=c.id JOIN variants v ON v.item_id=i.id WHERE ${LIVE} ORDER BY c.id`).bind().all();
      if (!results.length) return say({ text: 'Our menu is being updated. Please try again soon.' });
      return say({ text: 'Pick a category.', list: { button: 'See categories', rows: page(results.map(c => ({ id: `cat:${c.id}:0`, title: c.name })), Number(a) || 0, 'menu') } });
    }
    case 'cat': {
      const { results } = await db.prepare(`SELECT i.id,i.name,i.description,MIN(v.price) AS price FROM items i JOIN variants v ON v.item_id=i.id WHERE i.category_id=? AND ${LIVE} GROUP BY i.id ORDER BY i.id`).bind(Number(a)).all();
      if (!results.length) return say({ text: 'Nothing available here right now.', buttons: [MENU] });
      return say({ text: 'What would you like?', list: { button: 'See items', rows: page(results.map(i => ({ id: `item:${i.id}`, title: i.name, description: [money(i.price, s), i.description].filter(Boolean).join(' · ') })), Number(b) || 0, `cat:${a}`) } });
    }
    case 'item': {
      const i = await db.prepare('SELECT * FROM items WHERE id=? AND available=1 AND deleted=0').bind(Number(a)).first();
      const vs = i ? (await db.prepare('SELECT * FROM variants WHERE item_id=? AND deleted=0 ORDER BY price').bind(i.id).all()).results : [];
      if (!vs.length) return say({ text: 'Sorry, that item just became unavailable.', buttons: [MENU] });
      if (vs.length === 1 && !i.image_url) return askQty(vs[0].id);
      const text = [`*${i.name}*`, i.description, ...vs.map(v => [v.name, money(v.price, s)].filter(Boolean).join(': '))].filter(Boolean).join('\n');
      return vs.length <= 3
        ? say({ text, image: i.image_url || undefined, buttons: vs.map(v => ({ id: `var:${v.id}`, title: v.name || 'Order this' })) })
        : say({ text, list: { button: 'Choose size', rows: vs.map(v => ({ id: `var:${v.id}`, title: v.name, description: money(v.price, s) })) } });
    }
    case 'var': return askQty(Number(a));
    case 'add': { const q = Number(b); return q >= 1 && q <= MAX_QTY ? add(Number(a), q) : home(); }
    case 'cart': return showCart();
    case 'edit': {
      const lines = await cartLines(db, cart);
      if (!lines.length) return showCart();
      return say({ text: 'Tap a line to remove it.', list: { button: 'Edit cart', rows: [...lines.slice(0, 9).map(l => ({ id: `rm:${l.v}`, title: `Remove ${l.name}`, description: `${l.qty} × ${l.name}` })), { id: 'clear', title: 'Empty the cart' }] } });
    }
    case 'rm': { const i = cart.findIndex(c => c.v === Number(a)); if (i >= 0) cart.splice(i, 1); await set('', {}); return showCart(); }
    case 'clear': cart.length = 0; await set('', {}); return showCart();
    case 'checkout': {
      if (s.open !== '1') return say({ text: `${s.business} is closed right now. Your cart is saved; message us when we're open.` });
      if (!(await cartLines(db, cart)).length) return showCart();
      if (s.delivery !== '1') return askPayment({ fulfilment: 'pickup', address: '' });
      return say({ text: 'How would you like to get your order?', buttons: [{ id: 'get:pickup', title: 'Pickup' }, { id: 'get:delivery', title: 'Delivery' }] });
    }
    case 'get':
      if (!(await cartLines(db, cart)).length) return showCart();
      if (a === 'delivery' && s.delivery === '1') { await set('address', {}); return say({ text: 'Where should we deliver? Type your address or share your location.' }); }
      return askPayment({ fulfilment: 'pickup', address: '' });
    case 'pay': return place(a);
    case 'orders': {
      const { results } = await db.prepare('SELECT * FROM orders WHERE phone=? ORDER BY id DESC LIMIT 5').bind(phone).all();
      return say({ text: results.length ? `*Your recent orders*\n${results.map(o => `${orderCode(o.id)} · ${o.status} · ${money(o.total, s)}${o.paid ? ' · paid' : ''}`).join('\n')}` : "You haven't ordered yet.", buttons: [MENU] });
    }
  }

  async function place(method) {
    if (ses.state !== 'pay' || !draft.fulfilment) return showCart();
    if (!Object.hasOwn(PAY, method) || s[`pay_${method}`] !== '1') return askPayment(draft);
    if (s.open !== '1') return say({ text: `${s.business} has just closed. Your cart is saved.` });
    const lines = await cartLines(db, cart);
    if (lines.length !== cart.length) { await set('', {}, lines.map(l => ({ v: l.v, q: l.qty }))); await say({ text: 'Something in your cart is no longer available, so we removed it.' }); return showCart(); }
    // Claim the cart first, so a double tap can never create two orders.
    const claim = await db.prepare("UPDATE sessions SET state='',cart='[]',draft='{}' WHERE phone=? AND state='pay' AND cart=?").bind(phone, ses.cart).run();
    if (claim.meta.changes !== 1) return;
    const sub = sum(lines), fee = draft.fulfilment === 'delivery' ? Number(s.delivery_fee) : 0, now = new Date().toISOString();
    let o;
    try {
      o = await db.prepare('INSERT INTO orders(phone,name,items,fulfilment,address,pay_method,subtotal,fee,total,history,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id')
        .bind(phone, ses.name || 'Customer', JSON.stringify(lines), draft.fulfilment, draft.address, method, sub, fee, sub + fee, JSON.stringify([{ at: now, what: 'Order placed' }]), now).first();
    } catch (e) { await set('pay'); throw e; }
    const code = orderCode(o.id), total = money(sub + fee, s);
    const how = method === 'transfer' ? `\n\nTransfer details:\n${s.transfer_details}\nReference: ${code}`
      : method === 'link' ? `\n\nPay here: ${s.link_template.replaceAll('{amount}', ((sub + fee) / 100).toFixed(2)).replaceAll('{order}', code)}` : '';
    await say({ text: `Order *${code}* placed. Total ${total}.${how}\n\nWe'll message you as soon as it's accepted.` });
    await routeNew(env, o.id);
  }

  // Free text: search the menu
  if (!id && typed.length >= 2) {
    const like = `%${typed.slice(0, 40).replace(/[\\%_]/g, '\\$&')}%`;
    const { results } = await db.prepare(`SELECT i.id,i.name,MIN(v.price) AS price FROM items i JOIN variants v ON v.item_id=i.id WHERE i.name LIKE ? ESCAPE '\\' AND ${LIVE} GROUP BY i.id LIMIT 10`).bind(like).all();
    if (results.length) return say({ text: `Found ${results.length} for "${typed.slice(0, 40)}".`, list: { button: 'See results', rows: results.map(i => ({ id: `item:${i.id}`, title: i.name, description: money(i.price, s) })) } });
  }
  return home();
}
