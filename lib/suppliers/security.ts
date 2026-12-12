import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { PaidOrderForFulfilment, SupplierAdapter, SupplierCapabilities } from './types';

const KEY_VERSION = 'v1';
function encryptionKey(): Buffer {
  const secret = process.env.SUPPLIER_CREDENTIALS_ENCRYPTION_KEY;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new Error('Supplier credential vault is not configured.');
  return Buffer.from(secret, 'hex');
}

/** AES-256-GCM envelope encryption. Never persist or return plaintext credentials. */
export function encryptSupplierCredentials(credentials: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return [KEY_VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptSupplierCredentials(envelope: string): Record<string, string> {
  const [version, ivPart, tagPart, ciphertextPart, extra] = envelope.split('.');
  if (version !== KEY_VERSION || !ivPart || !tagPart || !ciphertextPart || extra) throw new Error('Invalid supplier credential envelope.');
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
