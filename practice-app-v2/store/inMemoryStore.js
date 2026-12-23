// The default store: plain objects, gone when the server stops. Methods are async only to match PostgresStore.
import { DuplicateClientOrderIdError } from './errors.js';
import { seedOrders } from './seedOrders.js';

export const createInMemoryStore = ({ seed }) => {
  let orders;
  let nextOrderNumber;
  let watchlists; // username -> symbols

  const load = () => {
    orders = seedOrders(seed);
    nextOrderNumber = seed.nextOrderNumber;
    watchlists = new Map();
  };
  load();

  const findPending = id => orders.find(order => order.id === id && order.status === 'Pending Approval');

  // An empty clientOrderId counts as "none", so it is never a duplicate.
  const checkClientOrderId = (clientOrderId, exceptId) => {
    if (clientOrderId && orders.some(order => order.clientOrderId === clientOrderId && order.id !== exceptId)) {
      throw new DuplicateClientOrderIdError(clientOrderId);
    }
  };

  // Callers get copies of the orders: only the store changes the stored ones.
  return {
    kind: 'memory',

    async init() {},
    async health() {},
    async close() {},

    async reset() {
      load();
      return { orders: orders.length };
    },

    async getUser(username) {
      return seed.users.find(user => user.username === username) ?? null;
    },

    async listSymbols() {
      return seed.symbols;
    },

    async getQuote(symbol) {
      return (seed.symbols.includes(symbol) && seed.quotes?.[symbol]) || null;
    },

    async getWatchlist(username) {
      return watchlists.get(username) ?? [];
    },

    async setWatchlist(username, symbols) {
      watchlists.set(username, [...symbols]);
    },

    async listOrders() {
      return orders.map(order => ({ ...order }));
    },

    async getOrder(id) {
      const order = orders.find(o => o.id === id);
      return order ? { ...order } : null;
    },

    async hasClientOrderId(clientOrderId) {
      return !!clientOrderId && orders.some(order => order.clientOrderId === clientOrderId);
    },

    async insertOrder(order) {
      checkClientOrderId(order.clientOrderId);
      const created = { id: `ORD-${nextOrderNumber++}`, ...order };
      orders.push(created);
      return { ...created };
    },

    async updatePendingOrder(id, changes) {
      const order = findPending(id);
      if (!order) return null;
      checkClientOrderId(changes.clientOrderId, id);
      Object.assign(order, changes);
      return { ...order };
    },

    async deletePendingOrder(id) {
      const order = findPending(id);
      if (!order) return false;
      orders = orders.filter(o => o !== order);
      return true;
    },

    async updateExecution(id, from, changes) {
      const order = orders.find(o => o.id === id);
      if (order?.status === 'Approved' && from.includes(order.executionStatus)) Object.assign(order, changes);
    },
  };
};
