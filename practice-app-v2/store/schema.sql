-- PostgreSQL tables for Practice-App-v2. PostgresStore runs this file at every start, so every statement must be
-- safe to repeat (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password      TEXT NOT NULL,            -- plain text: fake demo users only
  role          TEXT NOT NULL CHECK (role IN ('trader', 'approver')),
  display_name  TEXT NOT NULL
);

-- The tradable symbols, each with its fixed, fake quote.
CREATE TABLE IF NOT EXISTS symbols (
  symbol  TEXT PRIMARY KEY,
  last    NUMERIC(12, 4),
  bid     NUMERIC(12, 4),
  ask     NUMERIC(12, 4)
);

CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,     -- 'ORD-1026'
  order_number      INTEGER NOT NULL UNIQUE,
  client_order_id   TEXT,
  symbol            TEXT NOT NULL REFERENCES symbols (symbol),
  side              TEXT NOT NULL CHECK (side IN ('Buy', 'Sell')),
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  limit_price       NUMERIC NOT NULL CHECK (limit_price > 0),  -- no precision: the API sets no maximum price
  status            TEXT NOT NULL CHECK (status IN ('Pending Approval', 'Approved', 'Rejected')),
  created_by        TEXT NOT NULL REFERENCES users (username),
  created_at        TIMESTAMPTZ NOT NULL,
  decided_by        TEXT REFERENCES users (username),
  decided_at        TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ,
  execution_status  TEXT CHECK (execution_status IN ('Working', 'Partially Filled', 'Filled')),
  filled_at         TIMESTAMPTZ,
  rejection_reason  TEXT,
  time_in_force     TEXT NOT NULL DEFAULT 'Day' CHECK (time_in_force IN ('Day', 'GTC', 'GTD')),
  good_till_date    DATE,
  urgent            BOOLEAN NOT NULL DEFAULT FALSE,
  notes             TEXT
);

-- No two orders share a client_order_id. NULL and '' both mean "none", so they may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS orders_client_order_id_unique
  ON orders (client_order_id) WHERE client_order_id <> '';

-- One row per symbol on a user's watchlist; position keeps the user's order (1, 2, 3, ...).
CREATE TABLE IF NOT EXISTS watchlist_items (
  username  TEXT NOT NULL REFERENCES users (username),
  symbol    TEXT NOT NULL REFERENCES symbols (symbol),
  position  INTEGER NOT NULL,
  PRIMARY KEY (username, symbol)
);

-- 'next_order_number': the number the next new order gets.
CREATE TABLE IF NOT EXISTS counters (
  name   TEXT PRIMARY KEY,
  value  INTEGER NOT NULL
);
