/** The order ticket fields when a request, or a seed order, leaves them out. */
export const TICKET_DEFAULTS = { timeInForce: 'Day', goodTillDate: null, urgent: false, notes: null };

/** The seed orders with every field filled in. Both stores start from these, so they hold the same data. */
export const seedOrders = seed =>
  seed.orders.map(order => ({
    ...order,
    updatedAt: order.updatedAt ?? null,
    // Approved seed orders are long filled; the rest have no execution yet.
    executionStatus: order.status === 'Approved' ? 'Filled' : null,
    filledAt: order.status === 'Approved' ? order.decidedAt : null,
    rejectionReason: order.rejectionReason ?? null,
    timeInForce: order.timeInForce ?? TICKET_DEFAULTS.timeInForce,
    goodTillDate: order.goodTillDate ?? TICKET_DEFAULTS.goodTillDate,
    urgent: order.urgent ?? TICKET_DEFAULTS.urgent,
    notes: order.notes ?? TICKET_DEFAULTS.notes,
  }));
