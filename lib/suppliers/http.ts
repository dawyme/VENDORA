import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { SupplierApiError, SupplierTimeoutError, SupplierValidationError } from './errors';

export type SupplierHttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface SupplierHttpRequestOptions {
  method: SupplierHttpMethod;
  baseUrl: string;
  path: string;
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Authorization header value. The HTTP layer never constructs it from raw secrets. */
  authHeader?: string;
  timeoutMs?: number;
  /** Total attempts, including the first. Non-idempotent calls default to one attempt. */
  maxAttempts?: number;
  idempotencyKey?: string;
  providerCode?: string | null;
}

export interface SupplierHttpResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}

const SENSITIVE_QUERY_KEYS = new Set(['access_token', 'token', 'api_key', 'apikey', 'key', 'sign', 'signature', 'secret', 'password']);
const SENSITIVE_HEADER_KEYS = new Set(['authorization', 'x-api-key', 'api-key', 'x-pf-webhook-signature', 'x-printify-signature', 'cookie']);

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of SENSITIVE_QUERY_KEYS) {
      if (parsed.searchParams.has(key)) parsed.searchParams.set(key, '[redacted]');
    }
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return '[redacted-url]';
  }
}

export function redactHeaders(headers: Record<string, string | undefined>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = SENSITIVE_HEADER_KEYS.has(key.toLowerCase()) ? '[redacted]' : value ?? '';
  }
  return redacted;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unsafeSupplierUrl(providerCode?: string | null): SupplierApiError {
  return new SupplierApiError('Supplier URL is not a public HTTPS address.', {
    status: 0,
    retryable: false,
    safeMessage: 'The supplier connection URL is not a public secure address.',
    providerCode: providerCode ?? null,
  });
}

function ipv4ToInt(value: string): number | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

function parseIpv6(input: string): bigint | null {
  let value = input.trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (!value || value.includes('%')) return null;
  let embedded: bigint[] = [];
  if (value.includes('.')) {
    const separator = value.lastIndexOf(':');
    if (separator < 0) return null;
    const v4 = ipv4ToInt(value.slice(separator + 1));
    if (v4 === null) return null;
    embedded = [BigInt((v4 >>> 16) & 0xffff), BigInt(v4 & 0xffff)];
    value = value.slice(0, separator);
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (section: string): bigint[] | null => {
    if (section === '') return [];
    const groups: bigint[] = [];
    for (const group of section.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(BigInt(Number.parseInt(group, 16)));
    }
    return groups;
  };
  const left = parseGroups(halves[0]);
  if (left === null) return null;
  let groups: bigint[];
  if (halves.length === 1) {
    groups = [...left, ...embedded];
    if (groups.length !== 8) return null;
  } else {
    const right = parseGroups(halves[1]);
    if (right === null) return null;
    const missing = 8 - left.length - right.length - embedded.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<bigint>(missing).fill(BigInt(0)), ...right, ...embedded];
  }
  return groups.reduce((accumulator, group) => (accumulator << BigInt(16)) | group, BigInt(0));
}

const BLOCKED_IPV4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],          // "this host on this network" / unspecified source
  ['10.0.0.0', 8],         // RFC 1918 private
  ['100.64.0.0', 10],      // CGNAT shared address space
  ['127.0.0.0', 8],        // loopback
  ['169.254.0.0', 16],     // link-local (includes cloud metadata 169.254.169.254)
  ['172.16.0.0', 12],      // RFC 1918 private
  ['192.0.0.0', 24],       // IETF protocol assignments
  ['192.0.2.0', 24],       // TEST-NET-1 documentation
  ['192.88.99.0', 24],     // deprecated 6to4 relay anycast
  ['192.168.0.0', 16],     // RFC 1918 private
  ['198.18.0.0', 15],      // benchmarking
  ['198.51.100.0', 24],    // TEST-NET-2 documentation
  ['203.0.113.0', 24],     // TEST-NET-3 documentation
  ['224.0.0.0', 4],        // multicast
  ['240.0.0.0', 4],        // reserved (includes limited broadcast)
];

function isPublicIpv4(value: number): boolean {
  for (const [network, prefix] of BLOCKED_IPV4_RANGES) {
    const base = ipv4ToInt(network);
    if (base === null) continue;
    const shift = 32 - prefix;
    if ((value >>> shift) === (base >>> shift)) return false;
  }
  return true;
}

function isPublicIpv6(value: bigint): boolean {
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 well-known (64:ff9b::/96) judge by
  // the embedded IPv4 address.
  if ((value >> BigInt(32)) === BigInt('0xffff')) return isPublicIpv4(Number(value & BigInt('0xffffffff')));
  if ((value >> BigInt(96)) === BigInt('0x64ff9b')) return isPublicIpv4(Number(value & BigInt('0xffffffff')));
  if (value <= BigInt(1)) return false;                                  // unspecified / loopback
  if ((value >> BigInt(121)) === BigInt('0x7e')) return false;                    // fc00::/7 unique-local
  if ((value >> BigInt(118)) === BigInt('0x3fa')) return false;                   // fe80::/10 link-local
  if ((value >> BigInt(120)) === BigInt('0xff')) return false;                    // ff00::/8 multicast
  if ((value >> BigInt(96)) === BigInt('0x20010db8')) return false;               // 2001:db8::/32 documentation
  if ((value >> BigInt(80)) === BigInt('0x200100020000')) return false;           // 2001:2::/48 benchmarking
  if ((value >> BigInt(96)) === BigInt('0x100') && ((value >> BigInt(64)) & BigInt('0xffffffff')) === BigInt(0)) return false; // 100::/64 discard
  // Only the global unicast range 2000::/3 is reachable on the public Internet.
  return (value >> BigInt(125)) === BigInt(1);
}

/** True only for a globally routable public IP literal (never private/reserved). */
export function isPublicIpAddress(address: string): boolean {
  const clean = address.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (!clean || clean.includes('%')) return false;
  if (isIP(clean) === 4) {
    const value = ipv4ToInt(clean);
    return value !== null && isPublicIpv4(value);
  }
  if (isIP(clean) === 6) {
    const value = parseIpv6(clean);
    return value !== null && isPublicIpv6(value);
  }
  return false;
}

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home', '.lan', '.intranet', '.corp', '.private'];

/**
 * Validate a supplier URL before any request: HTTPS only, no embedded
 * credentials, and the host must be (or resolve to) a public address. Custom
 * and regional supplier URLs are merchant-configurable, so IP literals —
 * in canonical or URL-normalized obfuscated form (decimal/octal/hex IPv4,
 * IPv4-mapped IPv6) — plus loopback/private/link-local hostnames are rejected
 * here. Paced redirects are also refused by the fetch runtime below.
 */
export function validatePublicSupplierUrl(rawUrl: string, providerCode?: string | null): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw unsafeSupplierUrl(providerCode);
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw unsafeSupplierUrl(providerCode);
  const hostname = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!hostname || hostname.includes('%')) throw unsafeSupplierUrl(providerCode);
  if (isIP(hostname)) {
    if (!isPublicIpAddress(hostname)) throw unsafeSupplierUrl(providerCode);
    return url;
  }
  if (hostname === 'localhost' || hostname.startsWith('.') || hostname.includes('..')) {
    throw unsafeSupplierUrl(providerCode);
  }
  // Single-label and home/enterprise names can only resolve inside a private
  // network (search domains, mDNS, split-horizon DNS); a public supplier API
  // is always a fully-qualified public hostname.
  if (!hostname.includes('.')) throw unsafeSupplierUrl(providerCode);
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw unsafeSupplierUrl(providerCode);
  }
  return url;
}

/** Reject hostnames that currently resolve to any non-public address (DNS-rebinding guard). */
async function assertHostnameResolvesToPublicAddress(rawHostname: string, providerCode?: string | null): Promise<void> {
  const hostname = rawHostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (isIP(hostname)) return;
  let records: Array<{ address: string }> = [];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new SupplierApiError('Supplier hostname could not be resolved.', {
      status: 0,
      retryable: true,
      safeMessage: 'The supplier hostname could not be resolved.',
      providerCode: providerCode ?? null,
    });
  }
  if (!records.length) {
    throw new SupplierApiError('Supplier hostname could not be resolved.', {
      status: 0,
      retryable: true,
      safeMessage: 'The supplier hostname could not be resolved.',
      providerCode: providerCode ?? null,
    });
  }
  for (const record of records) {
    if (!isPublicIpAddress(record.address)) throw unsafeSupplierUrl(providerCode);
  }
}

function buildUrl(options: SupplierHttpRequestOptions): string {
  const base = options.baseUrl.replace(/\/+$/, '');
  const path = options.path.startsWith('/') ? options.path : `/${options.path}`;
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === null || value === undefined) continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function retryDelayMs(attempt: number, retryAfterSeconds: number | null): number {
  if (retryAfterSeconds && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return Math.min(retryAfterSeconds * 1000, 30_000);
  }
  const exponential = 250 * 2 ** Math.max(0, attempt - 1);
  const jitter = Math.floor(Math.random() * 120);
  return Math.min(exponential + jitter, 15_000);
}

function retryAfterSeconds(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.max(0, (date - Date.now()) / 1000);
  return null;
}

function parseJsonSafe(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    throw new SupplierApiError('Supplier returned a non-JSON response.', { status: 0, safeMessage: 'The supplier returned an unreadable response.' });
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    throw new SupplierApiError('Supplier returned invalid JSON.', { status: 0, safeMessage: 'The supplier returned an unreadable response.' });
  }
}

/**
 * Shared supplier HTTP runtime: absolute base URLs only, bounded timeouts,
 * retry only for idempotent calls, safe error messages and no secret logging.
 */
export async function requestSupplierApi<T = unknown>(options: SupplierHttpRequestOptions): Promise<SupplierHttpResponse<T>> {
  // Validate the fully-built URL (not just the base): an attacker-controlled
  // endpoint path must never be able to steer the request to another host.
  const url = validatePublicSupplierUrl(buildUrl(options), options.providerCode).toString();
  await assertHostnameResolvesToPublicAddress(new URL(url).hostname, options.providerCode);
  const safeMethod = options.method.toUpperCase() as SupplierHttpMethod;
  const idempotent = safeMethod === 'GET' || safeMethod === 'HEAD' || Boolean(options.idempotencyKey);
  const attempts = Math.max(1, Math.min(options.maxAttempts ?? (idempotent ? 3 : 1), 6));
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers ?? {}),
  };
  if (options.authHeader) headers.Authorization = options.authHeader;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: safeMethod,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
      });
      const text = await response.text();
      if (!response.ok) {
        const error = new SupplierApiError(`Supplier API responded ${response.status}.`, {
          status: response.status,
          attempts: attempt,
          providerCode: options.providerCode ?? null,
        });
        lastError = error;
        const delay = retryDelayMs(attempt, retryAfterSeconds(response.headers));
        if (attempt < attempts && error.retryable) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        throw error;
      }
      return { status: response.status, headers: response.headers, data: parseJsonSafe(text) as T };
    } catch (error) {
      if (error instanceof SupplierApiError) {
        if (attempt >= attempts) throw error;
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt, null)));
        continue;
      }
      if (error instanceof DOMException && error.name === 'AbortError') {
        const timeout = new SupplierTimeoutError(options.providerCode ?? null);
        lastError = timeout;
        if (attempt >= attempts) throw timeout;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt, null)));
        continue;
      }
      const wrapped = new SupplierApiError('Supplier request failed.', {
        status: 0,
        retryable: false,
        providerCode: options.providerCode ?? null,
      });
      lastError = wrapped;
      if (attempt >= attempts) throw wrapped;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new SupplierApiError('Supplier request failed.', { providerCode: options.providerCode ?? null });
}

/** Read a JSON body without trusting its schema. */
export function readJsonBody(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new SupplierValidationError('Supplier returned an invalid payload.');
  return value;
}
