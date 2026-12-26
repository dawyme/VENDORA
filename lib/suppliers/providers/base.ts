import { requestSupplierApi, validatePublicSupplierUrl, type SupplierHttpMethod } from '../http';
import { SupplierAuthError, SupplierCapabilityError } from '../errors';
import { validateSupplierInventory, validateSupplierProduct } from '../normalization';
import type {
  Availability,
  SupplierAdapter,
  SupplierCapabilities,
  SupplierConnectionCredentials,
  SupplierConnectionSettings,
  SupplierInventory,
  SupplierProduct,
  SupplierType,
} from '../types';

export interface RequiredCredential {
  key: string;
  label: string;
  required: boolean;
}

export interface BaseAdapterOptions {
  providerKey: string;
  displayName: string;
  supplierType: SupplierType;
  capabilities: SupplierCapabilities;
  requiredCredentials: RequiredCredential[];
  defaultBaseUrl: string;
  settings?: SupplierConnectionSettings;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function stringSetting(settings: SupplierConnectionSettings, key: string, fallback = ''): string {
  const value = settings[key];
  return typeof value === 'string' ? value : fallback;
}

export function booleanSetting(settings: SupplierConnectionSettings, key: string, fallback = false): boolean {
  const value = settings[key];
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export function intSetting(settings: SupplierConnectionSettings, key: string, fallback: number | null = null): number | null {
  const value = settings[key];
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : fallback;
  }
  return fallback;
}

/** Read an endpoint path from settings: `endpoints.<name>` or `endpoint_<name>`. */
export function endpointSetting(settings: SupplierConnectionSettings, name: string, fallback: string): string {
  const group = settings.endpoints;
  if (isRecord(group)) {
    const value = group[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const flat = settings[`endpoint_${name}`];
  return typeof flat === 'string' && flat.trim() ? flat.trim() : fallback;
}

export function fillEndpoint(path: string, params: Record<string, string | number>): string {
  let filled = path;
  for (const [key, value] of Object.entries(params)) {
    filled = filled.replaceAll(`{${key}}`, encodeURIComponent(String(value)));
  }
  return filled;
}

export function parsePriceToMinor(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value * 100);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value.replace(/[^0-9.\-]/g, ''));
    if (Number.isFinite(numeric)) return Math.round(numeric * 100);
  }
  return null;
}

export function availabilityFrom(value: unknown): Availability {
  return value === 'available' || value === 'unavailable' ? value : 'unknown';
}

/**
 * Shared server-only adapter base. Subclasses implement provider-specific
 * endpoint mapping; the base owns credential handling, HTTP safety and
 * boundary validation.
 */
export abstract class BaseSupplierAdapter implements SupplierAdapter {
  readonly providerKey: string;
  readonly displayName: string;
  readonly supplierType: SupplierType;
  readonly capabilities: SupplierCapabilities;
  protected readonly settings: SupplierConnectionSettings;
  protected readonly requiredCredentials: RequiredCredential[];
  protected readonly defaultBaseUrl: string;
  protected credentials: SupplierConnectionCredentials = {};
  protected webhookSecret: string | null = null;
  protected connected = false;

  protected constructor(options: BaseAdapterOptions & { settings?: SupplierConnectionSettings }) {
    this.providerKey = options.providerKey;
    this.displayName = options.displayName;
    this.supplierType = options.supplierType;
    this.capabilities = options.capabilities;
    this.settings = { ...options.settings };
    this.requiredCredentials = options.requiredCredentials;
    this.defaultBaseUrl = options.defaultBaseUrl;
  }

  async connect(credentials: SupplierConnectionCredentials): Promise<void> {
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) throw new SupplierAuthError('Supplier credentials are invalid.', this.providerKey);
    const missing = this.requiredCredentials
      .filter((field) => field.required)
      .filter((field) => !String(credentials[field.key] ?? '').trim())
      .map((field) => field.label);
    if (missing.length) throw new SupplierAuthError(`Missing supplier credential: ${missing.join(', ')}.`, this.providerKey);
    this.credentials = Object.fromEntries(Object.entries(credentials).map(([key, value]) => [key, String(value)]));
    this.webhookSecret = typeof this.settings.webhookSecret === 'string' ? this.settings.webhookSecret : null;
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.credentials = {};
    this.webhookSecret = null;
    this.connected = false;
  }

  protected assertConnected(): void {
    if (!this.connected) throw new SupplierAuthError('Supplier connection is not established.', this.providerKey);
  }

  protected requireCredential(key: string): string {
    const value = this.credentials[key]?.trim();
    if (!value) throw new SupplierAuthError(`Supplier credential ${key} is not configured.`, this.providerKey);
    return value;
  }

  protected requireCapability(capability: keyof SupplierCapabilities): void {
    if (!this.capabilities[capability]) {
      throw new SupplierCapabilityError(`${this.displayName} does not support this operation for this connection.`, this.providerKey);
    }
  }

  protected baseUrl(): string {
    const configured = stringSetting(this.settings, 'baseUrl', '').trim();
    const base = configured || this.defaultBaseUrl;
    // HTTPS-only public hosts: merchant-configured URLs cannot point at
    // loopback, private, link-local or otherwise non-public addresses.
    return validatePublicSupplierUrl(base, this.providerKey).toString().replace(/\/+$/, '');
  }

  protected headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      'User-Agent': 'VENDORA-Supplier-Adapter/1.0',
      'X-VENDORA-Provider': this.providerKey,
      ...extra,
    };
  }

  protected async request<T>(
    method: SupplierHttpMethod,
    path: string,
    init: {
      query?: Record<string, string | number | boolean | null | undefined>;
      body?: unknown;
      headers?: Record<string, string>;
      authHeader?: string;
      timeoutMs?: number;
      maxAttempts?: number;
      idempotencyKey?: string;
    } = {},
  ): Promise<T> {
    return requestSupplierApi<T>({
      method,
      baseUrl: this.baseUrl(),
      path,
      query: init.query,
      body: init.body,
      headers: this.headers(init.headers),
      authHeader: init.authHeader,
      timeoutMs: init.timeoutMs,
      maxAttempts: init.maxAttempts,
      idempotencyKey: init.idempotencyKey,
      providerCode: this.providerKey,
    }).then((response) => response.data);
  }

  protected unwrap<T>(payload: unknown): T {
    if (isRecord(payload) && 'result' in payload) return payload.result as T;
    if (isRecord(payload) && 'data' in payload) return payload.data as T;
    return payload as T;
  }

  protected normalizeProduct(raw: unknown, externalProductId?: string): SupplierProduct {
    const record = isRecord(raw) ? raw : {};
    const id = externalProductId ?? (record.id !== undefined ? String(record.id) : record.product_id !== undefined ? String(record.product_id) : '');
    return validateSupplierProduct({
      providerKey: this.providerKey,
      externalProductId: id,
      name: record.name ?? record.title ?? '',
      description: record.description ?? record.desc ?? '',
      images: record.images ?? record.image ?? record.image_url ?? record.thumbnail_url ?? [],
      sku: record.sku ?? null,
      variants: record.variants ?? record.sync_variants ?? [],
      costMinor: record.costMinor ?? record.price ?? null,
      currency: record.currency ?? null,
      availability: record.availability ?? record.availability_status ?? 'unknown',
      shippingInformation: record.shipping ?? record.shippingInformation ?? {},
      providerMetadata: record.providerMetadata ?? record,
      externalUpdatedAt: record.externalUpdatedAt ?? record.updated_at ?? null,
    }, this.providerKey);
  }

  protected normalizeInventory(raw: unknown, externalVariantId?: string): SupplierInventory {
    const record = isRecord(raw) ? raw : {};
    return validateSupplierInventory({
      externalVariantId: externalVariantId ?? (record.externalVariantId ?? record.variant_id ?? record.id ?? ''),
      quantity: record.quantity ?? record.stock ?? record.inventoryQuantity ?? null,
      availability: record.availability ?? record.availability_status ?? 'unknown',
      updatedAt: record.updatedAt ?? record.updated_at ?? null,
    });
  }

  abstract testConnection(): Promise<{ ok: boolean; message?: string }>;
  abstract importCatalog(cursor?: string | null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }>;
  abstract syncProducts(externalProductIds?: string[]): Promise<SupplierProduct[]>;
  abstract syncInventory(externalVariantIds?: string[]): Promise<SupplierInventory[]>;
  abstract getProduct(externalProductId: string): Promise<SupplierProduct | null>;
  abstract getInventory(externalVariantId: string): Promise<SupplierInventory | null>;
  abstract createOrder(order: import('../types').SupplierOrderInput): Promise<import('../types').SupplierOrder>;
  abstract getOrder(externalOrderId: string): Promise<import('../types').SupplierOrder | null>;
}
