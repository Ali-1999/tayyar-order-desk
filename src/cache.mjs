// Short-lived memory cache inside each running copy of the app. It only serves menu browsing:
// prices, stock and opening status are always read fresh when an order is placed.
const stores = new WeakMap();
const storeOf = db => { if (!stores.has(db)) stores.set(db, new Map()); return stores.get(db); };
export async function cached(db, tid, key, ms, load) {
  const m = storeOf(db), k = `${tid}|${key}`, hit = m.get(k);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await load();
  if (m.size > 500) m.clear();
  m.set(k, { value, until: Date.now() + ms });
  return value;
}
export function forget(db, tid) { const m = storeOf(db); for (const k of m.keys()) if (k.startsWith(`${tid}|`)) m.delete(k); }
