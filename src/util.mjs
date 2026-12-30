import { cached } from './cache.mjs';
export const DEFAULTS = {
  business: 'My Restaurant', currency: 'SAR', open: '1', escalate_minutes: '5', tz: 'Asia/Riyadh',
  hours_on: '0', hours: JSON.stringify(Array(7).fill({ on: 1, from: '10:00', to: '23:00' })), // index 0 = Sunday
  delivery: '1', delivery_fee: '1000', min_order: '0',
  pay_cash: '1', pay_transfer: '0', transfer_details: '', pay_link: '0', link_template: '',
  vat_number: '', vat_rate: '15', address: '', staff_template: ''
};
// Everything below works on a "context": one restaurant, its settings and the database.
// For browsing only: up to 15 seconds old. Anything that takes an order or money uses context().
export const quickContext = (env, tid) => cached(env.DB, tid, 'context', 15000, () => context(env, tid));
export async function context(env, tid) {
  const tenant = await env.DB.prepare('SELECT * FROM tenants WHERE id=?').bind(tid).first();
  if (!tenant) return null;
  const { results } = await env.DB.prepare('SELECT key,value FROM settings WHERE tenant_id=?').bind(tid).all();
  return { env, db: env.DB, tid, tenant, s: { ...DEFAULTS, business: tenant.name, ...Object.fromEntries(results.map(r => [r.key, r.value])) } };
}
export const isDemo = t => t.env.DEMO_MODE === 'true' || t.tenant.demo === 1;
export const money = (n, s) => `${s.currency} ${(n / 100).toFixed(2)}`;
export const digits = p => String(p ?? '').replace(/\D/g, '');
export const validPhone = p => /^\d{8,15}$/.test(p);
export const cut = (t, n) => { const c = [...String(t)]; return c.length > n ? c.slice(0, n - 1).join('') + '…' : c.join(''); };
export const code = o => `T${o.no}`;
export const now = () => new Date().toISOString();
export const vatOf = (total, s) => s.vat_number ? Math.round(total * Number(s.vat_rate) / (100 + Number(s.vat_rate))) : 0; // prices include VAT

export function isOpen(s, at = new Date()) {
  if (s.open !== '1') return false;
  if (s.hours_on !== '1') return true;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: s.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map(x => [x.type, x.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), t = `${p.hour}:${p.minute}`, h = JSON.parse(s.hours);
  const today = h[day], before = h[(day + 6) % 7];
  if (today.on && (today.from < today.to ? t >= today.from && t < today.to : t >= today.from)) return true;
  return !!before.on && before.from >= before.to && t < before.to; // still open from last night
}
export const localDay = (iso, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
export function dayStart(day, tz) { // midnight of a local date, as a UTC time
  const utc = Date.parse(`${day}T00:00:00Z`);
  const off = at => Date.parse(new Date(at).toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T') + 'Z') - at;
  return new Date(utc - off(utc - off(utc))).toISOString();
}

const enc = new TextEncoder(), hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = s => new Uint8Array(s.match(/../g).map(x => parseInt(x, 16)));
export async function hmac(text, secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
export function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// The method used before Argon2id. Kept only to recognise older logins.
export async function oldHash(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(salt), iterations: 100000 }, key, 256));
}
const boxKey = async env => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('box:' + env.MASTER_KEY)), 'AES-GCM', false, ['encrypt', 'decrypt']);
export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return hex(iv) + '.' + hex(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(env), enc.encode(text)));
}
export async function unseal(env, box) {
  if (!box) return '';
  const [iv, data] = box.split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(iv) }, await boxKey(env), unhex(data)));
}
