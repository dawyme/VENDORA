import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SupplierError, safeSupplierError } from './errors';
import { hasSupplierCredentialVault, supplierEncryptionKeyBuffer, supplierKeyVersion } from './config';
import type { PaidOrderForFulfilment, SupplierAdapter, SupplierCapabilities } from './types';

export { safeSupplierError };

function encryptionKey(): Buffer {
  const key = supplierEncryptionKeyBuffer();
  if (!key) throw new Error('Supplier credential vault is not configured.');
  return key;
}

/** AES-256-GCM envelope encryption. Never persist or return plaintext credentials. */
export function encryptSupplierCredentials(credentials: Record<string, string>): string {
  const key = encryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return [supplierKeyVersion(), iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptSupplierCredentials(envelope: string): Record<string, string> {
  const [version, ivPart, tagPart, ciphertextPart, extra] = envelope.split('.');
  if (version !== supplierKeyVersion() || !ivPart || !tagPart || !ciphertextPart || extra) throw new Error('Invalid supplier credential envelope.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivPart, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertextPart, 'base64url')), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== 'string')) throw new Error('Invalid credential object.');
    return parsed as Record<string, string>;
  } catch {
    throw new Error('Supplier credentials could not be decrypted.');
  }
}

export interface SupplierCredentialEnvelope {
  version: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/** Object envelope variant used by the database column and tenant-scoped RPCs. */
export function encryptSupplierCredentialsObject(credentials: Record<string, string>): SupplierCredentialEnvelope {
  const key = encryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return {
    version: supplierKeyVersion(),
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function decryptSupplierCredentialsObject(envelope: unknown): Record<string, string> {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Invalid supplier credential envelope.');
  const record = envelope as Record<string, unknown>;
  const { version, iv, tag, ciphertext } = record;
  if (typeof version !== 'string' || version !== supplierKeyVersion()
    || typeof iv !== 'string' || typeof tag !== 'string' || typeof ciphertext !== 'string') {
    throw new Error('Invalid supplier credential envelope.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== 'string')) throw new Error('Invalid credential object.');
    return parsed as Record<string, string>;
  } catch {
    throw new Error('Supplier credentials could not be decrypted.');
  }
}

export function hasSupplierCredentialEncryption(): boolean {
  return hasSupplierCredentialVault();
}

/** Only a masked hint is ever persisted or returned to a browser. */
export function supplierCredentialHint(value: string): string {
  const text = value.trim();
  if (!text) return 'Configured';
  const suffix = text.slice(-4);
  return suffix ? `••••${suffix}` : 'Configured';
}

export function requireCapability(adapter: SupplierAdapter, capability: keyof SupplierCapabilities): void {
  if (!adapter.capabilities[capability]) throw new Error(`Supplier does not support ${capability}.`);
}

/** This guard must only receive an order loaded server-side from the trusted payment ledger. */
export function assertFulfillablePaidOrder(order: PaidOrderForFulfilment): void {
  if (order.paymentStatus !== 'paid' || order.paymentVerifiedAt === null || order.refundVerifiedAt !== null || order.orderStatus === 'cancelled') {
    throw new Error('Only verified, paid, non-refunded, non-cancelled orders can be fulfilled.');
  }
}

export function supplierFulfilmentIdempotencyKey(orderId: string, supplierConnectionId: string): string {
  return `vendora-order:${orderId}:supplier:${supplierConnectionId}`;
}

/** Constant-time HMAC comparison for provider webhook signatures. */
export function verifyHmacSignature(input: { secret: string; signature: string; algorithm?: 'sha256' | 'sha512'; encoding?: 'hex' | 'base64' | 'base64url'; rawBody: string }): boolean {
  const { secret, signature, rawBody } = input;
  if (!secret || !signature || !rawBody) return false;
  const algorithm = input.algorithm ?? 'sha256';
  const encoding = input.encoding ?? 'hex';
  const expected = createHmacDigest(secret, rawBody, algorithm, encoding);
  const provided = signature.trim();
  if (provided.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function createHmacDigest(secret: string, payload: string, algorithm: 'sha256' | 'sha512' = 'sha256', encoding: 'hex' | 'base64' | 'base64url' = 'hex'): string {
  return createHmac(algorithm, secret).update(payload, 'utf8').digest(encoding);
}

/** Accept hex or base64 HMAC signatures, as several providers differ on encoding. */
export function verifyLooseHmacSignature(secret: string, signature: string, rawBody: string, algorithm: 'sha256' | 'sha512' = 'sha256'): boolean {
  const trimmed = signature.trim();
  if (!trimmed) return false;
  return (['hex', 'base64', 'base64url'] as const).some((encoding) => verifyHmacSignature({ secret, signature: trimmed, algorithm, encoding, rawBody }));
}

export function supplierErrorSafeMessage(error: unknown): string {
  return safeSupplierError(error);
}

export function assertSupplierError(error: unknown): SupplierError {
  return error instanceof SupplierError ? error : new SupplierError(safeSupplierError(error));
}
