import { money, code, now, isOpen, vatOf, isDemo } from './util.mjs';
import { tr, detect, LANGS } from './i18n.mjs';
import { send } from './whatsapp.mjs';
import { routeNew, act, chain } from './orders.mjs';
import { createInvoice } from './pay.mjs';
import { cached } from './cache.mjs';
import { addJob } from './jobs.mjs';
import { Transient } from './service.mjs';

const MAX_QTY = 50, MAX_LINES = 30;
const LIVE = 'i.tenant_id=? AND i.available=1 AND i.deleted=0 AND v.deleted=0';
const GREETING = /^(hi|hello|hey|salam|start|menu|assalam.*|السلام.*|سلام.*|مرحبا|مینو|القائمة)[!. ]*$/iu;
const keyOf = c => [c.v, ...(c.a || [])].join('-');

// Lists hold 10 rows; keep one for "More".
function page(rows, n, prefix, more) {
  if (rows.length <= 10) return rows;
  const out = rows.slice(n * 9, n * 9 + 9);
  if (rows.length > (n + 1) * 9) out.push({ id: `${prefix}:${n + 1}`, title: more });
  return out;
}
export async function cartLines(t, cart) {
  const out = [];
  for (const c of cart) {
    const v = await t.db.prepare(`SELECT v.id,v.name AS size,v.price,v.item_id,i.name FROM variants v JOIN items i ON i.id=v.item_id WHERE v.id=? AND ${LIVE}`).bind(c.v, t.tid).first();
    if (!v) continue;
    const extras = [];
    for (const a of c.a || []) { const x = await t.db.prepare('SELECT * FROM addons WHERE id=? AND item_id=? AND deleted=0').bind(a, v.item_id).first(); if (x) extras.push(x); }
    if (extras.length !== (c.a || []).length) continue;
    out.push({ v: v.id, a: extras.map(x => x.id), name: (v.size ? `${v.name} (${v.size})` : v.name) + extras.map(x => ` + ${x.name}`).join(''), price: v.price + extras.reduce((n, x) => n + x.price, 0), qty: c.q });
  }
  return out;
}
const sum = lines => lines.reduce((n, l) => n + l.price * l.qty, 0);

export async function customerMessage(t, phone, name, { id, text }) {
  const { db, s, tid } = t, typed = text.trim();
  await db.prepare("INSERT INTO sessions(tenant_id,phone,name,last_in_at) VALUES(?,?,?,?) ON CONFLICT(tenant_id,phone) DO UPDATE SET last_in_at=excluded.last_in_at, name=CASE WHEN excluded.name='' THEN name ELSE excluded.name END").bind(tid, phone, name || '', now()).run();
  const ses = await db.prepare('SELECT * FROM sessions WHERE tenant_id=? AND phone=?').bind(tid, phone).first();
  if (!ses.lang) { ses.lang = detect(typed); await db.prepare('UPDATE sessions SET lang=? WHERE tenant_id=? AND phone=?').bind(ses.lang, tid, phone).run(); }
  let lang = ses.lang;
  const cart = JSON.parse(ses.cart), draft = JSON.parse(ses.draft);
  const L = (k, v) => tr(lang, k, v), say = m => send(t, phone, m), m$ = n => money(n, s), B = (bid, k, v) => ({ id: bid, title: L(k, v) });
  const set = (state, d = draft, c = cart) => db.prepare('UPDATE sessions SET state=?,draft=?,cart=? WHERE tenant_id=? AND phone=?').bind(state, JSON.stringify(d), JSON.stringify(c), tid, phone).run();
  const lastOrder = () => db.prepare('SELECT * FROM orders WHERE tenant_id=? AND phone=? ORDER BY id DESC LIMIT 1').bind(tid, phone).first();
  const [cmd, a, b] = id ? id.split(':') : [''];

  // Talking to a person: the bot stays quiet until the customer goes back to ordering.
  const greeting = !id && GREETING.test(typed);
  if (ses.human) {
    if (!id && !greeting) return toTeam(typed);
    await db.prepare('UPDATE sessions SET human=0,unread=0 WHERE tenant_id=? AND phone=?').bind(tid, phone).run();
  }
  async function toTeam(msg) {
    if (!msg) return;
    await db.prepare('UPDATE sessions SET human=1,unread=unread+1 WHERE tenant_id=? AND phone=?').bind(tid, phone).run();
    const [first] = await chain(t);
    if (first) await send(t, first.phone, { text: tr(first.lang, 's_ask', { n: ses.name || 'Customer', p: phone, t: msg.slice(0, 700) }), ref: 'message', buttons: [{ id: `s:reply:${phone}`, title: tr(first.lang, 'bs_reply') }] });
    if (!ses.unread) return say({ text: L('sent') });
  }
  async function home() {
    const rows = [B('menu', 'b_menu')];
    if (cart.length) rows.push(B('cart', 'b_cart'));
    if (await lastOrder()) rows.push(B('orders', 'b_orders'), B('again', 'b_again'));
    rows.push(B('talk', 'b_talk'), { id: 'lang', title: L('b_lang'), description: Object.values(LANGS).join(' / ') });
    return say({ text: L('home', { b: s.business }), list: { button: L('b_options'), rows } });
  }
  async function showCart(intro) {
    const lines = await cartLines(t, cart);
    if (!lines.length) return say({ text: L('empty'), buttons: [B('menu', 'b_menu')] });
    return say({ text: `${intro ? intro + '\n\n' : ''}${L('cart')}\n${lines.map(l => `${l.qty} × ${l.name}: ${m$(l.price * l.qty)}`).join('\n')}\n\n${L('subtotal', { m: m$(sum(lines)) })}`, buttons: [B('checkout', 'b_checkout'), B('menu', 'b_more'), B('edit', 'b_edit')] });
  }
  const zoneOf = d => d.zone ? db.prepare('SELECT * FROM zones WHERE id=? AND tenant_id=?').bind(d.zone, tid).first() : null;
  async function feeOf(d) { return d.fulfilment !== 'delivery' ? 0 : d.zone ? (await zoneOf(d))?.fee : Number(s.delivery_fee); }
  async function askNote(d) { await set('note', d); return say({ text: L('note'), buttons: [B('nonote', 'b_nonote')] }); }
  async function askAddress(d) { await set('address', d); return say({ text: L('address') }); }
  const where = (d, z) => d.fulfilment === 'delivery' ? L('to', { a: [z?.name, d.address].filter(Boolean).join(', ') }) : L('b_pickup');

  async function askPayment(d) {
    const lines = await cartLines(t, cart), sub = sum(lines), fee = await feeOf(d);
    if (!lines.length) return showCart();
    if (fee == null) return chooseZone(0);
    const buttons = ['cash', 'transfer', 'link'].filter(k => s[`pay_${k}`] === '1').map(k => B(`pay:${k}`, k === 'cash' && d.fulfilment === 'delivery' ? 'b_cod' : 'b_' + k));
    if (!buttons.length) return say({ text: L('nopay') });
    await set('pay', d);
    return say({ text: [L('review'), ...lines.map(l => `${l.qty} × ${l.name}`), d.note && L('notel', { n: d.note }), '', L('subtotal', { m: m$(sub) }), fee && L('fee', { m: m$(fee) }), `*${L('total', { m: m$(sub + fee) })}*`, where(d, await zoneOf(d)), '', L('pay')].filter(x => x || x === '').join('\n'), buttons });
  }
  async function chooseZone(n) {
    const { results } = await db.prepare('SELECT * FROM zones WHERE tenant_id=? ORDER BY name').bind(tid).all();
    if (!results.length) return askAddress({ fulfilment: 'delivery' });
    return say({ text: L('zone'), list: { button: L('b_choose'), rows: page(results.map(z => ({ id: `zone:${z.id}`, title: z.name, description: L('fee', { m: m$(z.fee) }) })), n, 'zones', L('b_next')) } });
  }
  async function add(v, q, extras) {
    if (!(await cartLines(t, [{ v, a: extras, q }])).length) return say({ text: L('gone'), buttons: [B('menu', 'b_menu')] });
    const line = cart.find(c => keyOf(c) === keyOf({ v, a: extras }));
    if (line) line.q = Math.min(MAX_QTY, line.q + q); else if (cart.length < MAX_LINES) cart.push({ v, a: extras, q });
    await set('', {}, cart);
    return showCart();
  }
  async function askQty(v, extras) {
    const [l] = await cartLines(t, [{ v, a: extras, q: 1 }]);
    if (!l) return say({ text: L('gone'), buttons: [B('menu', 'b_menu')] });
    await set('qty', { v, a: extras });
    return say({ text: L('qty', { name: l.name, price: m$(l.price) }), buttons: [1, 2, 3].map(q => B(`add:${v}:${q}`, 'b_add', { n: q })) });
  }
  async function askExtras(v, chosen) {
    const [l] = await cartLines(t, [{ v, a: chosen, q: 1 }]);
    if (!l) return say({ text: L('gone'), buttons: [B('menu', 'b_menu')] });
    const { results } = await db.prepare('SELECT * FROM addons WHERE deleted=0 AND item_id=(SELECT item_id FROM variants WHERE id=?) ORDER BY id').bind(v).all();
    const left = results.filter(x => !chosen.includes(x.id));
    if (!left.length) return askQty(v, chosen);
    await set('extras', { v, a: chosen });
    return say({ text: L('extras', { name: l.name }), list: { button: L('b_choose'), rows: [{ ...B(`exd:${v}`, 'b_noextra'), description: m$(l.price) }, ...left.slice(0, 9).map(x => ({ id: `ex:${v}:${x.id}`, title: x.name, description: '+ ' + m$(x.price) }))] } });
  }

  if (greeting) { await set('', {}); return home(); }
  if (!id && ses.state === 'address') return typed.length < 8 ? say({ text: L('addressbad') }) : askNote({ ...draft, address: typed.slice(0, 400) });
  if (!id && ses.state === 'note' && typed) return askPayment({ ...draft, note: typed.slice(0, 300) });
  if (!id && ses.state === 'qty' && /^\d+$/.test(typed)) { const q = Number(typed); return q < 1 || q > MAX_QTY ? say({ text: L('qtybad', { n: MAX_QTY }) }) : add(draft.v, q, draft.a || []); }

  switch (cmd) {
    case 'lang':
      if (!Object.hasOwn(LANGS, a || '')) return say({ text: L('langq'), buttons: Object.entries(LANGS).map(([k, v]) => ({ id: `lang:${k}`, title: v })) });
      lang = a; await db.prepare('UPDATE sessions SET lang=? WHERE tenant_id=? AND phone=?').bind(a, tid, phone).run(); return home();
    case 'talk':
      await db.prepare("UPDATE sessions SET human=1,unread=0,state='' WHERE tenant_id=? AND phone=?").bind(tid, phone).run();
      await say({ text: L('talk') });
      return draft.asked ? toTeam(draft.asked) : undefined;
    case 'menu': {
      const { results } = await cached(db, tid, 'menu', 30000, () => db.prepare(`SELECT DISTINCT c.id,c.name FROM categories c JOIN items i ON i.category_id=c.id JOIN variants v ON v.item_id=i.id WHERE ${LIVE} ORDER BY c.id`).bind(tid).all());
      return results.length ? say({ text: L('cat'), list: { button: L('b_choose'), rows: page(results.map(c => ({ id: `cat:${c.id}:0`, title: c.name })), Number(a) || 0, 'menu', L('b_next')) } }) : say({ text: L('nomenu') });
    }
    case 'cat': {
      const { results } = await cached(db, tid, `cat:${Number(a)}`, 30000, () => db.prepare(`SELECT i.id,i.name,i.description,MIN(v.price) AS price FROM items i JOIN variants v ON v.item_id=i.id WHERE i.category_id=? AND ${LIVE} GROUP BY i.id ORDER BY i.id`).bind(Number(a), tid).all());
      return results.length ? say({ text: L('items'), list: { button: L('b_choose'), rows: page(results.map(i => ({ id: `item:${i.id}`, title: i.name, description: [m$(i.price), i.description].filter(Boolean).join(' · ') })), Number(b) || 0, `cat:${a}`, L('b_next')) } }) : say({ text: L('gone'), buttons: [B('menu', 'b_menu')] });
    }
    case 'item': {
      const i = await db.prepare('SELECT * FROM items WHERE id=? AND tenant_id=? AND available=1 AND deleted=0').bind(Number(a), tid).first();
      const vs = i ? (await db.prepare('SELECT * FROM variants WHERE item_id=? AND deleted=0 ORDER BY price').bind(i.id).all()).results : [];
      if (!vs.length) return say({ text: L('gone'), buttons: [B('menu', 'b_menu')] });
      if (vs.length === 1 && !i.image_url) return askExtras(vs[0].id, []);
      const body = [`*${i.name}*`, i.description, ...vs.map(v => [v.name, m$(v.price)].filter(Boolean).join(': '))].filter(Boolean).join('\n');
      return vs.length <= 3 ? say({ text: body, image: i.image_url || undefined, buttons: vs.map(v => ({ id: `var:${v.id}`, title: v.name || L('b_order') })) })
        : say({ text: body, list: { button: L('b_choose'), rows: vs.map(v => ({ id: `var:${v.id}`, title: v.name, description: m$(v.price) })) } });
    }
    case 'var': return askExtras(Number(a), []);
    case 'ex': { const had = draft.v === Number(a) ? draft.a || [] : []; return askExtras(Number(a), [...new Set([...had, Number(b)])].sort((x, y) => x - y)); }
    case 'exd': return askQty(Number(a), draft.v === Number(a) ? draft.a || [] : []);
    case 'add': { const q = Number(b); return q >= 1 && q <= MAX_QTY ? add(Number(a), q, draft.v === Number(a) ? draft.a || [] : []) : home(); }
    case 'cart': return showCart();
    case 'edit': {
      const lines = await cartLines(t, cart);
      return lines.length ? say({ text: L('remove'), list: { button: L('b_edit'), rows: [...lines.slice(0, 9).map(l => ({ id: `rm:${keyOf(l)}`, title: l.name, description: `${L('rm')} · ${l.qty} × ${l.name}` })), B('clear', 'b_clear')] } }) : showCart();
    }
    case 'rm': { const i = cart.findIndex(c => keyOf(c) === a); if (i >= 0) cart.splice(i, 1); await set('', {}); return showCart(); }
    case 'clear': cart.length = 0; await set('', {}); return showCart();
    case 'again': {
      const o = await lastOrder();
      if (!o) return say({ text: L('none'), buttons: [B('menu', 'b_menu')] });
      const old = JSON.parse(o.items).map(l => ({ v: l.v, a: l.a || [], q: l.qty })), ok = await cartLines(t, old);
      cart.length = 0; cart.push(...ok.map(l => ({ v: l.v, a: l.a, q: l.qty }))); await set('', {});
      return showCart(ok.length === old.length ? L('again') : L('changed'));
    }
    case 'checkout': {
      if (!isOpen(s)) return say({ text: L('closed', { b: s.business }) });
      const lines = await cartLines(t, cart);
      if (!lines.length) return showCart();
      if (sum(lines) < Number(s.min_order)) return say({ text: L('min', { m: m$(Number(s.min_order)) }), buttons: [B('menu', 'b_more')] });
      return s.delivery === '1' ? say({ text: L('how'), buttons: [B('get:pickup', 'b_pickup'), B('get:delivery', 'b_delivery')] }) : askNote({ fulfilment: 'pickup' });
    }
    case 'get':
      if (!(await cartLines(t, cart)).length) return showCart();
      return a === 'delivery' && s.delivery === '1' ? chooseZone(0) : askNote({ fulfilment: 'pickup' });
    case 'zones': return chooseZone(Number(a) || 0);
    case 'zone': {
      const z = await zoneOf({ zone: Number(a) });
      if (!z || s.delivery !== '1') return chooseZone(0);
      if (sum(await cartLines(t, cart)) < z.min_order) return say({ text: L('min', { m: m$(z.min_order) }), buttons: [B('menu', 'b_more'), B('get:pickup', 'b_pickup')] });
      return askAddress({ fulfilment: 'delivery', zone: z.id });
    }
    case 'nonote': return ses.state === 'note' ? askPayment({ ...draft, note: '' }) : showCart();
    case 'pay': return place(a);
    case 'cancel': {
      const o = await db.prepare('SELECT * FROM orders WHERE id=? AND tenant_id=? AND phone=?').bind(Number(a), tid, phone).first();
      if (!o) return home();
      const r = await act(t, o.id, 'withdraw', 'customer');
      return r.error ? say({ text: L('latest', { code: code(o), st: L('st_' + r.order.status) }), buttons: [B('talk', 'b_talk')] }) : undefined;
    }
    case 'orders': {
      const { results } = await db.prepare('SELECT * FROM orders WHERE tenant_id=? AND phone=? ORDER BY id DESC LIMIT 5').bind(tid, phone).all();
      if (!results.length) return say({ text: L('none'), buttons: [B('menu', 'b_menu')] });
      const open = results.find(o => o.status === 'new');
      return say({ text: `${L('recent')}\n${results.map(o => `${code(o)} · ${L('st_' + o.status)} · ${m$(o.total)}`).join('\n')}`, buttons: [...(open ? [B(`cancel:${open.id}`, 'b_cancel', { code: code(open) })] : []), B('again', 'b_again'), B('talk', 'b_talk')] });
    }
  }

  async function place(method) {
    if (ses.state !== 'pay' || !draft.fulfilment) return showCart();
    if (!['cash', 'transfer', 'link'].includes(method) || s[`pay_${method}`] !== '1') return askPayment(draft);
    if (!isOpen(s)) return say({ text: L('closed', { b: s.business }) });
    const lines = await cartLines(t, cart);
    if (lines.length !== cart.length) { cart.length = 0; cart.push(...lines.map(l => ({ v: l.v, a: l.a, q: l.qty }))); await set('', {}); return showCart(L('changed')); }
    const zone = await zoneOf(draft), fee = await feeOf(draft), sub = sum(lines), min = Math.max(Number(s.min_order), zone?.min_order || 0);
    if (fee == null || (draft.fulfilment === 'delivery' && s.delivery !== '1')) return showCart();
    if (sub < min) return say({ text: L('min', { m: m$(min) }), buttons: [B('menu', 'b_more')] });
    // Claim the cart first, so a double tap can never create two orders.
    const claim = await db.prepare("UPDATE sessions SET state='',cart='[]',draft='{}' WHERE tenant_id=? AND phone=? AND state='pay' AND cart=?").bind(tid, phone, ses.cart).run();
    if (claim.meta.changes !== 1) return;
    const total = sub + fee;
    let o;
    try {
      o = await db.prepare('INSERT INTO orders(tenant_id,no,phone,name,items,note,fulfilment,zone,address,pay_method,subtotal,fee,total,vat,history,created_at) VALUES(?,(SELECT COALESCE(MAX(no),1000)+1 FROM orders WHERE tenant_id=?),?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *')
        .bind(tid, tid, phone, ses.name || 'Customer', JSON.stringify(lines), draft.note || '', draft.fulfilment, zone?.name || '', draft.address || '', method, sub, fee, total, vatOf(total, s), JSON.stringify([{ at: now(), what: 'Order placed' }]), now()).first();
    } catch (e) { await set('pay'); throw e; }
    const v = { code: code(o), m: m$(total) };
    let how = method === 'transfer' ? L('transfer', { ...v, d: s.transfer_details }) : '';
    if (method === 'link') {
      try {
        const u = t.tenant.pay_key && !isDemo(t) ? await createInvoice(t, o) : s.link_template.replaceAll('{amount}', (total / 100).toFixed(2)).replaceAll('{order}', v.code);
        if (!u) throw new Error('No payment link configured');
        how = L('paylink', { u });
      } catch (e) {
        console.error(e);
        if (e instanceof Transient) await addJob(db, 'invoice', { tid, order: o.id, lang }, { delay: 30000 });
        how = L(e instanceof Transient ? 'paylinkwait' : 'paylinkfail');
      }
    }
    await say({ text: [L('placed', v), how, L('wait')].filter(Boolean).join('\n\n') });
    await routeNew(t, o.id);
  }

  if (!id && typed.length >= 2) {
    const q = typed.slice(0, 40), like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const { results } = await db.prepare(`SELECT i.id,i.name,MIN(v.price) AS price FROM items i JOIN variants v ON v.item_id=i.id WHERE i.name LIKE ? ESCAPE '\\' AND ${LIVE} GROUP BY i.id LIMIT 10`).bind(like, tid).all();
    if (results.length) return say({ text: L('found', { n: results.length, q }), list: { button: L('b_choose'), rows: results.map(i => ({ id: `item:${i.id}`, title: i.name, description: m$(i.price) })) } });
    // Not a dish: probably a question. Offer a person and keep what they typed.
    await set(ses.state, { ...draft, asked: typed.slice(0, 700) });
    const o = await lastOrder();
    return say({ text: [L('lost', { q }), o && !['done', 'rejected', 'cancelled'].includes(o.status) && L('latest', { code: code(o), st: L('st_' + o.status) })].filter(Boolean).join('\n'), buttons: [B('talk', 'b_talk'), B('menu', 'b_menu')] });
  }
  return home();
}
