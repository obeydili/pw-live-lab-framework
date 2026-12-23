// The PostgreSQL store, used when DATABASE_URL is set. The tables are in schema.sql.
import fs from 'fs';
import pg from 'pg';
import { DuplicateClientOrderIdError } from './errors.js';
import { seedOrders } from './seedOrders.js';

const schemaSql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const UNIQUE_VIOLATION = '23505';
const INIT_LOCK = 3300; // any fixed number: apps that start at the same time wait for each other

// pg returns NUMERIC as a string and DATE as a local-time Date. The API needs a number and 'YYYY-MM-DD'.
const { NUMERIC, DATE } = pg.types.builtins;
const parsers = { [NUMERIC]: Number, [DATE]: String };
const types = { getTypeParser: (oid, format) => parsers[oid] ?? pg.types.getTypeParser(oid, format) };

/** API field -> column. Only these columns are ever written, so no request text becomes part of the SQL. */
const ORDER_COLUMNS = {
  id: 'id',
  clientOrderId: 'client_order_id',
  symbol: 'symbol',
  side: 'side',
  quantity: 'quantity',
  limitPrice: 'limit_price',
  status: 'status',
  createdBy: 'created_by',
  createdAt: 'created_at',
  decidedBy: 'decided_by',
  decidedAt: 'decided_at',
  updatedAt: 'updated_at',
  executionStatus: 'execution_status',
  filledAt: 'filled_at',
  rejectionReason: 'rejection_reason',
  timeInForce: 'time_in_force',
  goodTillDate: 'good_till_date',
  urgent: 'urgent',
  notes: 'notes',
};
const ORDER_FIELDS = Object.keys(ORDER_COLUMNS);

/** A row of "orders" as the API's order: camelCase names, timestamps as ISO strings. */
const toOrder = row =>
  Object.fromEntries(
    ORDER_FIELDS.map(field => {
      const value = row[ORDER_COLUMNS[field]];
      return [field, value instanceof Date ? value.toISOString() : value];
    }),
  );

const INSERT_ORDER = `
  INSERT INTO orders (order_number, ${Object.values(ORDER_COLUMNS).join(', ')})
  VALUES ($1, ${ORDER_FIELDS.map((_field, i) => `$${i + 2}`).join(', ')})
  RETURNING *`;

const insertOrderRow = async (client, order) => {
  const orderNumber = Number(order.id.replace('ORD-', ''));
  const { rows } = await client.query(INSERT_ORDER, [orderNumber, ...ORDER_FIELDS.map(field => order[field])]);
  return toOrder(rows[0]);
};

/** setClause({ side: 'Buy', limitPrice: 5 }, 3) -> 'side = $3, limit_price = $4' */
const setClause = (changes, firstParam) =>
  Object.keys(changes)
    .map((field, i) => `${ORDER_COLUMNS[field]} = $${firstParam + i}`)
    .join(', ');

export const createPostgresStore = ({ seed, databaseUrl }) => {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000, types });
  // An idle connection can drop (the database restarts). Without a listener, that error would stop the app.
  pool.on('error', error => console.error(`PostgreSQL connection lost: ${error.message}`));

  /** Runs work(client) in one transaction: everything is saved, or nothing is. */
  const transaction = async work => {
    const client = await pool.connect();
    let broken;
    // The connection can also drop between two queries. Without a listener, that error would stop the app.
    const onError = error => {
      broken = error;
    };
    client.on('error', onError);
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(rollbackError => {
        broken = rollbackError;
      });
      throw error;
    } finally {
      client.off('error', onError);
      client.release(broken); // a broken connection is thrown away, not reused
    }
  };

  /** The unique index decides who was first, even when two requests arrive together. */
  const rejectDuplicate = clientOrderId => error => {
    if (error.code === UNIQUE_VIOLATION && error.constraint === 'orders_client_order_id_unique') {
      throw new DuplicateClientOrderIdError(clientOrderId);
    }
    throw error;
  };

  /** Fills the empty tables from the seed. */
  const insertSeed = async client => {
    for (const { username, password, role, displayName } of seed.users) {
      await client.query('INSERT INTO users (username, password, role, display_name) VALUES ($1, $2, $3, $4)', [
        username,
        password,
        role,
        displayName,
      ]);
    }
    for (const symbol of seed.symbols) {
      const { last, bid, ask } = seed.quotes?.[symbol] ?? {};
      await client.query('INSERT INTO symbols (symbol, last, bid, ask) VALUES ($1, $2, $3, $4)', [symbol, last, bid, ask]);
    }
    for (const order of seedOrders(seed)) await insertOrderRow(client, order);
    await client.query(`INSERT INTO counters (name, value) VALUES ('next_order_number', $1)`, [seed.nextOrderNumber]);
  };

  return {
    kind: 'postgres',

    async init() {
      await transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [INIT_LOCK]);
        await client.query(schemaSql);
        const { rowCount } = await client.query('SELECT 1 FROM users LIMIT 1');
        if (rowCount === 0) await insertSeed(client);
        // Fill timers end with the process, so finish the orders that a restart left half way.
        await client.query(`
          UPDATE orders SET execution_status = 'Filled', filled_at = now()
          WHERE execution_status IN ('Working', 'Partially Filled')`);
      });
    },

    async reset() {
      return transaction(async client => {
        // Counters before orders, the same order as insertOrder, so the two can't deadlock.
        await client.query('TRUNCATE counters, orders, watchlist_items, symbols, users');
        await insertSeed(client);
        return { orders: seed.orders.length };
      });
    },

    async health() {
      await pool.query('SELECT 1');
    },

    async close() {
      await pool.end();
    },

    async getUser(username) {
      const { rows } = await pool.query(
        'SELECT username, password, role, display_name AS "displayName" FROM users WHERE username = $1',
        [username],
      );
      return rows[0] ?? null;
    },

    async listSymbols() {
      const { rows } = await pool.query('SELECT symbol FROM symbols ORDER BY symbol');
      return rows.map(row => row.symbol);
    },

    async getQuote(symbol) {
      const { rows } = await pool.query('SELECT last, bid, ask FROM symbols WHERE symbol = $1 AND last IS NOT NULL', [symbol]);
      return rows[0] ?? null;
    },

    async getWatchlist(username) {
      const { rows } = await pool.query('SELECT symbol FROM watchlist_items WHERE username = $1 ORDER BY position', [username]);
      return rows.map(row => row.symbol);
    },

    async setWatchlist(username, symbols) {
      await transaction(async client => {
        // One save at a time per user: two quick drags must not mix their lists.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`watchlist:${username}`]);
        await client.query('DELETE FROM watchlist_items WHERE username = $1', [username]);
        await client.query(
          `INSERT INTO watchlist_items (username, symbol, position)
           SELECT $1, symbol, position FROM unnest($2::text[]) WITH ORDINALITY AS list (symbol, position)`,
          [username, symbols],
        );
      });
    },

    async listOrders() {
      const { rows } = await pool.query('SELECT * FROM orders ORDER BY order_number');
      return rows.map(toOrder);
    },

    async getOrder(id) {
      const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
      return rows[0] ? toOrder(rows[0]) : null;
    },

    async hasClientOrderId(clientOrderId) {
      const { rowCount } = await pool.query(`SELECT 1 FROM orders WHERE client_order_id = $1 AND client_order_id <> ''`, [clientOrderId]);
      return rowCount > 0;
    },

    async insertOrder(order) {
      return transaction(async client => {
        // The UPDATE locks the counter row until COMMIT, so two new orders can't get the same number.
        const { rows } = await client.query(
          `UPDATE counters SET value = value + 1 WHERE name = 'next_order_number' RETURNING value - 1 AS number`,
        );
        return insertOrderRow(client, { id: `ORD-${rows[0].number}`, ...order });
      }).catch(rejectDuplicate(order.clientOrderId));
    },

    async updatePendingOrder(id, changes) {
      const { rows } = await pool
        .query(`UPDATE orders SET ${setClause(changes, 2)} WHERE id = $1 AND status = 'Pending Approval' RETURNING *`, [
          id,
          ...Object.values(changes),
        ])
        .catch(rejectDuplicate(changes.clientOrderId));
      return rows[0] ? toOrder(rows[0]) : null;
    },

    async deletePendingOrder(id) {
      const { rowCount } = await pool.query(`DELETE FROM orders WHERE id = $1 AND status = 'Pending Approval'`, [id]);
      return rowCount === 1;
    },

    async updateExecution(id, from, changes) {
      await pool.query(
        `UPDATE orders SET ${setClause(changes, 3)} WHERE id = $1 AND status = 'Approved' AND execution_status = ANY($2)`,
        [id, from, ...Object.values(changes)],
      );
    },
  };
};
