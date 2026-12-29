// Gives Node's built-in SQLite the small part of the D1 interface this app uses.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
export function openDb(file = ':memory:') {
  const raw = new DatabaseSync(file);
  if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE name='orders'").get()) raw.exec(readFileSync(new URL('./migrations/0001_init.sql', import.meta.url), 'utf8'));
  return { prepare: sql => ({ bind: (...a) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...a).changes) } }),
    first: async () => raw.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...a) })
  }) }) };
}
export async function seed(db) {
  if (await db.prepare('SELECT 1 FROM items').bind().first()) return;
  for (const [k, v] of [['business', 'Demo Kitchen'], ['pay_transfer', '1'], ['transfer_details', 'Demo Bank (example only)']]) await db.prepare('INSERT INTO settings VALUES(?,?)').bind(k, v).run();
  const menu = {
    Grills: [['Chicken tikka plate', 'Six pieces, bread and salad', [['Regular', 2400], ['Family', 6500]]], ['Seekh kebab', 'Four skewers with mint sauce', [['', 2800]]]],
    Rice: [['Chicken biryani', 'Served with raita', [['Single', 1900], ['Double', 3400]]], ['Mutton pulao', '', [['', 3200]]]],
    Drinks: [['Karak tea', '', [['Small', 300], ['Large', 500]]], ['Mint lemonade', 'Fresh and cold', [['', 900]]]]
  };
  for (const [c, items] of Object.entries(menu)) {
    const { id } = await db.prepare('INSERT INTO categories(name) VALUES(?) RETURNING id').bind(c).first();
    for (const [n, d, vs] of items) {
      const i = await db.prepare('INSERT INTO items(category_id,name,description) VALUES(?,?,?) RETURNING id').bind(id, n, d).first();
      for (const [vn, p] of vs) await db.prepare('INSERT INTO variants(item_id,name,price) VALUES(?,?,?)').bind(i.id, vn, p).run();
    }
  }
  for (const [n, p, r, o] of [['Bilal', '966500000001', 'staff', 1], ['Sana', '966500000002', 'staff', 2], ['Owner', '966500000009', 'owner', 1]]) await db.prepare('INSERT INTO staff(name,phone,role,position) VALUES(?,?,?,?)').bind(n, p, r, o).run();
}
