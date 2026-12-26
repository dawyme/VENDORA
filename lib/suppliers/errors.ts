/**
 * Supplier error taxonomy. Every error carries a `safeMessage` that is safe to
 * persist in tenant-visible logs. Raw provider responses, URLs and credential
 * values are never copied into `safeMessage`.
 */
export class SupplierError extends Error {
  readonly safeMessage: string;
  readonly retryable: boolean;
  readonly providerCode: string | null;

  constructor(message: string, options: { safeMessage?: string; retryable?: boolean; providerCode?: string | null } = {}) {
    super(message);
    this.name = new.target.name;
    this.safeMessage = options.safeMessage ?? 'The supplier operation could not be completed.';
    this.retryable = options.retryable ?? false;
    this.providerCode = options.providerCode ?? null;
  }
}

export class SupplierCapabilityError extends SupplierError {
  constructor(message: string, providerCode: string | null = null) {
    super(message, { safeMessage: message, providerCode });
  }
}

export class SupplierAuthError extends SupplierError {
  constructor(message = 'Supplier credentials are missing or invalid.', providerCode: string | null = null) {
    super(message, { safeMessage: message, providerCode, retryable: false });
  }
}

export class SupplierValidationError extends SupplierError {
  constructor(message: string, providerCode: string | null = null) {
    super(message, { safeMessage: message, providerCode });
  }
}

export class SupplierApiError extends SupplierError {
  readonly status: number;
  readonly attempts: number;

  constructor(message: string, options: { status?: number; attempts?: number; retryable?: boolean; safeMessage?: string; providerCode?: string | null } = {}) {
    const status = options.status ?? 0;
    const retryable = options.retryable ?? (status === 0 || status === 408 || status === 425 || status === 429 || status >= 500);
    super(message, {
      safeMessage: options.safeMessage ?? `The supplier API returned an error (HTTP ${status || 'network'}).`,
      retryable,
      providerCode: options.providerCode ?? null,
    });
    this.status = status;
    this.attempts = options.attempts ?? 1;
  }
}

export class SupplierTimeoutError extends SupplierApiError {
  constructor(providerCode: string | null = null) {
    super('Supplier request timed out.', { status: 0, retryable: true, safeMessage: 'The supplier API did not respond in time.', providerCode });
  }
}

export class SupplierWebhookError extends SupplierError {
  constructor(message: string, providerCode: string | null = null) {
    super(message, { safeMessage: message, providerCode });
  }
}

const MAX_SAFE_LENGTH = 500;

/** Coerce any thrown value into a bounded, non-sensitive log message. */
export function safeSupplierError(error: unknown): string {
  if (error instanceof SupplierError) return error.safeMessage.slice(0, MAX_SAFE_LENGTH);
  if (error instanceof Error) {
    const text = error.message?.trim();
    if (text && text.length <= MAX_SAFE_LENGTH && !/https?:\/\//i.test(text)) return text;
  }
  return 'The supplier operation failed for an unknown reason.';
}
