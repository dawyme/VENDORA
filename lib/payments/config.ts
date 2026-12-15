import 'server-only';
import { siteOrigin } from '@/lib/site-url.mjs';

/** Server-only configuration surface. Never returns secret values to the UI. */
export function isProductionEnvironment(): boolean {
  return process.env.VERCEL_ENV === 'production' || (process.env.NODE_ENV === 'production' && !process.env.VERCEL_ENV);
}

export function isSandboxEnabled(): boolean {
  return process.env.VENDORA_PAYMENTS_SANDBOX === 'true' && !isProductionEnvironment();
}

export function getStripeSecretKey(): string | null {
  const value = process.env.STRIPE_SECRET_KEY?.trim();
  return value || null;
}

export function getStripeWebhookSecret(): string | null {
  const value = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  return value || null;
}

export function getSandboxWebhookSecret(): string | null {
  const value = process.env.VENDORA_SANDBOX_WEBHOOK_SECRET?.trim();
  return isSandboxEnabled() && value ? value : null;
}

export function hasPaymentServiceCredentials(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function canonicalSiteOrigin(): string | null {
  try {
    return siteOrigin();
  } catch {
    return null;
  }
}

/**
 * Preview deployments have their own HTTPS host. Prefer that host for provider
 * redirects so a Preview payment flow never bounces to the Production domain.
 */
export function canonicalPaymentOrigin(): string | null {
  const previewHost = process.env.VERCEL_URL?.trim();
  if (previewHost && !isProductionEnvironment() && /^[a-z0-9.-]+(:\d+)?$/i.test(previewHost)) {
    return `https://${previewHost}`;
  }
  return canonicalSiteOrigin();
}
