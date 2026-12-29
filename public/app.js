const $ = s => document.querySelector(s), app = $('#app'), dlg = $('#dlg');
const h = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
let S, tab = 'orders', knownNew = null, chats = {};
const money = n => `${h(S.settings.currency)} ${(n / 100).toFixed(2)}`;
const code = o => `T${1000 + o.id}`;
const PAY = { cash: 'Cash', transfer: 'Bank transfer', link: 'Payment link' };
const PEOPLE = () => [{ name: 'Customer', phone: '966511111111' }, ...S.staff];

function toast(t) { const e = $('#toast'); e.textContent = t; e.className = 'on'; clearTimeout(toast.t); toast.t = setTimeout(() => e.className = '', 3200); }
async function api(path, body) {
  const r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json();
  if (r.status === 401 && path !== 'login') { S = null; login(); throw null; }
  if (!r.ok) throw new Error(d.error);
  return d;
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { if (e) toast(e.message); } };

function login() {
  dlg.close();
  app.innerHTML = `<form class="login"><div class="brand"><i></i>Tayyar</div><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required><p><button class="go">Sign in</button></p></form>`;
  app.querySelector('form').onsubmit = guard(async e => { e.preventDefault(); await api('login', { password: $('#pw').value }); await load(); });
}
function beep() { try { const c = new AudioContext(), o = c.createOscillator(); o.connect(c.destination); o.frequency.value = 780; o.start(); o.stop(c.currentTime + .25); } catch {} }
async function load(quiet) {
  const next = await api('state'), before = JSON.stringify(S);
  S = next;
  const n = S.orders.filter(o => o.status === 'new').map(o => o.id);
  if (knownNew && n.some(i => !knownNew.includes(i))) beep();
  knownNew = n;
  document.title = (n.length ? `(${n.length}) ` : '') + 'Tayyar order desk';
  if (!quiet || (tab === 'orders' && before !== JSON.stringify(S))) render();
}

const ago = o => { const m = Math.max(0, Math.round((Date.now() - Date.parse(o.created_at)) / 60000)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : new Date(o.created_at).toLocaleDateString(); };
const step = o => ({ new: ['accept', 'Accept'], accepted: ['ready', 'Mark ready'], ready: ['done', o.fulfilment === 'delivery' ? 'Delivered' : 'Picked up'] })[o.status];
const canPay = o => !o.paid && !['rejected', 'cancelled', 'new'].includes(o.status);
const payTag = o => `<span class="${o.paid ? 'paid' : 'unpaid'}">${o.paid ? 'Paid' : 'Unpaid'}</span> · ${PAY[o.pay_method]}`;
const acts = o => `<div class="row">${step(o) ? `<button class="go" data-act="${step(o)[0]}" data-id="${o.id}">${step(o)[1]}</button>` : ''}${canPay(o) ? `<button data-act="paid" data-id="${o.id}">Mark paid</button>` : ''}</div>`;
const ticket = o => {
  const who = S.staff.find(p => p.id === o.staff_id);
  return `<article class="tk"><div class="top"><button class="code" data-open="${o.id}">${code(o)}</button><span class="small">${ago(o)}</span></div>
  <div>${h(o.name)} · ${o.fulfilment === 'delivery' ? 'Delivery' : 'Pickup'}</div>
  <ul>${o.items.map(i => `<li>${i.qty} × ${h(i.name)}</li>`).join('')}</ul>
  <div><b>${money(o.total)}</b> · ${payTag(o)}</div>
  <div class="small">${o.status === 'new' ? (who ? `Waiting for ${h(who.name)}` : 'No staff added yet') : h(o.handled_by ? `${o.status} by ${o.handled_by}` : o.status)}</div>${acts(o)}</article>`;
};
const VIEWS = {
  orders() {
    const cols = [['New', ['new'], '--new', 'New orders land here.'], ['Preparing', ['accepted'], '--prep', 'Accept an order to start it.'], ['Ready', ['ready'], '--ready', 'Finished food waits here.'], ['Closed', ['done', 'rejected', 'cancelled'], '--dim', 'Completed orders end up here.']];
    const today = S.orders.filter(o => new Date(o.created_at).toDateString() === new Date().toDateString() && !['rejected', 'cancelled'].includes(o.status));
    return `<div class="sum"><span><b>${today.length}</b>orders today</span><span><b>${money(today.reduce((t, o) => t + o.total, 0))}</b>ordered</span><span><b>${money(today.filter(o => !o.paid).reduce((t, o) => t + o.total, 0))}</b>still unpaid</span></div>
    <div class="board">${cols.map(([t, st, c, e]) => { const l = S.orders.filter(o => st.includes(o.status)); if (t !== 'Closed') l.reverse(); return `<section class="col" style="--c:var(${c})"><h2>${t}<span>${l.length}</span></h2>${l.slice(0, 40).map(ticket).join('') || `<div class="empty">${e}</div>`}</section>`; }).join('')}</div>`;
  },
  menu() {
    const cats = [...new Set(S.items.map(i => i.category))];
    return `<p><button class="go" data-item="0">Add item</button></p>${cats.map(c => `<section class="panel"><h2>${h(c)}</h2>${S.items.filter(i => i.category === c).map(i => `<div class="it ${i.available ? '' : 'off'}"><div><b>${h(i.name)}</b><div class="small">${i.variants.map(v => `${v.name ? h(v.name) + ' ' : ''}${money(v.price)}`).join(' · ')}</div></div><label class="chk"><input type="checkbox" data-avail="${i.id}" ${i.available ? 'checked' : ''}>In stock</label><button data-item="${i.id}">Edit</button></div>`).join('')}</section>`).join('') || '<div class="empty">Your menu is empty. Add your first item.</div>'}`;
  },
  staff() {
    return `<section class="panel"><h2>Who gets new orders</h2><p class="small">If nobody answers within ${h(S.settings.escalate_minutes)} minutes, the order moves to the next person. The owner is always last.</p>
    ${S.staff.map((p, n) => `<div class="it"><div><b>${n + 1}. ${h(p.name)}</b> ${p.role === 'owner' ? '(owner)' : ''}<div class="small">+${h(p.phone)}</div></div><span></span><button data-staff="${p.id}">Edit</button></div>`).join('') || '<div class="empty">Add the first person who should receive orders.</div>'}
    <p><button class="go" data-staff="0">Add person</button></p></section>`;
  },
  settings() {
    const s = S.settings, f = (k, l, x = '') => `<label for="${k}">${l}</label><input id="${k}" name="${k}" value="${h(s[k])}" ${x}>`, c = (k, l) => `<label class="chk"><input type="checkbox" name="${k}" ${s[k] === '1' ? 'checked' : ''}>${l}</label>`;
    return `<form class="panel" id="set"><h2>Settings</h2>${f('business', 'Business name', 'required maxlength="60"')}${f('currency', 'Currency', 'required maxlength="5"')}${f('escalate_minutes', 'Minutes before an order moves to the next person', 'type="number" min="1" max="120" required')}
    ${c('delivery', 'Offer delivery')}<label for="fee">Delivery fee</label><input id="fee" name="fee" type="number" min="0" step="0.01" required value="${(s.delivery_fee / 100).toFixed(2)}">
    <label>Payment methods</label>${c('pay_cash', 'Cash')}${c('pay_transfer', 'Bank transfer')}<label for="transfer_details">Transfer details <small>sent to customers who choose transfer</small></label><textarea id="transfer_details" name="transfer_details" maxlength="500">${h(s.transfer_details)}</textarea>
    ${c('pay_link', 'Payment link')}${f('link_template', 'Payment link <small>{amount} and {order} are filled in for you</small>', 'placeholder="https://"')}
    <p><button class="go">Save settings</button></p></form>`;
  },
  demo() {
    return `<div class="notice">Practice mode: nothing is sent to WhatsApp. Order as the customer, then answer as staff. <button data-skip>Skip the wait (nobody answered)</button></div><div class="sims">${PEOPLE().map(p => `<section class="ph"><h3>${h(p.name)}${p.role ? ` · ${p.role}` : ''}</h3><div class="chat" data-chat="${h(p.phone)}"></div><form data-say="${h(p.phone)}"><input aria-label="Message as ${h(p.name)}" placeholder="Type hi" autocomplete="off"><button class="go">Send</button></form></section>`).join('')}</div>`;
  }
};
function render() {
  const tabs = { orders: 'Orders', menu: 'Menu', staff: 'Staff', settings: 'Settings', ...(S.demo ? { demo: 'Try it' } : {}) }, open = S.settings.open === '1';
  app.innerHTML = `<header><div class="brand"><i></i>Tayyar</div><nav>${Object.entries(tabs).map(([k, v]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}>${v}</button>`).join('')}</nav><button class="open ${open ? 'on' : ''}" data-openshop>${open ? 'Open: taking orders' : 'Closed: not taking orders'}</button>${S.locked ? '<button class="open" data-logout>Sign out</button>' : ''}</header>
  <main>${S.failed && !S.demo ? `<div class="notice">${S.failed} WhatsApp message(s) failed in the last 24 hours. Check your WhatsApp token and the message log.</div>` : ''}${VIEWS[tab]()}</main>`;
  if (tab === 'demo') { chats = {}; refreshChats(); }
}
async function refreshChats() {
  if (tab !== 'demo') return;
  for (const p of PEOPLE()) {
    const m = await api('sim/' + p.phone), el = document.querySelector(`[data-chat="${p.phone}"]`), sig = m.at(-1)?.id || 0;
    if (!el || chats[p.phone] === sig) continue;
    chats[p.phone] = sig;
    el.innerHTML = m.map(x => { const o = x.buttons || x.list?.rows; return `<div class="b ${x.dir}">${x.image ? `<img src="${h(x.image)}" alt="">` : ''}${h(x.text || x.key).replace(/\*([^*\n]+)\*/g, '<b>$1</b>')}${o ? `<div class="opts">${o.map(b => `<button data-tap="${h(b.id)}" data-title="${h(b.title)}" data-phone="${h(p.phone)}">${h(b.title)}${b.description ? `<small>${h(b.description)}</small>` : ''}</button>`).join('')}</div>` : ''}</div>`; }).join('');
    el.scrollTop = el.scrollHeight;
  }
}
const sim = async (phone, text, id = '') => { await api('sim', { phone, name: phone === PEOPLE()[0].phone ? 'Ahmed' : '', text, id }); await load(true); await refreshChats(); };

function openOrder(id) {
  const o = S.orders.find(x => x.id === id);
  dlg.innerHTML = `<h2>${code(o)} · ${o.status}</h2><div>${h(o.name)} · <a href="https://wa.me/${h(o.phone)}" target="_blank" rel="noopener">+${h(o.phone)}</a></div><div>${o.fulfilment === 'delivery' ? `Deliver to: ${h(o.address)}` : 'Pickup'}</div>
  <ul class="lines">${o.items.map(i => `<li><span>${i.qty} × ${h(i.name)}</span><span>${money(i.price * i.qty)}</span></li>`).join('')}${o.fee ? `<li><span>Delivery</span><span>${money(o.fee)}</span></li>` : ''}<li><b>Total</b><b>${money(o.total)}</b></li></ul>
  <div>${payTag(o)}</div><ul class="log">${o.history.map(x => `<li>${new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${h(x.what)}</li>`).join('')}</ul>
  ${acts(o)}<div class="row"><button data-close>Close</button>${o.status === 'new' ? `<button class="bad" data-act="reject" data-id="${o.id}">Reject order</button>` : ['accepted', 'ready'].includes(o.status) ? `<button class="bad" data-act="cancel" data-id="${o.id}">Cancel order</button>` : ''}</div>`;
  dlg.showModal();
}
const vrow = (v = {}) => `<div class="vr" data-v="${v.id || ''}"><input aria-label="Size" placeholder="Size (optional)" maxlength="20" value="${h(v.name)}"><input aria-label="Price" type="number" min="0" step="0.01" placeholder="Price" required value="${v.price != null ? (v.price / 100).toFixed(2) : ''}"><button type="button" data-rmv>Remove</button></div>`;
function editItem(id) {
  const i = S.items.find(x => x.id === id) || { name: '', description: '', image_url: '', category: '', variants: [{}] };
  dlg.innerHTML = `<form><h2>${id ? 'Edit item' : 'Add item'}</h2><label for="in">Name</label><input id="in" value="${h(i.name)}" required maxlength="60"><label for="ic">Category</label><input id="ic" list="cats" value="${h(i.category)}" required maxlength="24"><datalist id="cats">${[...new Set(S.items.map(x => x.category))].map(c => `<option value="${h(c)}">`).join('')}</datalist><label for="idd">Description <small>optional</small></label><input id="idd" value="${h(i.description)}" maxlength="200"><label for="ip">Photo link <small>optional, https</small></label><input id="ip" value="${h(i.image_url)}"><label>Prices</label><div id="vs">${i.variants.map(vrow).join('')}</div><button type="button" data-addv>Add a size</button><p class="row"><button class="go">Save item</button><button type="button" data-close>Cancel</button>${id ? `<button type="button" class="bad" data-delitem="${id}">Delete</button>` : ''}</p></form>`;
  dlg.querySelector('form').onsubmit = guard(async e => { e.preventDefault(); await api('items', { id, name: $('#in').value, category: $('#ic').value, description: $('#idd').value, image_url: $('#ip').value, variants: [...dlg.querySelectorAll('.vr')].map(r => ({ id: r.dataset.v, name: r.children[0].value, price: Math.round(r.children[1].value * 100) })) }); dlg.close(); await load(); toast('Item saved'); });
  dlg.showModal();
}
function editStaff(id) {
  const p = S.staff.find(x => x.id === id) || { name: '', phone: '', role: 'staff', position: S.staff.length + 1 };
  dlg.innerHTML = `<form><h2>${id ? 'Edit person' : 'Add person'}</h2><label for="sn">Name</label><input id="sn" value="${h(p.name)}" required maxlength="40"><label for="sp">WhatsApp number <small>with country code</small></label><input id="sp" inputmode="tel" value="${h(p.phone)}" required><label for="sr">Role</label><select id="sr"><option value="staff">Staff</option><option value="owner" ${p.role === 'owner' ? 'selected' : ''}>Owner</option></select><label for="so">Turn <small>1 gets orders first</small></label><input id="so" type="number" min="1" max="99" value="${p.position}" required><p class="row"><button class="go">Save person</button><button type="button" data-close>Cancel</button>${id ? `<button type="button" class="bad" data-delstaff="${id}">Remove</button>` : ''}</p></form>`;
  dlg.querySelector('form').onsubmit = guard(async e => { e.preventDefault(); await api('staff', { id, name: $('#sn').value, phone: $('#sp').value, role: $('#sr').value, position: $('#so').value }); dlg.close(); await load(); toast('Person saved'); });
  dlg.showModal();
}
document.addEventListener('click', guard(async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.tab) { tab = d.tab; await load(); }
  else if (d.act) { b.disabled = true; try { await api(`orders/${d.id}/${d.act}`, {}); } finally { dlg.close(); await load(); } }
  else if (d.open) openOrder(Number(d.open));
  else if ('close' in d) dlg.close();
  else if (d.item) editItem(Number(d.item));
  else if (d.staff) editStaff(Number(d.staff));
  else if ('addv' in d) $('#vs').insertAdjacentHTML('beforeend', vrow());
  else if ('rmv' in d) { if (dlg.querySelectorAll('.vr').length > 1) b.parentElement.remove(); else toast('Keep at least one price.'); }
  else if (d.delitem) { if (confirm('Delete this item?')) { await api('items/delete', { id: d.delitem }); dlg.close(); await load(); } }
  else if (d.delstaff) { if (confirm('Remove this person?')) { await api('staff/delete', { id: d.delstaff }); dlg.close(); await load(); } }
  else if ('openshop' in d) { await api('settings', { open: S.settings.open === '1' ? '0' : '1' }); await load(); }
  else if ('logout' in d) { await api('logout', {}); login(); }
  else if (d.tap) await sim(d.phone, d.title, d.tap);
  else if ('skip' in d) { const r = await api('sim/skip', {}); toast(r.moved ? 'Passed to the next person' : 'No order left to pass on'); await refreshChats(); }
}));
document.addEventListener('change', guard(async e => { if (e.target.dataset.avail) { await api('items/available', { id: e.target.dataset.avail, available: e.target.checked }); await load(); } }));
document.addEventListener('submit', guard(async e => {
  if (e.target.dataset.say) { e.preventDefault(); const i = e.target.querySelector('input'), t = i.value.trim(); if (t) { i.value = ''; await sim(e.target.dataset.say, t); } }
  if (e.target.id === 'set') {
    e.preventDefault(); const v = Object.fromEntries(new FormData(e.target));
    for (const k of ['delivery', 'pay_cash', 'pay_transfer', 'pay_link']) v[k] = v[k] ? '1' : '0';
    v.delivery_fee = Math.round(v.fee * 100); delete v.fee;
    await api('settings', v); await load(); toast('Settings saved');
  }
}));
setInterval(() => { if (S && !document.hidden) { load(true).catch(() => {}); refreshChats().catch(() => {}); } }, 5000);
guard(load)();
