export const DEFAULTS = {
  business: 'My Restaurant', currency: 'SAR', open: '1', escalate_minutes: '5',
  delivery: '1', delivery_fee: '1000',
  pay_cash: '1', pay_transfer: '0', transfer_details: '', pay_link: '0', link_template: ''
};
export async function getSettings(db) {
  const { results } = await db.prepare('SELECT key,value FROM settings').bind().all();
  return { ...DEFAULTS, ...Object.fromEntries(results.map(r => [r.key, r.value])) };
}
export const money = (n, s) => `${s.currency} ${(n / 100).toFixed(2)}`;
export const digits = p => String(p ?? '').replace(/\D/g, '');
export const validPhone = p => /^\d{8,15}$/.test(p);
export const cut = (t, n) => { const c = [...String(t)]; return c.length > n ? c.slice(0, n - 1).join('') + '…' : c.join(''); };
export const orderCode = id => `T${1000 + id}`;
export const PAY = { cash: 'Cash', transfer: 'Bank transfer', link: 'Payment link' };

const enc = new TextEncoder();
export async function hmac(text, secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
export function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
