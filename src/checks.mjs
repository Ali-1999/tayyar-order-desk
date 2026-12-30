// Read-only health checks for the platform admin. Never returns a secret, only whether it works.
import { now, unseal } from './util.mjs';

export const mark = (db, key, value = now()) => db.prepare('INSERT INTO settings(tenant_id,key,value) VALUES(0,?,?) ON CONFLICT(tenant_id,key) DO UPDATE SET value=excluded.value').bind(key, value).run();
const get = async (url, headers) => {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) }), b = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, b };
  } catch { return { ok: false, status: 0, b: {} }; }
};

export async function runChecks(env) {
  const db = env.DB, out = [], add = (group, name, state, text) => out.push({ group, name, state, text });
  const seen = Object.fromEntries((await db.prepare('SELECT key,value FROM settings WHERE tenant_id=0').bind().all()).results.map(r => [r.key, r.value]));
  const fresh = (at, mins) => at && Date.now() - Date.parse(at) < mins * 60000;

  add('System', 'Database', 'ok', 'Working.');
  add('System', 'Sign-in security', env.ADMIN_PASSWORD && (env.MASTER_KEY || '').length >= 32 ? 'ok' : 'bad', env.ADMIN_PASSWORD && (env.MASTER_KEY || '').length >= 32 ? 'ADMIN_PASSWORD and MASTER_KEY are set.' : 'Set ADMIN_PASSWORD and MASTER_KEY (32 or more characters) in Cloudflare.');
  add('System', 'Timer for unanswered orders', fresh(seen.cron_at, 5) ? 'ok' : 'bad', fresh(seen.cron_at, 5) ? 'Running every minute.' : 'Has not run in the last 5 minutes. After a new deploy, wait a few minutes and check again.');

  const dead = (await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='dead'").bind().first()).n, waiting = (await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='wait'").bind().first()).n;
  add('System', 'Background queue', dead ? 'bad' : 'ok', dead ? `${dead} task(s) failed five times in the last 7 days. Look for red warnings in that restaurant.` : waiting ? `${waiting} waiting for another try.` : 'Nothing stuck.');
  const paused = (await db.prepare('SELECT name FROM circuits WHERE open_until>?').bind(now()).all()).results.map(r => r.name);
  add('System', 'Outside services', paused.length ? 'bad' : 'ok', paused.length ? `${paused.join(' and ')} not answering. Messages wait and are sent when it is back.` : 'No outage noticed.');
  add('System', 'Backups', 'ok', 'Cloudflare keeps a history of the database by itself: 7 days on the free plan, 30 on the paid plan.');

  const missing = ['WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'].filter(k => !env[k]);
  add('WhatsApp', 'Secrets', missing.length ? 'bad' : 'ok', missing.length ? `Add in Cloudflare: ${missing.join(' and ')}.` : 'App secret and verify token are set.');
  add('WhatsApp', 'Webhook address', seen.hook_verified_at ? 'ok' : 'bad', seen.hook_verified_at ? 'Meta has confirmed the address.' : 'Meta has not confirmed it yet. Enter the webhook address and verify token in your Meta app.');
  if (seen.hook_refused_at && (!seen.hook_at || seen.hook_refused_at > seen.hook_at)) add('WhatsApp', 'Incoming messages', 'bad', 'Meta is sending messages, but the signature does not match. Check that WHATSAPP_APP_SECRET is the secret of the same Meta app.');
  else add('WhatsApp', 'Incoming messages', seen.hook_at ? 'ok' : 'bad', seen.hook_at ? `Last one arrived ${seen.hook_at.slice(0, 16).replace('T', ' ')} UTC.` : 'None yet. Subscribe to "messages" in Meta, then send "hi" to the number.');
  if (seen.unknown_id && !await db.prepare('SELECT 1 FROM tenants WHERE wa_phone_id=? AND active=1').bind(seen.unknown_id).first()) add('WhatsApp', 'Number without a restaurant', 'bad', `A message arrived for Phone number ID ${seen.unknown_id}. Enter that ID under the right restaurant.`);

  const { results } = await db.prepare('SELECT * FROM tenants WHERE demo=0 AND active=1 ORDER BY id LIMIT 8').bind().all();
  if (!results.length) add('Restaurants', 'Real restaurant', 'bad', 'Add one. The demo restaurant never uses WhatsApp.');
  for (const t of results) {
    const n = await db.prepare("SELECT (SELECT COUNT(*) FROM items WHERE tenant_id=?1 AND deleted=0 AND available=1) AS items,(SELECT COUNT(*) FROM staff WHERE tenant_id=?1 AND role<>'rider') AS staff").bind(t.id).first();
    add(t.name, 'Menu and team', n.items && n.staff ? 'ok' : 'bad', n.items && n.staff ? `${n.items} items in stock, ${n.staff} people receive orders.` : [!n.items && 'Add at least one item in stock.', !n.staff && 'Add at least one staff member or owner.'].filter(Boolean).join(' '));
    let token = '', key = '', sealed = true;
    try { token = await unseal(env, t.wa_token) || env.WHATSAPP_TOKEN || ''; key = await unseal(env, t.pay_key); } catch { sealed = false; }
    if (!sealed) { add(t.name, 'Saved keys', 'bad', 'They cannot be opened, because MASTER_KEY changed. Enter the WhatsApp token and Moyasar key again.'); continue; }
    if (!t.wa_phone_id || !token) add(t.name, 'WhatsApp number', 'bad', !t.wa_phone_id ? 'Enter the Phone number ID.' : 'Enter the WhatsApp token.');
    else {
      const r = await get(`https://graph.facebook.com/${env.GRAPH_API_VERSION || 'v23.0'}/${t.wa_phone_id}?fields=display_phone_number,verified_name`, { Authorization: `Bearer ${token}` });
      add(t.name, 'WhatsApp number', r.ok ? 'ok' : 'bad', r.ok ? `Connected: ${r.b.display_phone_number || t.wa_phone_id}${r.b.verified_name ? `, ${r.b.verified_name}` : ''}.` : r.status === 0 ? 'Meta did not answer. Try again in a minute.' : r.status === 401 || r.b.error?.code === 190 ? 'The token has expired or is wrong. Create a new one in Meta.' : `Meta refused: ${String(r.b.error?.message || r.status).slice(0, 200)}`);
    }
    if (!key) add(t.name, 'Online payment', 'skip', 'No Moyasar key. Optional: cash and bank transfer work without it.');
    else {
      const r = await get('https://api.moyasar.com/v1/invoices?page=1', { Authorization: 'Basic ' + btoa(key + ':') });
      add(t.name, 'Online payment', r.ok ? 'ok' : 'bad', r.ok ? `Moyasar key works${key.startsWith('sk_test_') ? ' (test mode, no real money)' : ''}.` : r.status === 401 ? 'Moyasar does not accept this key.' : 'Moyasar did not answer. Try again in a minute.');
    }
  }
  return out;
}
