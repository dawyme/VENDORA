import { SupplierApiError, SupplierAuthError, SupplierValidationError } from '../errors';
import { verifyLooseHmacSignature } from '../security';
import type {
  SupplierCapabilities,
  SupplierConnectionSettings,
  SupplierInventory,
  SupplierOrder,
  SupplierOrderInput,
  SupplierProduct,
} from '../types';
import { BaseSupplierAdapter, fillEndpoint, stringSetting } from './base';

const PRINTIFY_API = 'https://api.printify.com/v1';

const CAPABILITIES: SupplierCapabilities = {
  catalogImport: true,
  productSync: true,
  // Printify does not publish a public variant stock endpoint.
  inventorySync: false,
  orderSubmission: true, orderTracking: true, orderCancellation: true, webhooks: true,
};

const STATUS_MAP: Record<string, SupplierOrder['status']> = {
  pending: 'processing', 'in-process': 'processing', 'on-hold': 'processing',
  shipped: 'shipped', delivered: 'delivered', cancelled: 'cancelled', failed: 'failed',
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function first(value: unknown, ...keys: string[]): unknown {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') return value[key];
  }
  return undefined;
}

function imagesFrom(value: unknown): string[] {
  if (typeof value === 'string' && value.startsWith('https://')) return [value];
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return item;
      if (isRecord(item)) return typeof item.src === 'string' ? item.src : typeof item.url === 'string' ? item.url : '';
      return '';
    })
    .filter((item) => item.startsWith('https://'))
    .slice(0, 30);
}

function addressValue(address: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = address[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export class PrintifyAdapter extends BaseSupplierAdapter {
  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'printify',
      displayName: 'Printify',
      supplierType: 'print_on_demand',
      capabilities: CAPABILITIES,
      requiredCredentials: [{ key: 'accessToken', label: 'Printify bearer token', required: true }],
      defaultBaseUrl: PRINTIFY_API,
      settings,
    });
  }

  private authHeader(): string {
    return `Bearer ${this.requireCredential('accessToken')}`;
  }

  private async shopId(): Promise<string> {
    const configured = stringSetting(this.settings, 'shopId', '').trim();
    if (configured) return configured;
    const payload = await this.request<unknown>('GET', '/shops.json', { authHeader: this.authHeader(), maxAttempts: 2 });
    const shops = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.data) ? payload.data : [];
    const firstShop = shops.find((item) => isRecord(item) && (item.id !== undefined || item.shop_id !== undefined));
    const id = firstShop ? first(firstShop, 'id', 'shop_id') : null;
    if (!id) throw new SupplierValidationError('Printify did not return a shop for this token.', 'printify');
    return String(id);
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    this.assertConnected();
    const shops = await this.shopId();
    return { ok: true, message: `Printify API connection verified for shop ${shops}.` };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const shop = await this.shopId();
    const page = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1;
    const payload = await this.request<unknown>('GET', fillEndpoint('/shops/{shop}/products.json', { shop }), {
      query: { page, limit: 100 },
      authHeader: this.authHeader(),
    });
    const list: unknown[] = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.data) ? payload.data : [];
    const meta = isRecord(payload) && isRecord(payload.meta) ? payload.meta : isRecord(payload) ? payload : {};
    const currentPage = typeof meta.current_page === 'number' ? meta.current_page : page;
    const lastPage = typeof meta.last_page === 'number' ? meta.last_page : typeof meta.total_pages === 'number' ? meta.total_pages : null;
    const products = list.map((item) => this.normalizeProduct(item));
    const nextCursor = lastPage === null ? (list.length >= 100 ? String(page + 1) : null) : currentPage < lastPage ? String(currentPage + 1) : null;
    return { products, nextCursor };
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
    const shop = await this.shopId();
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint('/shops/{shop}/products/{id}.json', { shop, id: externalProductId }), {
        authHeader: this.authHeader(),
      });
      const record = isRecord(payload) ? payload : {};
      const variants = Array.isArray(record.variants) ? record.variants : [];
      return this.normalizeProduct({
        ...record,
        id: first(record, 'id', 'product_id') ?? externalProductId,
        name: first(record, 'title', 'name') ?? '',
        description: first(record, 'description') ?? '',
        images: imagesFrom(record.images),
        sku: first(record, 'sku') ?? null,
        variants: variants.map((variant) => {
          const item = isRecord(variant) ? variant : {};
          const options: Record<string, string> = {};
          if (Array.isArray(item.options)) {
            for (const option of item.options.slice(0, 30)) {
              if (isRecord(option) && typeof option.name === 'string' && typeof option.value === 'string') options[option.name] = option.value;
            }
          }
          return {
            id: first(item, 'id', 'variant_id') ?? '',
            name: first(item, 'title', 'name') ?? 'Default',
            sku: first(item, 'sku') ?? null,
            currency: first(item, 'currency') ?? null,
            price: first(item, 'price', 'cost') ?? null,
            options,
          };
        }),
        costMinor: first(record, 'price', 'cost') ?? null,
        currency: first(record, 'currency') ?? null,
        availability: first(record, 'is_enabled') === false ? 'unavailable' : 'available',
        externalUpdatedAt: first(record, 'updated_at', 'updatedAt') ?? null,
      });
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async syncInventory(): Promise<SupplierInventory[]> {
    this.requireCapability('inventorySync');
    return [];
  }

  async getInventory(): Promise<SupplierInventory | null> {
    this.requireCapability('inventorySync');
    return null;
  }

  async createOrder(order: SupplierOrderInput): Promise<SupplierOrder> {
    this.requireCapability('orderSubmission');
    this.assertConnected();
    const shop = await this.shopId();
    if (!order.items.length) throw new SupplierValidationError('A supplier order requires at least one item.', 'printify');
    const addressTo = {
      first_name: addressValue(order.shippingAddress, 'first_name', 'full_name', 'name'),
      last_name: addressValue(order.shippingAddress, 'last_name'),
      address1: addressValue(order.shippingAddress, 'line1', 'address1', 'address_line1'),
      address2: addressValue(order.shippingAddress, 'line2', 'address2', 'address_line2'),
      city: addressValue(order.shippingAddress, 'city'),
      state: addressValue(order.shippingAddress, 'region', 'state'),
      zip: addressValue(order.shippingAddress, 'postal_code', 'zip', 'postcode'),
      country: addressValue(order.shippingAddress, 'country', 'country_code'),
      phone: addressValue(order.shippingAddress, 'phone'),
      email: addressValue(order.shippingAddress, 'email'),
    };
    const payload = await this.request<unknown>('POST', fillEndpoint('/shops/{shop}/orders.json', { shop }), {
      body: {
        external_id: order.externalOrderReference,
        line_items: order.items.map((item) => ({ external_variant_id: item.externalVariantId, quantity: item.quantity })),
        address_to: addressTo,
        shipping_method: 1,
      },
      authHeader: this.authHeader(),
      idempotencyKey: order.idempotencyKey,
      maxAttempts: 2,
    });
    const record = isRecord(payload) ? payload : {};
    const id = first(record, 'id', 'order_id');
    if (!id) throw new SupplierValidationError('Printify returned an incomplete order response.', 'printify');
    return {
      externalOrderId: String(id),
      status: STATUS_MAP[String(first(record, 'status') ?? '')] ?? 'accepted',
      trackingNumber: typeof first(record, 'tracking_number') === 'string' ? String(first(record, 'tracking_number')) : null,
      trackingUrl: typeof first(record, 'tracking_url') === 'string' ? String(first(record, 'tracking_url')) : null,
      providerMetadata: { shopId: shop, rawStatus: first(record, 'status') ?? null },
    };
  }

  async getOrder(externalOrderId: string): Promise<SupplierOrder | null> {
    const shop = await this.shopId();
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint('/shops/{shop}/orders/{id}.json', { shop, id: externalOrderId }), {
        authHeader: this.authHeader(),
      });
      const record = isRecord(payload) ? payload : {};
      const rawStatus = first(record, 'status');
      return {
        externalOrderId,
        status: STATUS_MAP[String(rawStatus ?? '')] ?? 'unknown',
        trackingNumber: typeof first(record, 'tracking_number') === 'string' ? String(first(record, 'tracking_number')) : null,
        trackingUrl: typeof first(record, 'tracking_url') === 'string' ? String(first(record, 'tracking_url')) : null,
        providerMetadata: { shopId: shop, rawStatus: rawStatus ?? null },
      };
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async cancelOrder(externalOrderId: string): Promise<SupplierOrder> {
    this.requireCapability('orderCancellation');
    const shop = await this.shopId();
    const payload = await this.request<unknown>('POST', fillEndpoint('/shops/{shop}/orders/{id}/cancel.json', { shop, id: externalOrderId }), {
      authHeader: this.authHeader(),
      maxAttempts: 2,
    });
    const record = isRecord(payload) ? payload : {};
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
    if (!this.webhookSecret) throw new SupplierAuthError('Printify webhook secret is not configured.', 'printify');
    const rawBody = await request.text();
    const signature = request.headers.get('x-printify-signature') ?? request.headers.get('x-printify-webhook-signature') ?? '';
    const authorization = request.headers.get('authorization') ?? '';
    const signatureOk = signature ? verifyLooseHmacSignature(this.webhookSecret, signature, rawBody, 'sha256') : false;
    const bearerOk = authorization.toLowerCase() === `bearer ${this.webhookSecret}`.toLowerCase();
    if (!signatureOk && !bearerOk) throw new SupplierAuthError('Printify webhook authentication failed.', 'printify');
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      payload = isRecord(parsed) ? parsed : {};
    } catch {
      throw new SupplierValidationError('Printify webhook payload is not valid JSON.', 'printify');
    }
    const eventId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim()
      : typeof payload.event_id === 'string' && payload.event_id.trim() ? payload.event_id.trim()
        : typeof payload.type === 'string' ? payload.type : 'printify-unknown';
    const eventType = typeof payload.type === 'string' ? payload.type : typeof payload.event === 'string' ? payload.event : 'unknown';
    return { accepted: true, eventId, eventType };
  }
}

export const printifyProvider = {
  providerKey: 'printify',
  displayName: 'Printify',
  supplierType: 'print_on_demand' as const,
  capabilities: CAPABILITIES,
  create: (settings: SupplierConnectionSettings = {}) => new PrintifyAdapter(settings),
};
