import 'server-only';
import { sandboxProvider } from './providers/sandbox';
import { stripeProvider } from './providers/stripe';
import type { PaymentProviderAdapter, PaymentProviderCode, ProviderStatus } from './types';

const adapters: Record<PaymentProviderCode, PaymentProviderAdapter> = {
  stripe: stripeProvider,
  sandbox: sandboxProvider,
};

export function isPaymentProviderCode(value: string): value is PaymentProviderCode {
  return value === 'stripe' || value === 'sandbox';
}

export function getPaymentProvider(code: string): PaymentProviderAdapter | null {
  return isPaymentProviderCode(code) ? adapters[code] : null;
}

/** Configuration readiness only — no key, token or secret value is ever exposed. */
export function providerStatuses(): ProviderStatus[] {
  return Object.values(adapters).map((adapter) => ({
    code: adapter.code,
    label: adapter.label,
    configured: adapter.isConfigured(),
    reason: adapter.configurationReason(),
    simulation: adapter.code === 'sandbox',
  }));
}

export function configuredProviderCodes(): PaymentProviderCode[] {
  return providerStatuses().filter((status) => status.configured).map((status) => status.code);
}
