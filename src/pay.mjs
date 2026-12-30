// Moyasar hosted invoices: https://docs.moyasar.com/api/invoices/01-create-invoice
import { code, unseal } from './util.mjs';
import { callService } from './service.mjs';
const API = 'https://api.moyasar.com/v1/invoices';
const auth = async t => ({ Authorization: 'Basic ' + btoa(await unseal(t.env, t.tenant.pay_key) + ':'), 'Content-Type': 'application/json' });

export async function createInvoice(t, o) {
  const base = t.env.PUBLIC_URL?.replace(/\/$/, '');
  const res = await callService(t.env, 'Moyasar', API, { method: 'POST', headers: await auth(t), body: JSON.stringify({
    amount: o.total, currency: t.s.currency, description: `${t.s.business} order ${code(o)}`,
    expired_at: new Date(Date.now() + 2 * 3600e3).toISOString(),
    ...(base ? { callback_url: `${base}/pay/moyasar/${o.id}` } : {})
  }) });
  if (!res.ok) throw new Error(`Moyasar HTTP ${res.status}`);
  const inv = await res.json();
  if (!inv.id || !/^https:\/\//.test(inv.url || '')) throw new Error('Moyasar returned no payment page');
  await t.db.prepare('UPDATE orders SET pay_ref=? WHERE id=?').bind(inv.id, o.id).run();
  return inv.url;
}
// Never trusts a callback: asks Moyasar directly and checks amount and currency.
export async function isPaid(t, o) {
  const res = await callService(t.env, 'Moyasar', `${API}/${encodeURIComponent(o.pay_ref)}`, { headers: await auth(t) });
  if (!res.ok) return false;
  const inv = await res.json();
  return inv.id === o.pay_ref && inv.status === 'paid' && inv.amount === o.total && inv.currency === t.s.currency;
}
