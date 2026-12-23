// The same checks for both stores, through the API, so they can't drift apart.
// PostgreSQL is opt-in, because every test resets the database it is given:
//   TEST_DATABASE_URL=postgres://tradedesk:tradedesk@localhost:5432/<a spare database> npm test
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createStore } from '../store/index.js';
import seed from '../data/seed.json' with { type: 'json' };
import { startApp } from './helpers.js';

const FILL_DELAY_MS = 400;
const TICKET = { symbol: 'ACME', side: 'Buy', quantity: 10, limitPrice: 42.5 };

test('createApp() stays in memory even when DATABASE_URL is set', async () => {
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://nobody:nothing@localhost:1/none';
  const app = await startApp();
  try {
    assert.equal((await app.request('/api/health')).body.storage, 'memory');
  } finally {
    await app.close();
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
});

const stores = [
  { kind: 'memory', databaseUrl: undefined, skip: false },
  { kind: 'postgres', databaseUrl: process.env.TEST_DATABASE_URL, skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' },
];

for (const { kind, databaseUrl, skip } of stores) {
  describe(`${kind} store`, { skip }, () => {
    let store;
    let app;
    let trader;
    let approver;

    before(async () => {
      store = createStore({ seed, databaseUrl });
      await store.init();
      app = await startApp({ store, config: { fillDelayMs: FILL_DELAY_MS } });
      [trader, approver] = await Promise.all([app.login('trader1'), app.login('approver1')]);
    });
    after(async () => {
      await app.close();
      await store.close();
    });
    beforeEach(() => app.request('/api/test/reset', { method: 'POST' }));

    const create = body => app.request('/api/orders', { method: 'POST', token: trader, body: { ...TICKET, ...body } });
    const decide = (id, action, body) => app.request(`/api/orders/${id}/${action}`, { method: 'POST', token: approver, body });
    const getOrder = async id => (await app.request(`/api/orders/${id}`, { token: trader })).body;

    test('health names the store', async () => {
      const { status, body } = await app.request('/api/health');
      assert.equal(status, 200);
      assert.deepEqual(body, { ok: true, app: 'practice-app-v2', storage: kind, ...(kind === 'postgres' ? { db: 'ok' } : {}) });
    });

    test('an order comes back exactly as it was created: numbers, dates and timestamps', async () => {
      const ticket = { limitPrice: 100_000_000.25, timeInForce: 'GTD', goodTillDate: '2099-12-31', urgent: true, notes: "O'Neil, 5%" };
      const { status, body } = await create(ticket);
      assert.equal(status, 201);
      assert.equal(body.id, 'ORD-1026');
      for (const [field, value] of Object.entries(ticket)) assert.strictEqual(body[field], value, field);
      assert.match(body.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.deepEqual(await getOrder('ORD-1026'), body);
    });

    test('orders created at the same time get different ids', async () => {
      const created = await Promise.all(Array.from({ length: 20 }, () => create()));
      const numbers = created.map(({ body }) => Number(body.id.slice(4))).sort((a, b) => a - b);
      assert.deepEqual(numbers, Array.from({ length: 20 }, (_, i) => 1026 + i));
    });

    test('the same clientOrderId sent at the same time is accepted once', async () => {
      const answers = await Promise.all(Array.from({ length: 5 }, () => create({ clientOrderId: 'RACE-1' })));
      assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 409, 409, 409, 409]);
      assert.equal(answers.find(({ status }) => status === 409).body.error, 'clientOrderId RACE-1 already exists.');
    });

    test('an empty clientOrderId may repeat', async () => {
      assert.equal((await create({ clientOrderId: '' })).status, 201);
      assert.equal((await create({ clientOrderId: '' })).status, 201);
    });

    test('approve and reject at the same time: only one wins', async () => {
      const answers = await Promise.all([decide('ORD-1003', 'approve'), decide('ORD-1003', 'reject')]);
      assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
      const winner = answers.find(({ status }) => status === 200).body;
      assert.equal((await getOrder('ORD-1003')).status, winner.status);
    });

    test('an approved order fills on its own', async () => {
      assert.equal((await decide('ORD-1003', 'approve')).body.executionStatus, 'Working');
      await sleep(FILL_DELAY_MS + 100);
      const order = await getOrder('ORD-1003');
      assert.equal(order.executionStatus, 'Filled');
      assert.ok(order.filledAt > order.decidedAt);
    });

    test('a timer from before a reset leaves the same order alone when it is approved again', async () => {
      await decide('ORD-1003', 'approve');
      await sleep(FILL_DELAY_MS * 0.4);
      await app.request('/api/test/reset', { method: 'POST' });
      await decide('ORD-1003', 'approve');
      await sleep(FILL_DELAY_MS * 0.3); // the old timer's half-way step is due by now, the new one's is not
      assert.equal((await getOrder('ORD-1003')).executionStatus, 'Working');
    });

    test('reset restores orders, ids and watchlists, and keeps the session', async () => {
      const seeded = (await app.request('/api/orders', { token: trader })).body;
      await create();
      await decide('ORD-1003', 'reject', { reason: 'Too big' });
      await app.request('/api/watchlist', { method: 'PUT', token: trader, body: { symbols: ['ECHO', 'ACME'] } });
      assert.deepEqual((await app.request('/api/watchlist', { token: trader })).body, { symbols: ['ECHO', 'ACME'] });

      assert.deepEqual((await app.request('/api/test/reset', { method: 'POST' })).body, { ok: true, orders: 25 });
      assert.equal((await app.request('/api/me', { token: trader })).status, 200);
      assert.deepEqual((await app.request('/api/orders', { token: trader })).body, seeded);
      assert.deepEqual((await app.request('/api/watchlist', { token: trader })).body, { symbols: [] });
      assert.equal((await create()).body.id, 'ORD-1026');
    });
  });
}
