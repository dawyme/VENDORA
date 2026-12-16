import 'server-only';
import { paymentServiceClient } from './server-client';
import { decryptEnvelope, decryptObjectEnvelope, type EncryptedEnvelope } from './credentials.mjs';
import type { MerchantPaymentCredentials } from './types';

/** Narrow, service-role-only credential projection. The database never returns plaintext. */
type CredentialRow = {
  connection_id: string;
  organization_id: string;
  provider_code: string;
  mode: 'test' | 'live';
  status: string;
  credentials_encrypted: Record<string, unknown>;
  webhook_secret_encrypted: Record<string, unknown>;
  settlement_currency: string | null;
};

export async function loadMerchantCredentials(
  connectionId: string,
  providerCode: string,
): Promise<MerchantPaymentCredentials | null> {
  const client = paymentServiceClient();
  const { data, error } = await client.rpc('get_payment_provider_credentials', {
    p_connection_id: connectionId,
    p_provider_code: providerCode,
  });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as CredentialRow;
  if (row.provider_code !== providerCode || !row.connection_id) return null;
  const credentials = decryptObjectEnvelope(row.credentials_encrypted as EncryptedEnvelope);
  let webhookSecret: string | null = null;
  if (row.webhook_secret_encrypted && Object.keys(row.webhook_secret_encrypted).length > 0) {
    webhookSecret = decryptEnvelope(row.webhook_secret_encrypted as EncryptedEnvelope);
  }
  return {
    connectionId: row.connection_id,
    organizationId: row.organization_id,
    providerCode: row.provider_code,
    mode: row.mode,
    status: row.status,
    credentials,
    webhookSecret,
    settlementCurrency: row.settlement_currency,
  };
}

export function requireCredential(credentials: Record<string, string> | undefined, key: string): string {
  const value = credentials?.[key]?.trim();
  if (!value) throw new Error(`Provider credential ${key} is not configured.`);
  return value;
}
