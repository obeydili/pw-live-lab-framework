// Where the app keeps its data. server.js talks only to this interface, so it doesn't know which store it has.
//
//   kind                                  'memory' or 'postgres'
//   init()                                get ready: create the tables, and seed them if they are empty
//   reset()                               back to the seed data; returns { orders: <count> }
//   health()                              rejects when the store can't be reached
//   close()                               release connections
//   getUser(username)                     { username, password, role, displayName } or null
//   listSymbols()                         ['ACME', ...]
//   getQuote(symbol)                      { last, bid, ask } or null
//   getWatchlist(username)                symbols, in the user's order
//   setWatchlist(username, symbols)       replaces the whole list
//   listOrders()                          every order, oldest first
//   getOrder(id)                          the order or null
//   hasClientOrderId(clientOrderId)       true when an order already has it
//   insertOrder(order)                    gives it the next ORD-<n> id and returns it
//   updatePendingOrder(id, changes)       the updated order, or null if it is gone or no longer pending
//   deletePendingOrder(id)                true, or false if it is gone or no longer pending
//   updateExecution(id, from, changes)    changes an approved order only while its executionStatus is in "from"
//
// insertOrder and updatePendingOrder throw DuplicateClientOrderIdError when another order has the clientOrderId.
import { createInMemoryStore } from './inMemoryStore.js';
import { createPostgresStore } from './postgresStore.js';

export const createStore = ({ seed, databaseUrl }) =>
  databaseUrl ? createPostgresStore({ seed, databaseUrl }) : createInMemoryStore({ seed });
