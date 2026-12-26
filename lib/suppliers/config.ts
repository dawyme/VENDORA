import { siteOrigin } from '@/lib/site-url.mjs';

/** Server-only supplier configuration surface. Never returns secret values. */
export function isProductionEnvironment(): boolean {
  return process.env.VERCEL_ENV === 'production' || (process.env.NODE_ENV === 'production' && !process.env.VERCEL_ENV);
}

/**
 * The supplier vault key may be 64 hex characters or 32 base64-decoded bytes.
 * Both are accepted so existing deployments and new key generation converge.
 */
export function supplierEncryptionKeyBuffer(): Buffer | null {
  const raw = process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  if (/^[a-f0-9]{64}$/i.test(raw)) {
    const buffer = Buffer.from(raw, 'hex');
    return buffer.length === 32 ? buffer : null;
  }
  try {
    const buffer = Buffer.from(raw, 'base64');
    return buffer.length === 32 ? buffer : null;
  } catch {
    return null;
  }
}

export function hasSupplierCredentialVault(): boolean {
  return supplierEncryptionKeyBuffer() !== null;
}

export function supplierKeyVersion(): string {
  const version = process.env.SUPPLIER_CREDENTIALS_KEY_VERSION?.trim();
  return version && /^[a-z0-9][a-z0-9_.-]{0,15}$/i.test(version) ? version : 'v1';
}

/** Live supplier mode is never inferred from a deployment URL or a catalog entry. */
export function supplierLiveModeAllowed(): boolean {
  return process.env.VENDORA_ALLOW_LIVE_SUPPLIERS === 'true' && hasSupplierCredentialVault();
}

/** Explicit non-production simulator switch. Disabled in Production. */
export function supplierSandboxEnabled(): boolean {
  return process.env.VENDORA_SUPPLIER_SANDBOX === 'true' && !isProductionEnvironment();
}

export function supplierCronSecret(): string | null {
  const value = process.env.VENDORA_SUPPLIER_CRON_SECRET?.trim();
  return value ? value : null;
}

export function canonicalSupplierOrigin(): string | null {
  try {
    return siteOrigin();
  } catch {
    return null;
  }
}

/** Preview host is preferred so webhook URLs never point at Production. */
export function canonicalSupplierWebhookOrigin(): string | null {
  const previewHost = process.env.VERCEL_URL?.trim();
  if (previewHost && !isProductionEnvironment() && /^[a-z0-9.-]+(:\d+)?$/i.test(previewHost)) {
    return `https://${previewHost}`;
  }
  return canonicalSupplierOrigin();
}
