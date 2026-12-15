import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** SHA-256 hex digest of a raw webhook body, used for integrity/audit records. */
export function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** HMAC-SHA256 over `${timestamp}.${rawBody}` (Stripe-compatible signed payload). */
export function signWebhookPayload(secret, timestamp, rawBody) {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
}

export function buildSignedHeader(secret, timestamp, rawBody) {
  return `t=${timestamp},v1=${signWebhookPayload(secret, timestamp, rawBody)}`;
}

/**
 * Parse a `t=<unix>,v1=<hex>[,v1=<hex>]` signature header.
 * Returns null for malformed, non-numeric or non-hex values.
 */
export function parseSignedHeader(header) {
  if (typeof header !== 'string' || !header || header.length > 2000) return null;
  const parts = header.split(',');
  let timestamp = null;
  const signatures = [];
  for (const rawPart of parts) {
    const part = rawPart.trim();
    const separator = part.indexOf('=');
    if (separator <= 0) return null;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === 'v1') {
      if (!/^[0-9a-f]{64}$/i.test(value)) return null;
      signatures.push(value.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

function constantTimeHexEqual(left, right) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Verify a provider signature with a constant-time comparison and replay window.
 * Returns a reason string (safe to log server-side) rather than throwing.
 */
export function verifySignedWebhook({ secret, header, rawBody, nowSeconds, toleranceSeconds = 300 }) {
  if (!secret || typeof rawBody !== 'string') return { ok: false, reason: 'not_configured' };
  const parsed = parseSignedHeader(header);
  if (!parsed) return { ok: false, reason: 'malformed_signature_header' };
  const now = Number.isFinite(nowSeconds) ? Number(nowSeconds) : Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.timestamp) > toleranceSeconds) return { ok: false, reason: 'signature_timestamp_out_of_range' };
  const expected = signWebhookPayload(secret, parsed.timestamp, rawBody);
  const matched = parsed.signatures.some((candidate) => constantTimeHexEqual(candidate, expected));
  if (!matched) return { ok: false, reason: 'signature_mismatch' };
  return { ok: true, timestamp: parsed.timestamp };
}
