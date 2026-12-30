import { HELP } from './help.js';
const $ = s => document.querySelector(s), app = $('#app'), dlg = $('#dlg');
const h = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
let ME, S, tid = store.get('tid') || '', tab = 'orders', known = null, seen = {}, chat = '', chats = null, rep = null, found = null, busy = 0, tag = '', chatShow = 40, threadShow = 80, moreChats = false, menuQ = '';
const cash = n => (n / 100).toFixed(2), money = n => `${h(S.settings.currency)} ${cash(n)}`, cents = v => v === '' ? '' : Math.round(Number(v) * 100);
const PAY = { cash: 'Cash', transfer: 'Bank transfer', link: 'Pay online' }, LANG = { en: 'English', ar: 'Arabic', ur: 'Urdu' }, DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CUSTOMER = { name: 'Customer', phone: '966511111111' }, people = () => [CUSTOMER, ...S.staff, ...S.riders];

const ICON = { orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6', chats: 'M4 5h16v11H9l-5 4z', menu: 'M5 4v7a2 2 0 0 0 4 0V4M7 13v7M17 4c-2 1-3 4-3 7h3zM17 11v9', staff: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-4 3-6 6-6s6 2 6 6M16 4.5a3.5 3.5 0 0 1 0 6M18 14.5c2 .8 3 2.7 3 5.5', reports: 'M4 20h16M7 16v-5M12 16V6M17 16v-8', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', shops: 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-5h4v5', demo: 'M8 5l11 7-11 7z', help: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM9.8 9.8a2.3 2.3 0 1 1 3.3 2.2c-.8.4-1.1.9-1.1 1.6M12 16.3v.1', ok: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM8.5 12l2.5 2.5 4.5-5', todo: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0z' };
const icon = k => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;
const brand = '<div class="brand"><img src="icon.svg" alt="">Tayyar</div>';
function ask(title, body, yes) {
  dlg.innerHTML = `<h2>${title}</h2><p>${body}</p><div class="row"><button class="danger" data-yes>${yes}</button><button data-close>Keep it</button></div>`;
  if (!dlg.open) dlg.showModal();
  return new Promise(done => { dlg.querySelector('[data-yes]').onclick = () => { dlg.close(); done(true); }; dlg.addEventListener('close', () => done(false), { once: true }); });
}
function toast(t) { const e = $('#toast'); e.textContent = t; e.className = 'on'; clearTimeout(toast.t); toast.t = setTimeout(() => e.className = '', 3600); }
const online = async (path, options) => {
  // A lost connection is tried once more. The key makes sure the server never does the same thing twice.
  for (let left = 1; ; left--) try { return await fetch('/api/' + path, { ...options, signal: AbortSignal.timeout(20000) }); }
  catch (e) { if (!left) throw new Error(e.name === 'TimeoutError' ? 'The server is slow right now. Please try again.' : 'No connection. Check your internet and try again.'); }
};
async function request(path, body, extra = {}) {
  const r = await online(path, { headers: { 'x-tenant': tid, ...extra, ...(body ? { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  if (r.status === 401 && path !== 'login') { S = ME = null; login(); throw null; }
  if (!r.ok && r.status !== 304) throw new Error((await r.json().catch(() => ({}))).error || 'Something went wrong. Please try again.');
  return r;
}
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const bones = n => `<div class="bones" aria-hidden="true">${'<i></i>'.repeat(n)}</div><p class="sr" role="status">Loading</p>`;
// Show the change at once, then tell the server. If the server says no, put it back.
async function optimistic(change, send) {
  const before = structuredClone(S); busy++;
  try { change(); render(); await send(); }
  catch (e) { S = before; render(); throw e; }
  finally { busy--; }
  await load(true);
}
const api = async (p, b) => (await request(p, b)).json();
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { if (e) toast(e.message); } };

function login() {
  if (dlg.open) dlg.close();
  app.innerHTML = `<div class="login"><aside>${brand}<div><h1>Every WhatsApp order, in one place.</h1><p>Orders, chats, deliveries and sales for your restaurant.</p></div><span></span></aside><form><h2>Sign in</h2><label for="em">Email</label><input id="em" autocomplete="username" required><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required><button class="go">Sign in</button></form></div>`;
  app.querySelector('form').onsubmit = guard(async e => { e.preventDefault(); await api('login', { email: $('#em').value, password: $('#pw').value }); await start(); });
}
async function start() {
  ME = await api('me'); S = chats = null; tag = '';
  if ((!ME.super && tab === 'shops') || (!ME.manager && !['orders', 'chats', 'menu', 'help'].includes(tab))) tab = 'orders';
  if (ME.super && !ME.tenants.some(t => String(t.id) === tid)) tid = String(ME.tenants[0]?.id || '');
  if (ME.super && !tid) { tab = 'shops'; return render(); }
  render(); await load();
}
function beep() { try { const c = new AudioContext(), o = c.createOscillator(); o.connect(c.destination); o.frequency.value = 780; o.start(); o.stop(c.currentTime + .25); } catch {} }
// drawn: this screen was just drawn from what we have, so only draw again if something changed.
async function load(quiet, drawn) {
  const before = JSON.stringify(S);
  const res = await request('state', null, tag && S ? { 'if-none-match': tag } : {});
  if (res.status !== 304) { const next = await res.json(); if (busy && quiet) return; S = next; tag = res.headers.get('etag') || ''; }
  const n = S.orders.filter(o => o.status === 'new').map(o => o.id);
  if (known && n.some(i => !known.includes(i))) beep();
  known = n;
  document.title = (n.length ? `(${n.length}) ` : '') + 'Tayyar order desk';
  if (tab === 'chats') { const c = await api('chats?show=' + chatShow); chats = c.chats; moreChats = c.more; if (!quiet) seen = {}; }
  if (tab === 'reports' && !quiet && !rep) await loadReport(S.today, S.today);
  if (drawn && res.status === 304 && !['chats', 'reports'].includes(tab)) return;
  if (!quiet || (tab === 'orders' && before !== JSON.stringify(S) && !app.contains(document.activeElement?.closest('select')))) render(); else if (quiet) badge();
  if (tab === 'chats') { if (quiet) $('.clist')?.replaceChildren(...new DOMParser().parseFromString(chatList(), 'text/html').body.childNodes); await drawChat(); }
}
const badge = () => { const b = $('[data-tab=chats]'); if (b) b.innerHTML = `${icon('chats')}Chats${S.unread ? `<span class="n">${S.unread}</span>` : ''}`; };

const ago = o => { const m = Math.max(0, Math.round((Date.now() - Date.parse(o.created_at)) / 60000)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : new Date(o.created_at).toLocaleDateString(); };
const dead = o => ['rejected', 'cancelled'].includes(o.status), delivery = o => o.fulfilment === 'delivery';
const step = o => ({ new: ['accept', 'Accept'], accepted: ['ready', 'Mark ready'], ready: ['done', delivery(o) ? 'Delivered' : 'Picked up'], out: ['done', 'Delivered'] })[o.status];
const btn = (o, a, t, c = '') => `<button class="${c}" data-act="${a}" data-id="${o.id}">${t}</button>`;
const payTag = o => o.paid === 2 ? 'Refunded' : `<span class="${o.paid ? 'paid' : 'unpaid'}">${o.paid ? (dead(o) ? 'Paid, refund due' : 'Paid') : 'Unpaid'}</span> · ${PAY[o.pay_method]}`;
const acts = o => `<div class="row">${delivery(o) && ['ready', 'out'].includes(o.status) && S.riders.length ? `<select data-rider="${o.id}" aria-label="Rider for ${o.code}"><option value="">Choose rider</option>${S.riders.map(r => `<option value="${r.id}" ${r.id === o.rider_id ? 'selected' : ''}>${h(r.name)}</option>`).join('')}</select>` : ''}${step(o) ? btn(o, ...step(o), 'go') : ''}${!o.paid && !dead(o) && o.status !== 'new' ? btn(o, 'paid', 'Mark paid') : ''}${dead(o) && o.paid === 1 ? btn(o, 'refunded', 'Refund sent') : ''}</div>`;
const late = o => o.status === 'new' && Date.now() - Date.parse(o.created_at) > S.settings.escalate_minutes * 60000;
const ticket = o => {
  const who = S.staff.find(p => p.id === o.staff_id), r = S.riders.find(p => p.id === o.rider_id);
  return `<article class="tk ${late(o) ? 'late' : ''}"><div class="hd"><button class="code" data-open="${o.id}">${o.code}</button><span class="small age">${ago(o)}</span></div>
  <div>${h(o.name)} · ${delivery(o) ? 'Delivery' + (o.zone ? ', ' + h(o.zone) : '') : 'Pickup'}</div>
  <ul>${o.items.map(i => `<li>${i.qty} × ${h(i.name)}</li>`).join('')}</ul>
  <div><b>${money(o.total)}</b> · ${payTag(o)}</div>${o.note ? `<div class="nt">${h(o.note)}</div>` : ''}
  <div class="small">${o.status === 'new' ? (who ? `Waiting for ${h(who.name)}` : 'No staff added yet') : o.status === 'out' ? `On the way with ${h(r?.name || 'rider')}` : h(o.handled_by ? `${o.status} by ${o.handled_by}` : o.status)}</div>${acts(o)}</article>`;
};
const orderRow = o => `<tr><td><button class="code" style="font-size:16px" data-open="${o.id}">${o.code}</button></td><td>${new Date(o.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</td><td>${h(o.name)}</td><td>${o.status}</td><td class="r">${money(o.total)}</td></tr>`;
const chatList = () => !chats ? bones(5) : chats.map(c => `<button data-chatwith="${h(c.phone)}" ${c.phone === chat ? 'aria-current="true"' : ''}><b>${h(c.name || '+' + c.phone)}</b>${c.unread ? ' <span class="unpaid">needs a reply</span>' : ''}<div class="small">${h(c.last)}</div></button>`).join('') + (moreChats ? '<button data-morechats>Show more</button>' : '') || '<div class="empty">No chats yet. Customers who write to your WhatsApp number appear here.</div>';
const bubble = (x, phone) => { const o = x.buttons || x.list?.rows; return `<div class="b ${x.dir} ${x.error ? 'err' : ''}" dir="auto">${x.image ? `<img src="${h(x.image)}" alt="" loading="lazy" decoding="async">` : ''}${h(x.text || x.key).replace(/\*([^*\n]+)\*/g, '<b>$1</b>')}${x.error ? `<div class="small bad">${h(x.error)}</div>` : ''}${o && phone ? `<div class="opts">${o.map(b => `<button data-tap="${h(b.id)}" data-title="${h(b.title)}" data-phone="${h(phone)}">${h(b.title)}${b.description ? `<small>${h(b.description)}</small>` : ''}</button>`).join('')}</div>` : ''}</div>`; };
function fill(el, key, msgs, phone) { const sig = msgs.at(-1)?.id || 0; if (!el || seen[key] === sig) return; seen[key] = sig; el.innerHTML = (key[0] === 'c' && msgs.length >= threadShow && threadShow < 300 ? '<button data-older>Earlier messages</button>' : '') + msgs.map(m => bubble(m, phone)).join(''); el.scrollTop = el.scrollHeight; }
async function drawChat() { if (tab === 'chats' && chat) fill($('[data-thread]'), 'c' + chat, await api(`chats/${chat}?show=${threadShow}`)); }
async function drawSims() { if (tab === 'demo') for (const p of people()) fill(document.querySelector(`[data-chat="${p.phone}"]`), p.phone, await api('sim/' + p.phone), p.phone); }
async function loadReport(from, to) { rep = { from, to, ...await api(`report?from=${from}&to=${to}`) }; }

const list = (rows, empty) => rows.join('') || `<div class="empty">${empty}</div>`;
const menuList = () => {
  const q = menuQ.trim().toLowerCase(), items = S.items.filter(i => !q || `${i.name} ${i.category}`.toLowerCase().includes(q));
  return [...new Set(items.map(i => i.category))].map(c => `<section class="panel"><h2>${h(c)}</h2>${items.filter(i => i.category === c).map(i => `<div class="it dish ${i.available ? '' : 'off'}">${i.image_url ? `<img src="${h(i.image_url)}" alt="" width="56" height="56" loading="lazy" decoding="async">` : '<span class="nopic"></span>'}<div><b>${h(i.name)}</b><div class="small">${i.variants.map(v => `${v.name ? h(v.name) + ' ' : ''}${money(v.price)}`).join(' · ')}${i.addons.length ? `<br>Extras: ${i.addons.map(a => h(a.name)).join(', ')}` : ''}</div></div><label class="chk"><input type="checkbox" data-avail="${i.id}" ${i.available ? 'checked' : ''}>In stock</label>${ME.manager ? `<button data-item="${i.id}">Edit</button>` : ''}</div>`).join('')}</section>`).join('') || '<div class="empty">Nothing matches your search. <button data-clearmenu>Show the whole menu</button></div>';
};
const foundList = () => !found ? '' : found.wait ? bones(3) : found.orders.length ? `<table>${found.orders.map(orderRow).join('')}</table>${found.more ? '<button data-morefound>Show more</button>' : ''}` : '<div class="empty">No orders match. Try the order number, like T1001, or part of a name or phone number.</div>';
const VIEWS = {
  orders() {
    const cols = [['New', ['new'], '--new', 'New orders land here.'], ['Preparing', ['accepted'], '--prep', 'Accept an order to start it.'], ['Ready', ['ready', 'out'], '--ready', 'Finished food waits here.'], ['Closed', ['done', 'rejected', 'cancelled'], '--dim', 'Completed orders end up here.']];
    return `${setup()}<div class="sum">${S.sum ? `<span><b>${S.sum.n}</b>orders today</span><span><b>${money(S.sum.total)}</b>ordered</span><span><b>${money(S.sum.unpaid)}</b>still unpaid</span>` : ''}<span><b>${S.orders.filter(o => !['done', 'rejected', 'cancelled'].includes(o.status)).length}</b>open now</span></div>
    <div class="board">${cols.map(([t, st, c, e]) => { const l = S.orders.filter(o => st.includes(o.status)); if (t !== 'Closed') l.reverse(); return `<section class="col" style="--c:var(${c})"><h2>${t}<span>${t === 'Closed' ? 'latest' : l.length}</span></h2>${list(l.map(ticket), e)}</section>`; }).join('')}</div>`;
  },
  chats() {
    const c = (chats || []).find(x => x.phone === chat);
    return `<div class="duo"><section class="ph clist" style="display:block;overflow:auto">${chatList()}</section>${c ? `<section class="ph"><h3><span>${h(c.name || 'Customer')} · +${h(c.phone)}</span><button data-endchat>Finish chat</button></h3><div class="chat" data-thread></div><form data-reply><input aria-label="Your reply" placeholder="Write a reply" autocomplete="off" maxlength="2000"><button class="go">Send</button></form></section>` : '<div class="empty">Choose a chat to read it and reply. While you are talking, the ordering bot stays quiet for that customer.</div>'}</div>`;
  },
  menu() {
    if (!S.items.length) return '<div class="empty">Your menu is empty. Add your first item and customers can order it.<p><button class="go" data-item="0">Add item</button></p></div>';
    return `<input id="mq" type="search" class="find" aria-label="Find an item" placeholder="Find an item or category" value="${h(menuQ)}"><div id="mres">${menuList()}</div>`;
  },
  staff() {
    const row = (p, n) => `<div class="it"><div><b>${n ? n + '. ' : ''}${h(p.name)}</b> ${p.role === 'owner' ? '(owner)' : ''}<div class="small">+${h(p.phone)} · ${LANG[p.lang]}</div></div><span></span><button data-staff="${p.id}">Edit</button></div>`;
    return `<section class="panel"><h2>Who gets new orders</h2><p class="small">If nobody answers within ${h(S.settings.escalate_minutes)} minutes, the order moves to the next person. The owner is always last.</p>${list(S.staff.map((p, i) => row(p, i + 1)), 'No one receives orders yet. <button data-staff="0">Add the first person</button>')}</section>
    <section class="panel"><h2>Riders</h2><p class="small">Riders only see deliveries you give them.</p>${list(S.riders.map(p => row(p)), 'No riders yet. Add a person and choose the role Rider if you deliver.')}</section>`;
  },
  reports() {
    if (!rep) return bones(6);
    const r = rep, max = Math.max(1, ...r.days.map(d => d.total)), w = r.accept_seconds;
    return `<div class="reports"><form class="panel row" id="range"><label for="rf" style="margin:0">From</label><input id="rf" type="date" value="${r.from}" required style="width:auto"><label for="rt" style="margin:0">to</label><input id="rt" type="date" value="${r.to}" required style="width:auto"><button class="go">Show</button><button type="button" data-export>Download for Excel</button></form>
    <div class="sum"><span><b>${r.orders}</b>orders</span><span><b>${money(r.total)}</b>sales</span><span><b>${money(r.average)}</b>average order</span>${r.vat ? `<span><b>${money(r.vat)}</b>VAT included</span>` : ''}<span><b>${r.lost}</b>rejected or cancelled</span>${w != null ? `<span><b>${w < 60 ? w + ' sec' : Math.round(w / 60) + ' min'}</b>average time to accept</span>` : ''}</div>
    ${r.orders ? `<section class="panel scroll"><h2>Sales by day</h2><table>${r.days.map(d => `<tr><td>${d.day}</td><td>${d.orders}</td><td style="width:50%"><div class="bar" style="width:${d.total / max * 100}%"></div></td><td class="r">${money(d.total)}</td></tr>`).join('')}</table></section>
    <div class="pair"><section class="panel scroll"><h2>Best sellers</h2><table>${r.top.map(i => `<tr><td>${h(i.name)}</td><td>${i.qty} sold</td><td class="r">${money(i.total)}</td></tr>`).join('')}</table></section>
    <section class="panel scroll"><h2>Payments</h2><table><tr><th>Method</th><th>Orders</th><th class="r">Unpaid</th><th class="r">Total</th></tr>${Object.entries(r.pay).map(([k, p]) => `<tr><td>${PAY[k]}</td><td>${p.orders}</td><td class="r">${money(p.unpaid)}</td><td class="r">${money(p.total)}</td></tr>`).join('')}</table></section></div>` : '<div class="empty">No sales in these dates. Choose a longer period, or check that you are taking orders.</div><br>'}
    <section class="panel scroll"><h2>Find any order</h2><input id="fq" type="search" class="find" aria-label="Order number, name or phone" placeholder="Order number, name or phone" value="${h(found?.q)}"><div id="fres">${foundList()}</div></section></div>`;
  },
  settings() {
    const s = S.settings, f = (k, l, x = '') => `<div><label for="${k}">${l}</label><input id="${k}" name="${k}" value="${h(s[k])}" ${x}></div>`, c = (k, l) => `<label class="chk"><input type="checkbox" name="${k}" ${s[k] === '1' ? 'checked' : ''}>${l}</label>`, m = (k, l) => `<div><label for="${k}">${l}</label><input id="${k}" name="${k}" data-money type="number" min="0" step="0.01" required value="${cash(s[k])}"></div>`;
    const hrs = JSON.parse(s.hours);
    return `<div class="conf"><div class="secs">${Object.entries(SECS).map(([k, v]) => `<button data-sec="${k}">${v}</button>`).join('')}</div><div><form id="set"><section class="panel" data-secbox="general"><h2>Restaurant</h2><div class="grid2">${f('business', 'Business name', 'required maxlength="60"')}${f('currency', 'Currency', 'required maxlength="3"')}${f('tz', 'Time zone', 'required')}${f('escalate_minutes', 'Minutes before an order moves on', 'type="number" min="1" max="120" required')}</div></section>
    <section class="panel" data-secbox="hours"><h2>Opening hours</h2>${c('hours_on', 'Open and close automatically')}<p class="small">For a night shift, set a closing time earlier than the opening time.</p>${hrs.map((d, i) => `<div class="hr"><label class="chk" style="margin:0"><input type="checkbox" data-h="${i}" ${d.on ? 'checked' : ''}>${DAYS[i]}</label><input type="time" aria-label="${DAYS[i]} opens" data-from="${i}" value="${d.from}" required><input type="time" aria-label="${DAYS[i]} closes" data-to="${i}" value="${d.to}" required></div>`).join('')}</section>
    <section class="panel" data-secbox="delivery"><h2>Delivery</h2>${c('delivery', 'Offer delivery')}<div class="grid2">${m('delivery_fee', 'Delivery fee <small>when you have no areas</small>')}${m('min_order', 'Minimum order')}</div><h3>Areas</h3>${S.zones.map(z => `<div class="it"><div><b>${h(z.name)}</b><div class="small">Fee ${money(z.fee)}${z.min_order ? ` · minimum ${money(z.min_order)}` : ''}</div></div><span></span><button type="button" data-zone="${z.id}">Edit</button></div>`).join('')}<button type="button" data-zone="0">Add area</button></section>
    <section class="panel" data-secbox="payments"><h2>Payments</h2>${c('pay_cash', 'Cash')}${c('pay_transfer', 'Bank transfer')}<label for="transfer_details">Transfer details <small>sent to customers who choose transfer</small></label><textarea id="transfer_details" name="transfer_details" maxlength="500">${h(s.transfer_details)}</textarea>${c('pay_link', 'Pay online')}
    <label for="pay_key">Moyasar secret key <small>${S.has_pay_key ? 'saved; leave empty to keep it' : 'orders are marked paid automatically'}</small></label><input id="pay_key" name="pay_key" type="password" autocomplete="off">${S.has_pay_key ? '<label class="chk"><input type="checkbox" name="pay_key_remove">Remove the saved key</label>' : ''}${f('link_template', 'Or your own payment link <small>{amount} and {order} are filled in; you mark these paid yourself</small>', 'placeholder="https://"')}</section>
    <section class="panel" data-secbox="vat"><h2>Receipts and VAT</h2><div class="grid2">${f('vat_number', 'VAT number <small>15 digits, leave empty if not registered</small>', 'inputmode="numeric"')}${f('vat_rate', 'VAT rate %', 'type="number" min="0" max="50" required')}</div>${f('address', 'Address on receipts', 'maxlength="200"')}</section>
    <section class="panel" data-secbox="whatsapp"><h2>WhatsApp</h2><p>${S.connected ? 'A WhatsApp number is connected.' : 'No WhatsApp number is connected yet. Your platform admin does this.'}</p>${f('staff_template', 'Staff alert template <small>optional; wakes staff who have not written in 24 hours</small>')}</section><p data-save><button class="go">Save settings</button></p></form>
    <section class="panel" data-secbox="logins"><h2>Dashboard logins</h2>${list(S.users.map(u => `<div class="it"><div>${h(u.email)}<div class="small">${u.role === 'staff' ? 'Staff: orders, chats and stock' : 'Manager: everything'}</div></div><button data-pass="${u.id}">Change password</button><button class="bad" data-deluser="${u.id}">Remove</button></div>`), 'Only the platform admin can sign in right now.')}<p><button data-adduser>Add login</button></p></section><section class="panel" data-secbox="backup"><h2>Backup</h2><p>Cloudflare keeps the history of your database by itself. You can also keep your own copy of this restaurant: menu, team, customers, orders and chats.</p><p class="small">The file holds customer names, numbers and addresses. Store it somewhere safe.</p><p><button data-backup>Download backup</button></p></section></div></div>`;
  },
  shops() {
    return `${checkPanel()}<section class="panel">${list(ME.tenants.map(t => `<div class="it ${t.active ? '' : 'off'}"><div><b>${h(t.name)}</b><div class="small">${t.active ? '' : 'Paused · '}${t.demo ? 'Practice restaurant with invented orders. Nothing is sent to WhatsApp.' : t.wa_phone_id ? 'WhatsApp connected' : 'WhatsApp not connected'}</div></div><button data-goshop="${t.id}">Open</button>${t.demo ? '<button class="bad" data-unsample>Remove</button>' : `<button data-shop="${t.id}">Edit</button>`}</div>`), 'Add your first restaurant.')}</section>`;
  },
  help() {
    const list = Object.entries(HELP).filter(([, t]) => !t.admin || ME.super), t = HELP[topic];
    const can = k => k === 'shops' ? ME.super : !!S;
    return `<div class="conf"><div class="secs">${list.map(([k, x]) => `<button data-topic="${k}" ${k === topic ? 'aria-current="true"' : ''}>${x.title}</button>`).join('')}</div><section class="panel help"><h2>${t.title}</h2><p class="intro">${t.intro}</p>${t.parts.map(p => `<h3>${p.h}</h3>${p.steps ? `<ol>${p.steps.map(x => `<li>${h(x)}</li>`).join('')}</ol>` : ''}${p.notes ? `<ul>${p.notes.map(x => `<li>${h(x)}</li>`).join('')}</ul>` : ''}${p.hook ? `<code>${h(location.origin)}/webhook/whatsapp</code><button data-copy="${h(location.origin)}/webhook/whatsapp">Copy address</button>` : ''}${p.go && can(p.go[0]) ? `<button data-tab="${p.go[0]}" ${p.go[2] ? `data-tosec="${p.go[2]}"` : ''}>${p.go[1]}</button>` : ''}`).join('')}</section></div>`;
  },
  demo() {
    return `<div class="notice">Practice mode: nothing is sent to WhatsApp. Order as the customer, then answer as staff. <button data-skip>Skip the wait (nobody answered)</button></div><div class="sims">${people().map(p => `<section class="ph"><h3>${h(p.name)}${p.role && p.role !== p.name.toLowerCase() ? ` · ${p.role}` : ''}</h3><div class="chat" data-chat="${h(p.phone)}"></div><form data-say="${h(p.phone)}"><input aria-label="Message as ${h(p.name)}" placeholder="Type hi" autocomplete="off"><button class="go">Send</button></form></section>`).join('')}</div>`;
  }
};
const SECS = { general: 'Restaurant', hours: 'Opening hours', delivery: 'Delivery', payments: 'Payments', vat: 'Receipts and VAT', whatsapp: 'WhatsApp', logins: 'Logins', backup: 'Backup' };
let sec = 'general', topic = 'start';
function showSec(k = sec) {
  sec = k;
  document.querySelectorAll('[data-secbox]').forEach(x => x.hidden = x.dataset.secbox !== k);
  document.querySelectorAll('[data-sec]').forEach(x => x.toggleAttribute('aria-current', x.dataset.sec === k));
  const p = $('[data-save]'); if (p) p.hidden = ['logins', 'backup'].includes(k);
}
let checks = null;
function checkPanel() {
  const word = { ok: 'Working', bad: 'Needs attention', skip: 'Optional' }, groups = [...new Set((checks || []).map(c => c.group))], bad = (checks || []).filter(c => c.state === 'bad').length;
  return `<section class="setup" style="max-width:940px"><div class="row" style="justify-content:space-between"><div><h2>Connection check</h2><p style="margin:0">${!checks ? 'See whether everything is connected and what is missing.' : bad ? `${bad} ${bad === 1 ? 'thing needs' : 'things need'} attention.` : 'Everything needed is working.'}</p></div><button data-check>${checks ? 'Check again' : 'Check now'}</button></div>${groups.map(g => `<h3 style="font-size:15px;margin:18px 0 6px">${h(g)}</h3><ul>${checks.filter(c => c.group === g).map(c => `<li class="ck ${c.state}">${icon(c.state === 'ok' ? 'ok' : 'todo')}<span><b>${h(c.name)}</b><br>${h(c.text)}</span><b class="st">${word[c.state]}</b></li>`).join('')}</ul>`).join('')}</section>`;
}
function setup() {
  if (!ME.manager) return '';
  const steps = [['Add your menu', S.items.length, 'menu'], ['Add the people who receive orders', S.staff.length, 'staff'], ['Connect a WhatsApp number', S.connected || S.demo, ME.super ? 'shops' : 'settings']];
  if (steps.every(x => x[1])) return '';
  return `<section class="setup"><h2>Finish setting up ${h(S.name)}</h2><p>Customers can order once these are done.</p><ul>${steps.map(([t, ok, to]) => `<li class="${ok ? 'ok' : ''}">${icon(ok ? 'ok' : 'todo')}<span>${t}</span>${ok ? 'Done' : `<button data-tab="${to}" ${to === 'settings' ? 'data-tosec="whatsapp"' : ''}>Set up</button>`}</li>`).join('')}</ul></section>`;
}
const HEAD = {
  orders: ['Orders', 'Accept, prepare and hand over.'], chats: ['Chats', 'Customers who asked to talk to your team.'],
  menu: ['Menu', 'What customers see in WhatsApp.', '<button class="go" data-item="0">Add item</button>'], staff: ['Team', 'Who receives orders and who delivers them.', '<button class="go" data-staff="0">Add person</button>'],
  reports: ['Reports', 'Sales, best sellers and past orders.'], settings: ['Settings', 'How this restaurant takes orders.'],
  shops: ['Restaurants', 'Each one has its own menu, orders, team and logins.', '<div class="row"><button data-sample>Load demo restaurant</button><button class="go" data-shop="0">Add restaurant</button></div>'], demo: ['Try it', 'Order as a customer and answer as staff.'], help: ['Help', 'Short guides for setting up and running your restaurant.']
};
function alerts() {
  if (!S || S.demo) return '';
  return S.failed.length ? `<div class="notice alert"><b>Some WhatsApp messages did not arrive (last 24 hours)</b><ul>${S.failed.map(f => `<li>${h(f.name || '+' + f.phone)}: ${h(f.error)}</li>`).join('')}</ul></div>` : '';
}
function render() {
  const wait = !S && !!(tid || !ME.super) && !['shops', 'help'].includes(tab), tabs = { ...(S || wait ? { orders: 'Orders', chats: 'Chats', menu: 'Menu', ...(ME.manager ? { staff: 'Team', reports: 'Reports', settings: 'Settings' } : {}) } : {}), ...(ME.super ? { shops: 'Restaurants' } : {}), ...(S?.demo ? { demo: 'Try it' } : {}), help: 'Help' };
  const label = !S ? '' : S.settings.open !== '1' ? 'Closed' : S.is_open ? 'Taking orders' : 'Outside opening hours', [title, sub, act = ''] = HEAD[tab], action = tab === 'menu' && !ME.manager ? '' : act;
  const typing = ['fq', 'mq'].includes(document.activeElement?.id) ? document.activeElement : null, keep = typing && { id: typing.id, value: typing.value, at: typing.selectionStart };
  app.innerHTML = `<div class="shell"><div class="side">${brand}<nav aria-label="Main">${Object.entries(tabs).map(([k, v]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}>${icon(k)}${v}</button>`).join('')}</nav>${ME.locked ? `<div class="who"><div>${ME.super ? 'Platform admin' : h(ME.email) + (ME.manager ? '' : ' (staff)')}</div><button data-logout>Sign out</button></div>` : ''}</div>
  <div><div class="top">${ME.super && ME.tenants.length ? `<select id="shop" aria-label="Restaurant">${ME.tenants.map(t => `<option value="${t.id}" ${String(t.id) === tid ? 'selected' : ''}>${h(t.name)}</option>`).join('')}</select>` : `<span class="shopname">${h(S?.name)}</span>`}${S ? `<span class="open ${S.is_open ? 'on' : ''}">${label}</span>${ME.manager ? `<button data-openshop>${S.settings.open === '1' ? 'Stop orders' : 'Start orders'}</button>` : ''}` : ''}</div>
  <main><div class="head"><div><h1>${title}</h1><p>${sub}</p></div>${action}</div>${wait ? (tab === 'orders' ? `<div class="board">${'<div class="col">' + bones(3) + '</div>'}${('<div class="col">' + bones(2) + '</div>').repeat(3)}</div>` : bones(6)) : alerts() + VIEWS[tab]()}</main></div></div>`;
  if (wait) return;
  if (tab === 'settings') showSec();
  if (S) badge();
  const box = keep && $('#' + keep.id); if (box) { box.value = keep.value; box.focus(); try { box.setSelectionRange(keep.at, keep.at); } catch {} }
  seen = {}; drawSims().catch(() => {}); 
}
const sim = async (phone, text, id = '') => { await api('sim', { phone, name: phone === CUSTOMER.phone ? 'Ahmed' : '', text, id }); await load(true); await drawSims(); };

// ---- dialogs ----
const allOrders = () => [...S.orders, ...(found?.orders || [])];
function openOrder(id) {
  const o = allOrders().find(x => x.id === id);
  dlg.innerHTML = `<h2>${o.code} · ${o.status}</h2><div>${h(o.name)} · +${h(o.phone)}</div><div>${delivery(o) ? `Deliver to: ${h([o.zone, o.address].filter(Boolean).join(', '))}` : 'Pickup'}</div>${o.note ? `<div class="notice" style="margin:10px 0 0">${h(o.note)}</div>` : ''}
  <ul class="lines">${o.items.map(i => `<li><span>${i.qty} × ${h(i.name)}</span><span>${money(i.price * i.qty)}</span></li>`).join('')}${o.fee ? `<li><span>Delivery</span><span>${money(o.fee)}</span></li>` : ''}<li><b>Total</b><b>${money(o.total)}</b></li>${o.vat ? `<li class="small"><span>VAT included</span><span>${money(o.vat)}</span></li>` : ''}</ul>
  <div>${payTag(o)}</div><ul class="log">${o.history.map(x => `<li>${new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${h(x.what)}</li>`).join('')}</ul>
  ${acts(o)}<div class="row" style="margin-top:12px"><button data-close>Close</button><button data-print="${o.id}">Print receipt</button><button data-write="${h(o.phone)}">Message customer</button>${o.status === 'new' ? btn(o, 'reject', 'Reject order', 'bad') : ['accepted', 'ready', 'out'].includes(o.status) ? btn(o, 'cancel', 'Cancel order', 'bad') : ''}</div>`;
  dlg.showModal();
}
// Saudi simplified invoice QR: seller, VAT number, time, total, VAT as tag-length-value.
function vatQr(o) {
  const e = new TextEncoder(), s = S.settings, bytes = [s.business, s.vat_number, o.created_at.replace(/\.\d+Z$/, 'Z'), cash(o.total), cash(o.vat)].flatMap((v, i) => { const b = e.encode(v); return [i + 1, b.length, ...b]; });
  const q = qrcode(0, 'M'); q.addData(btoa(String.fromCharCode(...bytes))); q.make(); return q.createSvgTag({ scalable: true });
}
function printOrder(id) {
  const o = allOrders().find(x => x.id === id), s = S.settings, tax = o.vat > 0 && s.vat_number;
  $('#print').innerHTML = `<h1>${h(s.business)}</h1>${s.address ? `<p>${h(s.address)}</p>` : ''}<p><b>${tax ? 'Simplified Tax Invoice<br>فاتورة ضريبية مبسطة' : 'Receipt'}</b></p>${tax ? `<p>VAT ${h(s.vat_number)}</p>` : ''}<p>${o.code} · ${new Date(o.created_at).toLocaleString('en-GB', { timeZone: s.tz, dateStyle: 'medium', timeStyle: 'short' })}</p><p>${h(o.name)} · ${delivery(o) ? 'Delivery: ' + h([o.zone, o.address].filter(Boolean).join(', ')) : 'Pickup'}</p>${o.note ? `<p><b>${h(o.note)}</b></p>` : ''}
  <table>${o.items.map(i => `<tr><td>${i.qty} × ${h(i.name)}</td><td class="r">${cash(i.price * i.qty)}</td></tr>`).join('')}${o.fee ? `<tr><td>Delivery</td><td class="r">${cash(o.fee)}</td></tr>` : ''}${tax ? `<tr><td>Total without VAT</td><td class="r">${cash(o.total - o.vat)}</td></tr><tr><td>VAT</td><td class="r">${cash(o.vat)}</td></tr>` : ''}<tr><td><b>Total ${h(s.currency)}</b></td><td class="r"><b>${cash(o.total)}</b></td></tr></table><p>${PAY[o.pay_method]} · ${['Unpaid', 'Paid', 'Refunded'][o.paid]}</p>${tax ? vatQr(o) : ''}`;
  window.print();
}
function form(title, body, buttons, save) {
  dlg.innerHTML = `<form><h2>${title}</h2>${body}<p class="row"><button class="go">Save</button><button type="button" data-close>Cancel</button>${buttons}</p></form>`;
  dlg.querySelector('form').onsubmit = guard(async e => { e.preventDefault(); await save(); dlg.close(); if (ME.super) ME = await api('me'); if (tid) await load(); else render(); toast('Saved'); });
  dlg.showModal();
}
const F = (id, l, v = '', x = '') => `<label for="${id}">${l}</label><input id="${id}" value="${h(v)}" ${x}>`, val = id => $('#' + id).value;
const vrow = (v = {}, extra) => `<div class="vr" data-v="${v.id || ''}"><input aria-label="Name" placeholder="${extra ? 'Extra cheese' : 'Size (optional)'}" maxlength="${extra ? 24 : 20}" value="${h(v.name)}" ${extra ? 'required' : ''}><input aria-label="Price" type="number" min="0" step="0.01" placeholder="Price" required value="${v.price != null ? cash(v.price) : ''}"><button type="button" data-rmv>Remove</button></div>`;
const rows = id => [...dlg.querySelectorAll(`#${id} .vr`)].map(r => ({ id: r.dataset.v, name: r.children[0].value, price: cents(r.children[1].value) }));
function editItem(id) {
  const i = S.items.find(x => x.id === id) || { variants: [{}], addons: [] };
  form(id ? 'Edit item' : 'Add item', `${F('in', 'Name', i.name, 'required maxlength="60"')}${F('ic', 'Category', i.category, 'list="cats" required maxlength="24"')}<datalist id="cats">${[...new Set(S.items.map(x => x.category))].map(c => `<option value="${h(c)}">`).join('')}</datalist>${F('idd', 'Description <small>optional</small>', i.description, 'maxlength="200"')}${F('ip', 'Photo link <small>optional, https</small>', i.image_url)}<label>Prices</label><div id="vs">${i.variants.map(v => vrow(v)).join('')}</div><button type="button" data-addv>Add a size</button><label>Extras <small>optional</small></label><div id="as">${i.addons.map(v => vrow(v, 1)).join('')}</div><button type="button" data-adda>Add an extra</button>`, id ? `<button type="button" class="bad" data-del="items/delete" data-id="${id}">Delete</button>` : '',
    () => api('items', { id, name: val('in'), category: val('ic'), description: val('idd'), image_url: val('ip'), variants: rows('vs'), addons: rows('as') }));
}
function editStaff(id) {
  const p = people().find(x => x.id === id) || { role: 'staff', position: S.staff.length + 1, lang: 'en' }, sel = (o, c) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === c ? 'selected' : ''}>${v}</option>`).join('');
  form(id ? 'Edit person' : 'Add person', `${F('sn', 'Name', p.name, 'required maxlength="24"')}${F('sp', 'WhatsApp number <small>with country code</small>', p.phone, 'inputmode="tel" required')}<label for="sr">Role</label><select id="sr">${sel({ staff: 'Staff', owner: 'Owner', rider: 'Rider' }, p.role)}</select><label for="sl">Language</label><select id="sl">${sel(LANG, p.lang)}</select>${F('so', 'Turn <small>1 gets orders first</small>', p.position, 'type="number" min="1" max="99" required')}`, id ? `<button type="button" class="bad" data-del="staff/delete" data-id="${id}">Remove</button>` : '',
    () => api('staff', { id, name: val('sn'), phone: val('sp'), role: val('sr'), lang: val('sl'), position: val('so') }));
}
function editZone(id) {
  const z = S.zones.find(x => x.id === id) || { fee: 0, min_order: 0 };
  form(id ? 'Edit area' : 'Add area', `${F('zn', 'Area name', z.name, 'required maxlength="24"')}${F('zf', 'Delivery fee', cash(z.fee), 'type="number" min="0" step="0.01" required')}${F('zm', 'Minimum order', cash(z.min_order), 'type="number" min="0" step="0.01" required')}`, id ? `<button type="button" class="bad" data-del="zones/delete" data-id="${id}">Remove</button>` : '', () => api('zones', { id, name: val('zn'), fee: cents(val('zf')), min_order: cents(val('zm')) }));
}
function editShop(id) {
  const t = ME.tenants.find(x => x.id === id) || { active: 1 }, pw = 'type="password" autocomplete="new-password"';
  form(id ? 'Edit restaurant' : 'Add restaurant', `${F('tn', 'Restaurant name', t.name, 'required maxlength="60"')}${id ? `<label class="chk"><input type="checkbox" id="ta" ${t.active ? 'checked' : ''}>Active</label>` : F('te', 'Manager email', '', 'type="email" required') + F('tp', 'Manager password <small>10 characters or more</small>', '', pw + ' minlength="10" required')}${F('tw', 'WhatsApp phone number ID <small>from Meta, can be added later</small>', t.wa_phone_id, 'inputmode="numeric"')}${F('tk', `WhatsApp token <small>${t.has_token ? 'saved; leave empty to keep it' : 'leave empty to use the shared token'}</small>`, '', pw)}`, '',
    async () => { const r = await api('tenants', { id, name: val('tn'), active: id ? $('#ta').checked : true, email: $('#te')?.value, password: $('#tp')?.value, wa_phone_id: val('tw'), wa_token: val('tk') }); if (!id) { tid = String(r.id); store.set('tid', tid); chat = ''; rep = found = known = null; } });
}
const editUser = id => form(id ? 'Change password' : 'Add login', `${id ? '' : F('ue', 'Email', '', 'type="email" required')}${F('up', 'Password <small>10 characters or more</small>', '', 'type="password" autocomplete="new-password" minlength="10" required')}${id ? '' : '<label for="ur">Role</label><select id="ur"><option value="staff">Staff: orders, chats and stock</option><option value="manager">Manager: everything</option></select>'}`, '', () => api(id ? 'users/password' : 'users', { id, email: $('#ue')?.value, password: val('up'), role: $('#ur')?.value }));
async function pickShop(id) { if (['demo', 'shops'].includes(tab)) tab = 'orders'; tid = String(id); store.set('tid', tid); chat = menuQ = ''; S = rep = found = known = chats = null; render(); await load(); }
const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const NEXT = { accept: 'accepted', reject: 'rejected', ready: 'ready', done: 'done', cancel: 'cancelled' };
const doOrder = (id, action) => optimistic(() => {
  const o = S.orders.find(x => x.id === id); if (!o) return;
  if (action === 'paid') o.paid = 1; else if (action === 'refunded') o.paid = 2; else o.status = NEXT[action];
}, () => api(`orders/${id}/${action}`, {}));
let asked = 0;
const search = debounce(async q => {
  const n = ++asked, show = () => { const e = $('#fres'); if (e) e.innerHTML = foundList(); };
  if (!q) { found = null; return show(); }
  found = { q, page: 0, orders: [], wait: true }; show();
  try { const r = await api('search?q=' + encodeURIComponent(q)); if (n === asked) { found = { q, page: 0, ...r }; show(); } } // ignore late answers to older searches
  catch (e) { if (n === asked) { found = null; show(); } if (e) toast(e.message); }
});
const filterMenu = debounce(() => { const e = $('#mres'); if (e) e.innerHTML = menuList(); }, 200);
document.addEventListener('input', e => { if (e.target.id === 'fq') search(e.target.value.trim()); if (e.target.id === 'mq') { menuQ = e.target.value; filterMenu(); } });

document.addEventListener('click', guard(async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset, has = k => k in d;
  if (d.sec) showSec(d.sec);
  else if (d.topic) { topic = d.topic; render(); $(`[data-topic="${topic}"]`).focus(); }
  else if (d.copy) { await navigator.clipboard.writeText(d.copy); toast('Copied'); }
  else if (d.tab) { tab = d.tab; if (d.tosec) sec = d.tosec; if (tab === 'reports') rep = null; render(); if (S || (tid && !['shops', 'help'].includes(tab))) await load(false, true); }
  else if (d.act) { if (['reject', 'cancel'].includes(d.act) && !await ask(d.act === 'reject' ? 'Reject this order?' : 'Cancel this order?', 'The customer will be told on WhatsApp.', d.act === 'reject' ? 'Reject order' : 'Cancel order')) return; if (dlg.open) dlg.close(); await doOrder(Number(d.id), d.act); }
  else if (d.open) openOrder(Number(d.open));
  else if (d.print) printOrder(Number(d.print));
  else if (d.write) { dlg.close(); tab = 'chats'; chat = d.write; threadShow = 80; render(); await load(); }
  else if (has('close')) dlg.close();
  else if (d.item) editItem(Number(d.item));
  else if (d.staff) editStaff(Number(d.staff));
  else if (d.zone) editZone(Number(d.zone));
  else if (d.shop) editShop(Number(d.shop));
  else if (has('check')) { b.disabled = true; b.textContent = 'Checking…'; try { checks = await api('checks'); } finally { render(); } }
  else if (has('sample')) {
    if (ME.tenants.some(t => t.demo) && !await ask('Start the demo again?', 'The demo restaurant goes back to fresh sample orders. Your real restaurants are not touched.', 'Start again')) return;
    b.disabled = true; try { const r = await api('tenants/sample', {}); ME = await api('me'); await pickShop(r.id); toast('Demo restaurant is ready'); } finally { b.disabled = false; }
  }
  else if (has('unsample')) { if (await ask('Remove the demo restaurant?', 'Its sample menu, orders and chats are deleted. Your real restaurants are not touched.', 'Remove demo')) { await api('tenants/sample/delete', {}); S = null; tab = 'shops'; known = rep = found = null; chat = ''; await start(); } }
  else if (d.goshop) await pickShop(d.goshop);
  else if (d.pass) editUser(Number(d.pass));
  else if (has('adduser')) editUser(0);
  else if (d.deluser) { if (await ask('Remove this login?', 'This person will be signed out and can no longer open the dashboard.', 'Remove login')) { await api('users/delete', { id: d.deluser }); await load(); } }
  else if (has('addv')) $('#vs').insertAdjacentHTML('beforeend', vrow());
  else if (has('adda')) $('#as').insertAdjacentHTML('beforeend', vrow({}, 1));
  else if (has('rmv')) { const box = b.closest('#vs,#as'); if (box.id === 'as' || box.children.length > 1) b.parentElement.remove(); else toast('Keep at least one price.'); }
  else if (d.del) { if (await ask('Remove this?', 'It will disappear from the dashboard and from WhatsApp. Past orders are kept.', 'Remove')) { await api(d.del, { id: d.id }); await load(); } }
  else if (has('openshop')) { const open = S.settings.open === '1' ? '0' : '1'; await optimistic(() => { S.settings.open = open; S.is_open = open === '1'; }, () => api('settings', { open })); render(); }
  else if (has('logout')) { await api('logout', {}); S = ME = chats = rep = found = known = checks = null; tab = 'orders'; chat = menuQ = ''; login(); }
  else if (d.chatwith) { chat = d.chatwith; threadShow = 80; render(); await drawChat(); }
  else if (has('morechats')) { chatShow += 40; await load(); }
  else if (has('older')) { threadShow = 300; seen = {}; await drawChat(); }
  else if (has('clearmenu')) { menuQ = $('#mq').value = ''; $('#mres').innerHTML = menuList(); $('#mq').focus(); }
  else if (has('backup')) { b.disabled = true; try { const r = await request('backup'); save(await r.blob(), `backup-${S.today}.json`); } finally { b.disabled = false; } }
  else if (has('endchat')) { await api(`chats/${chat}/close`, {}); chat = ''; await load(); }
  else if (has('export')) { const r = await request(`export?from=${rep.from}&to=${rep.to}`); save(await r.blob(), `orders-${rep.from}-to-${rep.to}.csv`); }
  else if (has('morefound')) { const r = await api(`search?q=${encodeURIComponent(found.q)}&page=${++found.page}`); found.orders.push(...r.orders); found.more = r.more; $('#fres').innerHTML = foundList(); }
  else if (d.tap) await sim(d.phone, d.title, d.tap);
  else if (has('skip')) { const r = await api('sim/skip', {}); toast(r.moved ? 'Passed to the next person' : 'No order left to pass on'); await drawSims(); }
}));
document.addEventListener('invalid', e => { const x = e.target.closest('[data-secbox]'); if (x?.hidden) { showSec(x.dataset.secbox); e.target.focus(); } }, true);
document.addEventListener('change', guard(async e => {
  const x = e.target, d = x.dataset;
  if (d.avail) { const on = x.checked; await optimistic(() => { S.items.find(i => i.id === Number(d.avail)).available = on ? 1 : 0; }, () => api('items/available', { id: d.avail, available: on })); }
  if (d.rider && x.value) { const rider = Number(x.value); x.blur(); if (dlg.open) dlg.close(); await optimistic(() => { Object.assign(S.orders.find(o => o.id === Number(d.rider)) || {}, { status: 'out', rider_id: rider }); }, () => api(`orders/${d.rider}/assign`, { rider })); }
  if (x.id === 'shop') await pickShop(x.value);
}));
document.addEventListener('submit', guard(async e => {
  const f = e.target, i = f.querySelector('input');
  if (f.dataset.say || 'reply' in f.dataset || ['set', 'range'].includes(f.id)) e.preventDefault(); else return;
  if (f.dataset.say) { const t = i.value.trim(); if (t) { i.value = ''; await sim(f.dataset.say, t); } }
  else if ('reply' in f.dataset) { const t = i.value.trim(); if (t) {
    const box = $('[data-thread]'), mine = document.createElement('div'); mine.className = 'b out'; mine.dir = 'auto'; mine.textContent = t; box.append(mine); box.scrollTop = box.scrollHeight; i.value = '';
    try { await api('chats/' + chat, { text: t }); } catch (e) { mine.remove(); if (!i.value) i.value = t; throw e; }
    await load(true);
  } }
  else if (f.id === 'range') { await loadReport(val('rf'), val('rt')); render(); }
  else {
    const v = Object.fromEntries(new FormData(f));
    for (const k of ['hours_on', 'delivery', 'pay_cash', 'pay_transfer', 'pay_link']) v[k] = v[k] ? '1' : '0';
    f.querySelectorAll('[data-money]').forEach(x => v[x.name] = cents(x.value));
    v.currency = v.currency.toUpperCase();
    v.hours = JSON.stringify(DAYS.map((_, n) => ({ on: f.querySelector(`[data-h="${n}"]`).checked ? 1 : 0, from: f.querySelector(`[data-from="${n}"]`).value, to: f.querySelector(`[data-to="${n}"]`).value })));
    await api('settings', v); await load(); toast('Settings saved');
  }
}));
setInterval(() => { if (S && !document.hidden && !busy) { load(true).catch(() => {}); drawSims().catch(() => {}); } }, 5000);
guard(start)();
