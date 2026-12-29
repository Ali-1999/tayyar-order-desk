CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  available INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0
);
-- Prices are whole numbers in the smallest unit (halalas, paisa, pence).
CREATE TABLE variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  name TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK(price >= 0),
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('staff','owner')),
  position INTEGER NOT NULL DEFAULT 1,
  last_in_at TEXT
);
CREATE TABLE sessions (
  phone TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  cart TEXT NOT NULL DEFAULT '[]',
  draft TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  items TEXT NOT NULL,
  fulfilment TEXT NOT NULL CHECK(fulfilment IN ('pickup','delivery')),
  address TEXT NOT NULL DEFAULT '',
  pay_method TEXT NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','accepted','ready','done','rejected','cancelled')),
  subtotal INTEGER NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  staff_id INTEGER,
  handled_by TEXT NOT NULL DEFAULT '',
  escalate_at TEXT,
  history TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_orders_status ON orders(status, escalate_at);
CREATE INDEX idx_orders_phone ON orders(phone);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  dir TEXT NOT NULL CHECK(dir IN ('in','out')),
  payload TEXT NOT NULL,
  error TEXT,
  at TEXT NOT NULL
);
CREATE INDEX idx_messages_phone ON messages(phone, id);
CREATE TABLE webhook_events (event_id TEXT PRIMARY KEY, at TEXT NOT NULL);
