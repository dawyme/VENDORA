import { SupplierApiError, SupplierAuthError, SupplierCapabilityError, SupplierValidationError } from '../errors';
import { validatePublicSupplierUrl } from '../http';
import { verifyLooseHmacSignature } from '../security';
import type {
  SupplierCapabilities,
  SupplierConnectionSettings,
  SupplierInventory,
  SupplierOrder,
  SupplierOrderInput,
  SupplierProduct,
} from '../types';
import { BaseSupplierAdapter, endpointSetting, fillEndpoint, stringSetting } from './base';

const STATUS_MAP: Record<string, SupplierOrder['status']> = {
  pending: 'processing', accepted: 'accepted', processing: 'processing', packed: 'processing',
  shipped: 'shipped', in_transit: 'shipped', delivered: 'delivered', cancelled: 'cancelled', failed: 'failed',
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function first(value: unknown, ...keys: string[]): unknown {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') return value[key];
  }
  return undefined;
}

function findList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  for (const key of ['data', 'result', 'items', 'products', 'records', 'list']) {
    const value = payload[key];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) {
      const nested = findList(value);
      if (nested.length) return nested;
    }
  }
  return [];
}

function imagesFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : isRecord(item) ? (typeof item.url === 'string' ? item.url : typeof item.src === 'string' ? item.src : '') : ''))
    .filter((item) => item.startsWith('https://'))
    .slice(0, 30);
}

function capabilitiesFor(settings: SupplierConnectionSettings): SupplierCapabilities {
  return {
    catalogImport: Boolean(endpointSetting(settings, 'products', '')),
    productSync: Boolean(endpointSetting(settings, 'product', '')),
    inventorySync: Boolean(endpointSetting(settings, 'inventory', '')),
    orderSubmission: Boolean(endpointSetting(settings, 'orders', '')),
    orderTracking: Boolean(endpointSetting(settings, 'order', '') || endpointSetting(settings, 'tracking', '')),
    orderCancellation: Boolean(endpointSetting(settings, 'cancel', '')),
    webhooks: true,
  };
}

/** Generic JSON REST supplier adapter with merchant-configured endpoints. */
export class CustomApiAdapter extends BaseSupplierAdapter {
  readonly capabilities: SupplierCapabilities;

  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'custom_api',
      displayName: 'Custom Supplier API',
      supplierType: 'custom',
      capabilities: capabilitiesFor(settings),
      requiredCredentials: [],
      defaultBaseUrl: '',
      settings,
    });
    this.capabilities = capabilitiesFor(settings);
  }

  protected override baseUrl(): string {
    const configured = stringSetting(this.settings, 'baseUrl', '').trim();
    if (!configured) throw new SupplierValidationError('The custom supplier base URL is not configured.', 'custom_api');
    // Merchant-configured URL: HTTPS public hosts only — private, loopback and
    // link-local addresses (including cloud metadata) are rejected.
    return validatePublicSupplierUrl(configured, 'custom_api').toString().replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    const apiKey = this.credentials.apiKey?.trim();
    const mode = stringSetting(this.settings, 'authType', 'bearer');
    if (!apiKey) return {};
    if (mode === 'bearer') return { Authorization: `Bearer ${apiKey}` };
    if (mode === 'query') return {};
    const headerName = stringSetting(this.settings, 'apiKeyHeader', 'X-API-Key') || 'X-API-Key';
    return { [headerName]: apiKey };
  }

  private authQuery(): Record<string, string> {
    const apiKey = this.credentials.apiKey?.trim();
    if (!apiKey || stringSetting(this.settings, 'authType', 'bearer') !== 'query') return {};
    const param = stringSetting(this.settings, 'apiKeyQueryParam', 'api_key') || 'api_key';
    return { [param]: apiKey };
  }

  private endpoint(name: string, fallback = ''): string {
    const path = endpointSetting(this.settings, name, fallback);
    if (!path) throw new SupplierCapabilityError('The custom supplier endpoint is not configured for this operation.', 'custom_api');
    return path;
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    this.assertConnected();
    const path = this.endpoint('products', '/products');
    await this.request('GET', path, { query: { limit: 1, ...this.authQuery() }, headers: this.authHeaders(), maxAttempts: 2 });
    return { ok: true, message: 'Custom supplier API connection verified.' };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const page = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1;
    const payload = await this.request<unknown>('GET', this.endpoint('products', '/products'), {
      query: { page, limit: 50, ...this.authQuery() },
      headers: this.authHeaders(),
    });
    const list = findList(payload);
    return { products: list.map((item) => this.normalizeProduct(item)), nextCursor: list.length >= 50 ? String(page + 1) : null };
  }

  async syncProducts(externalProductIds: string[] = []): Promise<SupplierProduct[]> {
    this.requireCapability('productSync');
    const products: SupplierProduct[] = [];
    for (const id of externalProductIds.slice(0, 200)) {
      const product = await this.getProduct(id);
      if (product) products.push(product);
    }
    return products;
  }

  async getProduct(externalProductId: string): Promise<SupplierProduct | null> {
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint(this.endpoint('product', '/products/{id}'), { id: externalProductId }), {
        query: this.authQuery(),
        headers: this.authHeaders(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const variants = Array.isArray(record.variants) ? record.variants : [];
      return this.normalizeProduct({
        ...record,
        id: first(record, 'id', 'product_id', 'external_product_id') ?? externalProductId,
        name: first(record, 'name', 'title') ?? '',
        description: first(record, 'description', 'details') ?? '',
        images: imagesFrom(first(record, 'images', 'image_urls')),
        sku: first(record, 'sku') ?? null,
        variants: variants.map((variant) => {
          const item = isRecord(variant) ? variant : {};
          const options: Record<string, string> = {};
          for (const [key, value] of Object.entries(item)) {
            if (['id', 'name', 'title', 'sku', 'price', 'cost', 'currency', 'stock', 'quantity'].includes(key)) continue;
            if (typeof value === 'string' && value.trim()) options[key] = value.trim();
          }
          return {
            id: first(item, 'id', 'variant_id', 'external_variant_id') ?? '',
            name: first(item, 'name', 'title') ?? 'Default',
            sku: first(item, 'sku') ?? null,
            currency: first(item, 'currency') ?? null,
            price: first(item, 'price', 'cost') ?? null,
            options,
            inventoryQuantity: first(item, 'stock', 'quantity', 'inventory') ?? null,
          };
        }),
        costMinor: first(record, 'price', 'cost') ?? null,
        currency: first(record, 'currency') ?? null,
        availability: first(record, 'availability', 'in_stock') === false ? 'unavailable' : 'available',
        externalUpdatedAt: first(record, 'updated_at', 'updatedAt') ?? null,
      });
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async syncInventory(externalVariantIds: string[] = []): Promise<SupplierInventory[]> {
    this.requireCapability('inventorySync');
    const inventory: SupplierInventory[] = [];
    for (const id of externalVariantIds.slice(0, 200)) {
      const item = await this.getInventory(id);
      if (item) inventory.push(item);
    }
    return inventory;
  }

  async getInventory(externalVariantId: string): Promise<SupplierInventory | null> {
    this.requireCapability('inventorySync');
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint(this.endpoint('inventory', '/inventory/{id}'), { id: externalVariantId }), {
        query: this.authQuery(),
        headers: this.authHeaders(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      return this.normalizeInventory({
        externalVariantId,
        quantity: first(record, 'quantity', 'stock', 'inventory'),
        availability: first(record, 'availability', 'in_stock') === false ? 'unavailable' : 'available',
        updatedAt: first(record, 'updated_at', 'updatedAt'),
      });
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async createOrder(order: SupplierOrderInput): Promise<SupplierOrder> {
    this.requireCapability('orderSubmission');
    this.assertConnected();
    if (!order.items.length) throw new SupplierValidationError('A supplier order requires at least one item.', 'custom_api');
    const payload = await this.request<unknown>('POST', this.endpoint('orders', '/orders'), {
      body: {
        external_order_reference: order.externalOrderReference,
        currency: order.currency,
        items: order.items.map((item) => ({ external_variant_id: item.externalVariantId, quantity: item.quantity, unit_price_minor: item.unitPriceMinor })),
        shipping_address: order.shippingAddress,
      },
      query: this.authQuery(),
      headers: this.authHeaders(),
      idempotencyKey: order.idempotencyKey,
      maxAttempts: 2,
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
    const id = first(record, 'id', 'order_id', 'external_order_id');
    if (!id) throw new SupplierValidationError('The custom supplier returned an incomplete order response.', 'custom_api');
    return {
      externalOrderId: String(id),
      status: STATUS_MAP[String(first(record, 'status') ?? '')] ?? 'accepted',
      trackingNumber: typeof first(record, 'tracking_number') === 'string' ? String(first(record, 'tracking_number')) : null,
      trackingUrl: typeof first(record, 'tracking_url') === 'string' ? String(first(record, 'tracking_url')) : null,
      providerMetadata: { rawStatus: first(record, 'status') ?? null },
    };
  }

  async getOrder(externalOrderId: string): Promise<SupplierOrder | null> {
    try {
      const path = this.endpoint('order', '/orders/{id}');
      const payload = await this.request<unknown>('GET', fillEndpoint(path, { id: externalOrderId }), {
        query: this.authQuery(),
        headers: this.authHeaders(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const rawStatus = first(record, 'status');
      return {
        externalOrderId,
        status: STATUS_MAP[String(rawStatus ?? '')] ?? 'unknown',
        trackingNumber: typeof first(record, 'tracking_number') === 'string' ? String(first(record, 'tracking_number')) : null,
        trackingUrl: typeof first(record, 'tracking_url') === 'string' ? String(first(record, 'tracking_url')) : null,
        providerMetadata: { rawStatus: rawStatus ?? null },
      };
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async cancelOrder(externalOrderId: string): Promise<SupplierOrder> {
    this.requireCapability('orderCancellation');
    const payload = await this.request<unknown>('POST', fillEndpoint(this.endpoint('cancel', '/orders/{id}/cancel'), { id: externalOrderId }), {
      query: this.authQuery(),
      headers: this.authHeaders(),
      maxAttempts: 2,
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : {};
    return {
      externalOrderId,
      status: 'cancelled',
      trackingNumber: null,
      trackingUrl: null,
      providerMetadata: { cancelled: true, rawStatus: first(record, 'status') ?? null },
    };
  }

  async getShippingInformation(externalOrderId: string): Promise<Record<string, unknown> | null> {
    const order = await this.getOrder(externalOrderId);
    if (!order) return null;
    return {
      externalOrderId: order.externalOrderId,
      status: order.status,
      trackingNumber: order.trackingNumber,
      trackingUrl: order.trackingUrl,
      providerMetadata: order.providerMetadata,
    };
  }

  async handleWebhook(request: Request): Promise<{ accepted: boolean; eventId: string; eventType?: string }> {
    this.requireCapability('webhooks');
    const secret = this.webhookSecret ?? this.credentials.apiSecret ?? '';
    if (!secret) throw new SupplierAuthError('Custom supplier webhook secret is not configured.', 'custom_api');
    const rawBody = await request.text();
    const signature = request.headers.get('x-webhook-signature') ?? request.headers.get('x-signature') ?? request.headers.get('x-custom-signature') ?? '';
    const authorization = request.headers.get('authorization') ?? '';
    const signatureOk = signature ? verifyLooseHmacSignature(secret, signature, rawBody, 'sha256') : false;
    const bearerOk = authorization.toLowerCase() === `bearer ${secret}`.toLowerCase();
    if (!signatureOk && !bearerOk) throw new SupplierAuthError('Custom supplier webhook authentication failed.', 'custom_api');
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      payload = isRecord(parsed) ? parsed : {};
    } catch {
      throw new SupplierValidationError('Custom supplier webhook payload is not valid JSON.', 'custom_api');
    }
    const eventId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim()
      : typeof payload.event_id === 'string' && payload.event_id.trim() ? payload.event_id.trim()
        : typeof payload.type === 'string' ? payload.type : 'custom-unknown';
    const eventType = typeof payload.type === 'string' ? payload.type : typeof payload.event === 'string' ? payload.event : 'unknown';
    return { accepted: true, eventId, eventType };
  }
}

export const customApiProvider = {
  providerKey: 'custom_api',
  displayName: 'Custom Supplier API',
  supplierType: 'custom' as const,
  capabilities: (settings: SupplierConnectionSettings = {}) => capabilitiesFor(settings),
  create: (settings: SupplierConnectionSettings = {}) => new CustomApiAdapter(settings),
};

export function customApiCapabilities(settings: SupplierConnectionSettings = {}): SupplierCapabilities {
  return capabilitiesFor(settings);
}
