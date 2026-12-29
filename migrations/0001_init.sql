CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  demo INTEGER NOT NULL DEFAULT 0,    -- practice restaurant: never sends to WhatsApp
  wa_phone_id TEXT UNIQUE,
  wa_token TEXT NOT NULL DEFAULT '',  -- encrypted
  pay_key TEXT NOT NULL DEFAULT '',   -- encrypted
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (tenant_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(tenant_id, key));
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id INTEGER NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  available INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_tenant ON items(tenant_id);
-- Prices are whole numbers in the smallest unit (halalas, paisa, pence).
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  name TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK(price >= 0),
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_variants_item ON variants(item_id);
CREATE TABLE IF NOT EXISTS addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK(price >= 0),
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_addons_item ON addons(item_id);
CREATE TABLE IF NOT EXISTS zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  fee INTEGER NOT NULL,
  min_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('staff','owner','rider')),
  position INTEGER NOT NULL DEFAULT 1,
  lang TEXT NOT NULL DEFAULT 'en',
  reply_to TEXT NOT NULL DEFAULT '',
  last_in_at TEXT,
  UNIQUE(tenant_id, phone)
);
CREATE TABLE IF NOT EXISTS sessions (
  tenant_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  cart TEXT NOT NULL DEFAULT '[]',
  draft TEXT NOT NULL DEFAULT '{}',
  human INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  last_in_at TEXT,
  PRIMARY KEY(tenant_id, phone)
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  no INTEGER NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  items TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  fulfilment TEXT NOT NULL CHECK(fulfilment IN ('pickup','delivery')),
  zone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  pay_method TEXT NOT NULL,
  pay_ref TEXT NOT NULL DEFAULT '',
  paid INTEGER NOT NULL DEFAULT 0 CHECK(paid IN (0,1,2)),  -- 2 = refunded
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','accepted','ready','out','done','rejected','cancelled')),
  subtotal INTEGER NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  vat INTEGER NOT NULL DEFAULT 0,
  staff_id INTEGER,
  rider_id INTEGER,
  handled_by TEXT NOT NULL DEFAULT '',
  escalate_at TEXT,
  history TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  accepted_at TEXT,
  UNIQUE(tenant_id, no)
);
CREATE INDEX IF NOT EXISTS idx_orders_live ON orders(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_wait ON orders(status, escalate_at);
CREATE INDEX IF NOT EXISTS idx_orders_time ON orders(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(tenant_id, phone);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  dir TEXT NOT NULL CHECK(dir IN ('in','out')),
  payload TEXT NOT NULL,
  wamid TEXT,
  order_id INTEGER,
  error TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_phone ON messages(tenant_id, phone, id);
CREATE INDEX IF NOT EXISTS idx_messages_wamid ON messages(wamid);
CREATE TABLE IF NOT EXISTS webhook_events (event_id TEXT PRIMARY KEY, at TEXT NOT NULL);
