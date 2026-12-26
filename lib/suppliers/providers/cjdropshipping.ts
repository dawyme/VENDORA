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
import { BaseSupplierAdapter, endpointSetting } from './base';

const CJ_API = 'https://developers.cjdropshipping.com/api2.0/v1';

const CAPABILITIES: SupplierCapabilities = {
  catalogImport: true, productSync: true, inventorySync: true, orderSubmission: true, orderTracking: true, orderCancellation: true, webhooks: true,
};

const STATUS_MAP: Record<string, SupplierOrder['status']> = {
  pending: 'processing', 'new': 'accepted', 'processing': 'processing', 'paid': 'accepted',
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

function findList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  for (const key of ['data', 'result', 'list', 'items', 'products']) {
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
    .map((item) => {
      if (typeof item === 'string') return item;
      if (isRecord(item)) return typeof item.imageUrl === 'string' ? item.imageUrl : typeof item.url === 'string' ? item.url : '';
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

export class CJDropshippingAdapter extends BaseSupplierAdapter {
  private token: string | null = null;

  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'cjdropshipping',
      displayName: 'CJdropshipping',
      supplierType: 'dropshipping',
      capabilities: CAPABILITIES,
      requiredCredentials: [
        { key: 'email', label: 'CJ account email', required: true },
        { key: 'apiKey', label: 'CJ API key', required: true },
      ],
      defaultBaseUrl: CJ_API,
      settings,
    });
  }

  async disconnect(): Promise<void> {
    this.token = null;
    await super.disconnect();
  }

  private async accessToken(): Promise<string> {
    this.assertConnected();
    if (this.token) return this.token;
    const payload = await this.request<unknown>('POST', endpointSetting(this.settings, 'token', '/authentication/getAccessToken'), {
      body: { email: this.requireCredential('email'), apiKey: this.requireCredential('apiKey') },
      maxAttempts: 2,
    });
    const token = first(payload, 'accessToken', 'access_token', 'token');
    if (typeof token !== 'string' || !token) throw new SupplierAuthError('CJdropshipping did not return an access token.', 'cjdropshipping');
    this.token = token;
    return token;
  }

  private async authHeader(): Promise<string> {
    return `Bearer ${await this.accessToken()}`;
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    await this.accessToken();
    return { ok: true, message: 'CJdropshipping API authentication verified.' };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const page = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1;
    const payload = await this.request<unknown>('GET', endpointSetting(this.settings, 'products', '/product/list'), {
      query: { page, pageSize: 50 },
      authHeader: await this.authHeader(),
    });
    const list = findList(payload);
    const products = list.map((item) => this.normalizeProduct(item));
    return { products, nextCursor: list.length >= 50 ? String(page + 1) : null };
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
      const payload = await this.request<unknown>('GET', endpointSetting(this.settings, 'product', '/product/details'), {
        query: { pid: externalProductId },
        authHeader: await this.authHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const variants = Array.isArray(record.variants) ? record.variants
        : Array.isArray(record.productVariants) ? record.productVariants
          : Array.isArray(record.skus) ? record.skus : [];
      return this.normalizeProduct({
        ...record,
        id: first(record, 'pid', 'productId', 'id') ?? externalProductId,
        name: first(record, 'productName', 'name', 'title') ?? '',
        description: first(record, 'productDesc', 'description') ?? '',
        images: imagesFrom(first(record, 'productImages', 'images', 'imageUrl')),
        sku: first(record, 'sku') ?? null,
        variants: variants.map((variant) => {
          const item = isRecord(variant) ? variant : {};
          const options: Record<string, string> = {};
          for (const key of ['variantName', 'variantPropertyName', 'skuName', 'color', 'size']) {
            const value = item[key];
            if (typeof value === 'string' && value.trim()) options[key] = value.trim();
          }
          return {
            id: first(item, 'variantId', 'skuId', 'pid', 'id') ?? '',
            name: first(item, 'variantName', 'skuName', 'title') ?? 'Default',
            sku: first(item, 'sku', 'variantSku') ?? null,
            currency: first(item, 'currency') ?? null,
            price: first(item, 'price', 'cost', 'sellPrice') ?? null,
            options,
            inventoryQuantity: first(item, 'stock', 'inventoryQuantity', 'quantity') ?? null,
          };
        }),
        costMinor: first(record, 'price', 'sellPrice', 'cost') ?? null,
        currency: first(record, 'currency') ?? null,
        availability: first(record, 'productStatus', 'status') === 'on' ? 'available' : 'unknown',
        externalUpdatedAt: first(record, 'updateTime', 'updatedAt') ?? null,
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
    try {
      const payload = await this.request<unknown>('GET', endpointSetting(this.settings, 'inventory', '/product/warehouse'), {
        query: { pid: externalVariantId },
        authHeader: await this.authHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const quantity = first(record, 'stock', 'quantity', 'inventory', 'warehouseStock');
      return this.normalizeInventory({
        externalVariantId,
        quantity,
        availability: first(record, 'stockStatus', 'availability') ?? (typeof quantity === 'number' && quantity > 0 ? 'available' : 'unknown'),
        updatedAt: first(record, 'updateTime', 'updatedAt'),
      });
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async createOrder(order: SupplierOrderInput): Promise<SupplierOrder> {
    this.requireCapability('orderSubmission');
    this.assertConnected();
    if (!order.items.length) throw new SupplierValidationError('A supplier order requires at least one item.', 'cjdropshipping');
    const payload = await this.request<unknown>('POST', endpointSetting(this.settings, 'orders', '/order/createOrder'), {
      body: {
        orderNumber: order.externalOrderReference,
        shippingAddress: {
          name: addressValue(order.shippingAddress, 'full_name', 'name'),
          address1: addressValue(order.shippingAddress, 'line1', 'address1'),
          address2: addressValue(order.shippingAddress, 'line2', 'address2'),
          city: addressValue(order.shippingAddress, 'city'),
          state: addressValue(order.shippingAddress, 'region', 'state'),
          country: addressValue(order.shippingAddress, 'country', 'country_code'),
          zip: addressValue(order.shippingAddress, 'postal_code', 'zip'),
          phone: addressValue(order.shippingAddress, 'phone'),
          email: addressValue(order.shippingAddress, 'email'),
        },
        items: order.items.map((item) => ({
          pid: item.externalVariantId,
          quantity: item.quantity,
          price: (item.unitPriceMinor / 100).toFixed(2),
          currency: order.currency,
        })),
      },
      authHeader: await this.authHeader(),
      idempotencyKey: order.idempotencyKey,
      maxAttempts: 2,
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
    const id = first(record, 'orderId', 'order_id', 'id');
    if (!id) throw new SupplierValidationError('CJdropshipping returned an incomplete order response.', 'cjdropshipping');
    return {
      externalOrderId: String(id),
      status: STATUS_MAP[String(first(record, 'orderStatus', 'status') ?? '')] ?? 'accepted',
      trackingNumber: null,
      trackingUrl: null,
      providerMetadata: { rawStatus: first(record, 'orderStatus', 'status') ?? null },
    };
  }

  async getOrder(externalOrderId: string): Promise<SupplierOrder | null> {
    try {
      const payload = await this.request<unknown>('GET', endpointSetting(this.settings, 'order', '/order/getOrder'), {
        query: { orderId: externalOrderId },
        authHeader: await this.authHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const rawStatus = first(record, 'orderStatus', 'status');
      return {
        externalOrderId,
        status: STATUS_MAP[String(rawStatus ?? '')] ?? 'unknown',
        trackingNumber: typeof first(record, 'trackingNumber', 'tracking_number') === 'string' ? String(first(record, 'trackingNumber', 'tracking_number')) : null,
        trackingUrl: typeof first(record, 'trackingUrl', 'tracking_url') === 'string' ? String(first(record, 'trackingUrl', 'tracking_url')) : null,
        providerMetadata: { rawStatus: rawStatus ?? null },
      };
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async cancelOrder(externalOrderId: string): Promise<SupplierOrder> {
    this.requireCapability('orderCancellation');
    const payload = await this.request<unknown>('POST', endpointSetting(this.settings, 'cancel', '/order/cancelOrder'), {
      query: { orderId: externalOrderId },
      authHeader: await this.authHeader(),
      maxAttempts: 2,
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : {};
    return {
      externalOrderId,
      status: 'cancelled',
      trackingNumber: null,
      trackingUrl: null,
      providerMetadata: { cancelled: true, rawStatus: first(record, 'orderStatus', 'status') ?? null },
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
    if (!this.webhookSecret) throw new SupplierAuthError('CJdropshipping webhook secret is not configured.', 'cjdropshipping');
    const rawBody = await request.text();
    const signature = request.headers.get('x-cj-signature') ?? request.headers.get('cj-signature') ?? '';
    const authorization = request.headers.get('authorization') ?? '';
    const signatureOk = signature ? verifyLooseHmacSignature(this.webhookSecret, signature, rawBody, 'sha256') : false;
    const bearerOk = authorization.toLowerCase() === `bearer ${this.webhookSecret}`.toLowerCase();
    if (!signatureOk && !bearerOk) throw new SupplierAuthError('CJdropshipping webhook authentication failed.', 'cjdropshipping');
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      payload = isRecord(parsed) ? parsed : {};
    } catch {
      throw new SupplierValidationError('CJdropshipping webhook payload is not valid JSON.', 'cjdropshipping');
    }
    const eventId = typeof payload.eventId === 'string' && payload.eventId.trim() ? payload.eventId.trim()
      : typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim()
        : typeof payload.type === 'string' ? payload.type : 'cjdropshipping-unknown';
    const eventType = typeof payload.type === 'string' ? payload.type : typeof payload.event === 'string' ? payload.event : 'unknown';
    return { accepted: true, eventId, eventType };
  }
}

export const cjdropshippingProvider = {
  providerKey: 'cjdropshipping',
  displayName: 'CJdropshipping',
  supplierType: 'dropshipping' as const,
  capabilities: CAPABILITIES,
  create: (settings: SupplierConnectionSettings = {}) => new CJDropshippingAdapter(settings),
};
