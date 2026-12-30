// Gives Node's built-in SQLite the small part of the D1 interface this app uses.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
export function openDb(file = ':memory:') {
  const raw = new DatabaseSync(file);
  if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE name='orders'").get()) raw.exec(readFileSync(new URL('./migrations/0001_init.sql', import.meta.url), 'utf8'));
  if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE name='jobs'").get()) raw.exec(readFileSync(new URL('./migrations/0002_reliability.sql', import.meta.url), 'utf8'));
  return { prepare: sql => ({ bind: (...a) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...a).changes) } }),
    first: async () => raw.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...a) })
  }) }) };
}
export async function seed(db) {
  if (await db.prepare('SELECT 1 FROM tenants').bind().first()) return;
  const at = new Date().toISOString();
  const add = async (sql, ...v) => (await db.prepare(sql + ' RETURNING id').bind(...v).first()).id;
  async function shop(name, settings, menu, staff, zones) {
    const t = await add('INSERT INTO tenants(name,created_at) VALUES(?,?)', name, at);
    for (const [k, v] of Object.entries({ business: name, ...settings })) await db.prepare('INSERT INTO settings VALUES(?,?,?)').bind(t, k, v).run();
    for (const [c, items] of Object.entries(menu)) {
      const cid = await add('INSERT INTO categories(tenant_id,name) VALUES(?,?)', t, c);
      for (const [n, d, vs, extras = []] of items) {
        const i = await add('INSERT INTO items(tenant_id,category_id,name,description) VALUES(?,?,?,?)', t, cid, n, d);
        for (const [vn, p] of vs) await add('INSERT INTO variants(item_id,name,price) VALUES(?,?,?)', i, vn, p);
        for (const [an, p] of extras) await add('INSERT INTO addons(item_id,name,price) VALUES(?,?,?)', i, an, p);
      }
    }
    for (const [n, p, r, o, l] of staff) await add('INSERT INTO staff(tenant_id,name,phone,role,position,lang) VALUES(?,?,?,?,?,?)', t, n, p, r, o, l);
    for (const [n, f, m] of zones) await add('INSERT INTO zones(tenant_id,name,fee,min_order) VALUES(?,?,?,?)', t, n, f, m);
  }
  await shop('Demo Kitchen', { pay_transfer: '1', transfer_details: 'Demo Bank (example only)', pay_link: '1', link_template: 'https://example.com/pay?amount={amount}&order={order}', vat_number: '300000000000003', address: 'Example Street, Riyadh' }, {
    Grills: [['Chicken tikka plate', 'Six pieces, bread and salad', [['Regular', 2400], ['Family', 6500]]], ['Seekh kebab', 'Four skewers with mint sauce', [['', 2800]], [['Extra bread', 200], ['Extra sauce', 100]]]],
    Rice: [['Chicken biryani', 'Served with raita', [['Single', 1900], ['Double', 3400]], [['Extra raita', 300], ['Boiled egg', 200]]], ['Mutton pulao', '', [['', 3200]]]],
    Drinks: [['Karak tea', '', [['Small', 300], ['Large', 500]]], ['Mint lemonade', 'Fresh and cold', [['', 900]]]]
  }, [['Bilal', '966500000001', 'staff', 1, 'en'], ['Sana', '966500000002', 'staff', 2, 'ur'], ['Owner', '966500000009', 'owner', 1, 'en'], ['Kamran', '966500000005', 'rider', 1, 'ur']], [['Olaya', 1000, 2000], ['Malaz', 1500, 4000]]);
  await shop('Demo Burgers', { delivery: '0' }, { Burgers: [['Classic burger', '', [['', 2200]], [['Extra cheese', 300]]]] }, [['Noor', '966500000021', 'staff', 1, 'ar']], []);
}
