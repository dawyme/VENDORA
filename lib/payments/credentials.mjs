import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM envelopes for merchant payment credentials. This module is
 * deliberately plain JavaScript so the automated security tests can exercise
 * the exact crypto used by the server actions. No secret is ever logged or
 * returned to a browser; only a masked hint is retained for the UI.
 */
const KEY_VERSION = () => process.env.PAYMENT_CREDENTIALS_KEY_VERSION?.trim() || 'v1';

function keyBuffer() {
  const raw = process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!raw) throw new Error('PAYMENT_CREDENTIALS_ENCRYPTION_KEY is not configured.');
  let key;
  try { key = Buffer.from(raw, 'base64'); } catch { throw new Error('Invalid credential encryption key.'); }
  if (key.length !== 32) throw new Error('Credential encryption key must be 32 base64-decoded bytes.');
  return key;
}

export function isCredentialEncryptionConfigured() {
  try { keyBuffer(); return true; } catch { return false; }
}

function serialize(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return JSON.stringify(value);
  throw new Error('Credential payload must be a string or object.');
}

export function encryptEnvelope(value) {
  const key = keyBuffer();
  const keyVersion = KEY_VERSION();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(keyVersion, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(serialize(value), 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    keyVersion,
  };
}

export function validateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return false;
  const { ciphertext, nonce, tag, keyVersion } = envelope;
  return typeof ciphertext === 'string' && ciphertext.length > 0
    && typeof nonce === 'string' && nonce.length > 0
    && typeof tag === 'string' && tag.length > 0
    && typeof keyVersion === 'string' && keyVersion.length > 0;
}

export function decryptEnvelope(envelope) {
  if (!validateEnvelope(envelope)) throw new Error('Invalid encrypted credential envelope.');
  const key = keyBuffer();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
  decipher.setAAD(Buffer.from(envelope.keyVersion, 'utf8'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export function decryptObjectEnvelope(envelope) {
  const text = decryptEnvelope(envelope);
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new Error('Encrypted credential payload is not a JSON object.');
  }
}

/** Return only a non-sensitive display hint, never the credential itself. */
export function credentialHint(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const suffix = text.slice(-4);
  return suffix ? `••••${suffix}` : 'Configured';
}
