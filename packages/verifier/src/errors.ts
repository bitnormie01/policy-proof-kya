export class PaymentDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentDecodeError';
  }
}

export class VerifierUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerifierUnavailableError';
  }
}
