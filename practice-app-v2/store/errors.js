export class DuplicateClientOrderIdError extends Error {
  constructor(clientOrderId) {
    super(`clientOrderId ${clientOrderId} already exists.`);
    this.name = 'DuplicateClientOrderIdError';
  }
}
