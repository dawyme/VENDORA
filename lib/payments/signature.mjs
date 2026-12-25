import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** SHA-256 hex digest of a raw webhook body, used for integrity/audit records. */
export function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function md5Hex(value) {
  return createHash('md5').update(value, 'utf8').digest('hex');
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

/** Constant-time comparison for hex/base64 digest strings. */
export function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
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

/** HMAC over arbitrary text. `encoding` is `hex` or `base64`. */
export function hmacDigest(secret, payload, algorithm = 'sha256', encoding = 'hex') {
  return createHmac(algorithm, secret).update(payload, 'utf8').digest(encoding);
}

/**
 * Verify a raw-body HMAC signature. Accepts optional vendor prefixes such as
 * `sha256=`, `sha512=` or `v1=`. Comparison is constant-time.
 */
export function verifyRawHmac({
  secret, signature, rawBody, algorithm = 'sha256', encoding = 'hex', prefix = '',
  signedPayload,
}) {
  if (!secret || typeof rawBody !== 'string' || typeof signature !== 'string') return false;
  let candidate = signature.trim();
  if (prefix && candidate.startsWith(prefix)) candidate = candidate.slice(prefix.length).trim();
  if (!candidate) return false;
  const expected = hmacDigest(secret, signedPayload ?? rawBody, algorithm, encoding);
  return constantTimeEqual(candidate, expected);
}

/** Check a Unix-seconds timestamp against a replay window. */
export function withinReplayWindow(timestamp, toleranceSeconds = 300, nowSeconds = Math.floor(Date.now() / 1000)) {
  const value = Number(timestamp);
  return Number.isFinite(value) && Math.abs(Number(nowSeconds) - value) <= toleranceSeconds;
}

/**
 * Adyen standard-webhook HMAC: ordered colon-delimited fields, hex HMAC key,
 * Base64 digest. See Adyen "Verify HMAC signatures".
 */
export function adyenHmacPayload(item) {
  const amount = item?.amount ?? {};
  return [
    item?.pspReference ?? '', item?.originalReference ?? '', item?.merchantAccountCode ?? '',
    item?.merchantReference ?? '', amount?.value ?? '', amount?.currency ?? '',
    item?.eventCode ?? '', String(item?.success ?? ''),
  ].join(':');
}

export function verifyAdyenHmac({ hexKey, signature, item }) {
  if (!hexKey || !signature) return false;
  let key;
  try { key = Buffer.from(hexKey, 'hex'); } catch { return false; }
  if (key.length === 0) return false;
  const expected = createHmac('sha256', key).update(adyenHmacPayload(item), 'utf8').digest('base64');
  return constantTimeEqual(String(signature), expected);
}

/** Rapyd: BASE64(HMAC-SHA256(urlPath + salt + timestamp + accessKey + secretKey + body)). */
export function verifyRapydHmac({ secretKey, accessKey, urlPath, salt, timestamp, signature, rawBody }) {
  if (!secretKey || !accessKey || !signature || !withinReplayWindow(timestamp)) return false;
  const signed = `${urlPath ?? ''}${salt ?? ''}${timestamp}${accessKey}${secretKey}${rawBody}`;
  const expected = hmacDigest(secretKey, signed, 'sha256', 'base64');
  return constantTimeEqual(String(signature), expected);
}

/** Nuvei REST 2.0: BASE64(HMAC-SHA256(SHA256(rawBody) + timestamp)). */
export function verifyNuveiDigest({ secret, signature, timestamp, rawBody }) {
  if (!secret || !signature || !withinReplayWindow(timestamp)) return false;
  const bodyHash = sha256Hex(rawBody);
  const expected = hmacDigest(secret, `${bodyHash}${timestamp}`, 'sha256', 'base64');
  return constantTimeEqual(String(signature), expected);
}

/** Authorize.Net: HMAC-SHA512 hex over raw body, `X-ANET-Signature: sha512=<hex>`. */
export function verifyAuthorizeNetHmac({ signatureKey, signature, rawBody }) {
  return verifyRawHmac({ secret: signatureKey, signature, rawBody, algorithm: 'sha512', encoding: 'hex', prefix: 'sha512=' });
}

/** WiPay success-redirect hash: MD5(transaction_id + total + api_key). Return-only, never payment proof. */
export function verifyWiPayRedirectHash({ transactionId, total, apiKey, hash }) {
  if (!transactionId || !total || !apiKey || !hash) return false;
  return constantTimeEqual(String(hash).toLowerCase(), md5Hex(`${transactionId}${total}${apiKey}`));
}
