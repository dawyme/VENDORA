export type PaymentProviderCode = 'stripe' | 'sandbox';
export type PaymentMode = 'test' | 'live';

export type PaymentSessionRequest = {
  paymentSessionId: string;
  checkoutToken: string;
  orderNumber?: string;
  amountMinor: number;
  currency: string;
  mode: PaymentMode;
};

export type CreatedPaymentSession = {
  providerSessionId: string;
  checkoutUrl: string;
  providerPaymentIntentId?: string | null;
};

export type RefundRequest = {
  refundId: string;
  paymentIntentId: string;
  amountMinor: number;
  currency: string;
};

export type VerifiedWebhookEvent = {
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
};

export type PaymentProviderAdapter = {
  code: PaymentProviderCode;
  label: string;
  /** No secret values are ever returned, only configuration readiness. */
  isConfigured(): boolean;
  configurationReason(): string | null;
  verifyWebhook(rawBody: string, headers: Headers): Promise<VerifiedWebhookEvent | null>;
  createSession(request: PaymentSessionRequest): Promise<CreatedPaymentSession>;
  createRefund(request: RefundRequest): Promise<{ providerRefundId: string }>;
};

export type ProviderStatus = {
  code: PaymentProviderCode;
  label: string;
  configured: boolean;
  reason: string | null;
  simulation: boolean;
};
