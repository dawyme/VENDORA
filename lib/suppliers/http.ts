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
  if (!/^https:\/\//i.test(options.baseUrl)) {
    throw new SupplierApiError('Supplier base URL must be HTTPS.', { status: 0, safeMessage: 'The supplier connection is not configured with a secure URL.' });
  }
  const url = buildUrl(options);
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
