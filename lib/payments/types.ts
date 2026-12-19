/**
 * Universal payment-provider contracts. Provider codes are catalog-driven:
 * adding a provider to `provider-catalog.json` never makes it live by itself.
 */
export type PaymentProviderCode = string;
export type PaymentMode = 'test' | 'live';

export const PROVIDER_STATUSES = [
  'live_and_verified',
  'sandbox_tested',
  'awaiting_credentials',
  'awaiting_provider_approval',
  'partnership_required',
  'under_development',
  'unavailable_or_discontinued',
] as const;
export type ProviderIntegrationStatus = (typeof PROVIDER_STATUSES)[number];

export const PROVIDER_STATUS_LABELS: Record<ProviderIntegrationStatus, string> = {
  live_and_verified: 'Live and verified',
  sandbox_tested: 'Sandbox tested',
  awaiting_credentials: 'Awaiting credentials',
  awaiting_provider_approval: 'Awaiting provider approval',
  partnership_required: 'Partnership required',
  under_development: 'Under development',
  unavailable_or_discontinued: 'Unavailable or discontinued',
};

export type ProviderCatalogEntry = {
  code: string;
  name: string;
  kind: string;
  region: 'caribbean' | 'international' | 'internal';
  merchantCountries: string[];
  customerCountries: string[];
  currencies: string[];
  methods: string[];
  flows: string[];
  refundSupport: string;
  settlementSupport: string;
  sandboxAccess: string;
  productionAccess: string;
  integrationStatus: ProviderIntegrationStatus;
  adapterProfile: string;
  webhookProfile: string;
  sessionProfile: string;
  docsUrl: string;
  regulatoryUrl: string;
  onboarding: string;
  dependencies: string;
  notes: string;
  isWallet: boolean;
  requiresProcessor: boolean;
  processorCodes: string[];
};

/** AES-256-GCM envelope. Ciphertext, nonce and tag are base64 strings. */
export type EncryptedEnvelope = {
  ciphertext: string;
  nonce: string;
  tag: string;
  keyVersion: string;
};

export type MerchantPaymentCredentials = {
  connectionId: string;
  organizationId: string;
  providerCode: string;
  mode: PaymentMode;
  status: string;
  credentials: Record<string, string>;
  webhookSecret: string | null;
  settlementCurrency: string | null;
};

export type AdapterContext = {
  connectionId?: string;
  organizationId?: string;
  mode?: PaymentMode;
  credentials?: Record<string, string>;
  webhookSecret?: string | null;
  webhookPath?: string;
};

export type PaymentSessionRequest = {
  paymentSessionId: string;
  checkoutToken: string;
  orderNumber?: string;
  amountMinor: number;
  currency: string;
  mode: PaymentMode;
  walletCode?: string | null;
  flowType?: string | null;
  customerCountry?: string | null;
  connectionId?: string | null;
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
  connectionId?: string | null;
};

export type VerifiedWebhookEvent = {
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  connectionId?: string | null;
  walletCode?: string | null;
  flowType?: string | null;
  providerMode?: string | null;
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
  /** Optional: capture a buyer-approved provider order. Never marks anything paid; only a verified webhook does. */
  captureApprovedOrder?(providerOrderId: string): Promise<{ captured: boolean }>;
  /** Optional non-payment connectivity check used by merchant settings. */
  testConnection?: () => Promise<{ ok: boolean; message: string }>;
};

export type ProviderStatus = {
  code: PaymentProviderCode;
  label: string;
  status: ProviderIntegrationStatus;
  statusLabel: string;
  configured: boolean;
  reason: string | null;
  simulation: boolean;
  docsUrl: string;
  dependencies: string;
  adapterProfile: string;
  webhookProfile: string;
};
