import 'server-only';
import { getCatalogEntry, isKnownProviderCode, paymentProviderCatalog, providerStatusLabel } from './catalog';
import { isSandboxEnabled, hasCredentialEncryptionKey } from './config';
import { loadMerchantCredentials } from './credentials';
import { makeGenericProviderAdapter } from './providers/generic';
import { makePayPalAdapter } from './providers/paypal';
import { makeStripeAdapter, stripeProvider } from './providers/stripe';
import { makeSandboxAdapter, sandboxProvider } from './providers/sandbox';
import { makeWiPayAdapter } from './providers/wipay';
import type { AdapterContext, PaymentProviderAdapter, PaymentProviderCode, ProviderStatus } from './types';

/**
 * Stripe and the sandbox simulator support deployment-level env credentials for
 * backwards compatibility. All other providers require a tenant-isolated,
 * encrypted merchant connection resolved at request time.
 */
const envAdapters: Record<string, PaymentProviderAdapter> = {
  stripe: stripeProvider,
  sandbox: sandboxProvider,
  wipay: makeWiPayAdapter(),
};

export function isPaymentProviderCode(value: string): value is PaymentProviderCode {
  return isKnownProviderCode(value);
}

export function getPaymentProvider(code: string): PaymentProviderAdapter | null {
  return envAdapters[code] ?? null;
}

/** Deployment-level readiness only; it is not a list of live tenant providers. */
export function configuredProviderCodes(): PaymentProviderCode[] {
  return Object.values(envAdapters)
    .filter((adapter) => adapter.isConfigured())
    .map((adapter) => adapter.code);
}

export function providerStatuses(): ProviderStatus[] {
  return paymentProviderCatalog.map((entry) => {
    const deploymentAdapter = envAdapters[entry.code];
    const configured = deploymentAdapter
      ? deploymentAdapter.isConfigured()
      : (entry.webhookProfile !== 'none' && hasCredentialEncryptionKey() && entry.integrationStatus === 'sandbox_tested');
    return {
      code: entry.code,
      label: entry.name,
      status: entry.integrationStatus,
      statusLabel: providerStatusLabel(entry.integrationStatus),
      configured,
      reason: deploymentAdapter
        ? deploymentAdapter.configurationReason()
        : (entry.dependencies || entry.onboarding || 'Merchant-specific encrypted credentials or provider approval required.'),
      simulation: entry.code === 'sandbox',
      docsUrl: entry.docsUrl,
      dependencies: entry.dependencies,
      adapterProfile: entry.adapterProfile,
      webhookProfile: entry.webhookProfile,
    };
  });
}

/**
 * Resolve a request-scoped adapter. If a merchant connection id is supplied,
 * encrypted credentials are loaded through a service-role-only RPC and never
 * returned to the browser. A connection is bound to its provider code.
 */
export async function resolvePaymentAdapter(input: {
  code: string;
  connectionId?: string | null;
  organizationId?: string | null;
  mode?: 'test' | 'live';
  webhookPath?: string;
}): Promise<PaymentProviderAdapter | null> {
  const entry = getCatalogEntry(input.code);
  if (!entry) return null;
  let context: AdapterContext = {
    connectionId: input.connectionId ?? undefined,
    organizationId: input.organizationId ?? undefined,
    mode: input.mode,
    webhookPath: input.webhookPath,
    credentials: { providerCodeOverride: entry.code, webhookPath: input.webhookPath ?? '' },
  };
  if (input.connectionId) {
    const merchant = await loadMerchantCredentials(input.connectionId, input.code);
    if (!merchant) return null;
    context = {
      connectionId: merchant.connectionId,
      organizationId: merchant.organizationId,
      mode: merchant.mode,
      webhookSecret: merchant.webhookSecret,
      webhookPath: input.webhookPath,
      credentials: {
        ...merchant.credentials,
        providerCodeOverride: entry.code,
        webhookPath: input.webhookPath ?? '',
      },
    };
  }
  switch (entry.code) {
    case 'stripe':
      return makeStripeAdapter(context);
    case 'sandbox':
      return makeSandboxAdapter(context);
    case 'paypal':
    case 'paypal_wallet':
      return makePayPalAdapter(context);
    case 'wipay':
      return makeWiPayAdapter(context);
    default:
      return makeGenericProviderAdapter(entry.code, entry, context);
  }
}

export function isSandboxProvider(code: string): boolean {
  return code === 'sandbox' && isSandboxEnabled();
}
