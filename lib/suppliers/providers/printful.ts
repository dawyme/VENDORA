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

const PRINTFUL_API = 'https://api.printful.com';

const CAPABILITIES: SupplierCapabilities = {
  catalogImport: true,
  productSync: true, inventorySync: true, orderSubmission: true, orderTracking: true, orderCancellation: true, webhooks: true,
};

const STATUS_MAP: Record<string, SupplierOrder['status']> = {
  draft: 'accepted', pending: 'processing', 'on-hold': 'processing', failed: 'failed',
  'in-process': 'processing', submitted: 'processing', shipped: 'shipped',
  delivered: 'delivered', cancelled: 'cancelled',
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function first(value: unknown, ...keys: string[]): unknown {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') return value[key];
  }
  return undefined;
}

function addressValue(address: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = address[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export class PrintfulAdapter extends BaseSupplierAdapter {
  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'printful',
      displayName: 'Printful',
      supplierType: 'print_on_demand',
      capabilities: CAPABILITIES,
      requiredCredentials: [{ key: 'accessToken', label: 'Printful access token', required: true }],
      defaultBaseUrl: PRINTFUL_API,
      settings,
    });
  }

  private authHeader(): string {
    return `Bearer ${this.requireCredential('accessToken')}`;
  }

  private storeIdHeader(): Record<string, string> {
    const storeId = stringSetting(this.settings, 'storeId', '').trim();
    return storeId ? { 'PF-Store-Id': storeId } : {};
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    this.assertConnected();
    await this.request('GET', '/store/products', {
      query: { limit: 1 },
      authHeader: this.authHeader(),
      headers: this.storeIdHeader(),
      maxAttempts: 2,
    });
    return { ok: true, message: 'Printful API connection verified.' };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const page = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1;
    const payload = await this.request<unknown>('GET', '/store/products', {
      query: { limit: 50, offset: (page - 1) * 50 },
      authHeader: this.authHeader(),
      headers: this.storeIdHeader(),
    });
    const result = this.unwrap<unknown>(payload);
    const list: unknown[] = Array.isArray(result)
      ? result
      : isRecord(result) && Array.isArray(result.items) ? result.items as unknown[]
        : [];
    const products = list.map((item) => this.normalizeProduct(item));
    const nextCursor = list.length >= 50 ? String(page + 1) : null;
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
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint('/store/products/{id}', { id: externalProductId }), {
        authHeader: this.authHeader(),
        headers: this.storeIdHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : {};
      const rawVariants = Array.isArray(record.sync_variants) ? record.sync_variants : Array.isArray(record.variants) ? record.variants : [];
      const images: unknown[] = [];
      const pushImage = (value: unknown) => { if (typeof value === 'string' && value.startsWith('https://')) images.push(value); };
      pushImage(first(record, 'image_url', 'thumbnail_url', 'image'));
      for (const variant of rawVariants) {
        if (isRecord(variant)) pushImage(first(variant, 'image_url', 'variant_image', 'image'));
      }
      const variants = rawVariants.map((variant) => {
        const item = isRecord(variant) ? variant : {};
        const options: Record<string, string> = {};
        for (const key of ['size', 'color', 'variant_id']) {
          const value = item[key];
          if (typeof value === 'string' && value.trim()) options[key] = value.trim();
        }
        return {
          id: first(item, 'id', 'variant_id') ?? '',
          name: first(item, 'name', 'title', 'variant_name') ?? 'Default',
          sku: first(item, 'sku') ?? null,
          currency: first(item, 'currency') ?? null,
          price: first(item, 'price', 'retail_price') ?? null,
          options,
        };
      });
      return this.normalizeProduct({
        ...record,
        id: first(record, 'id', 'product_id') ?? externalProductId,
        name: first(record, 'name', 'product_name', 'title') ?? '',
        description: first(record, 'description', 'product_description') ?? '',
        images: images.length ? images : Array.isArray(record.images) ? record.images : [],
        sku: first(record, 'sku') ?? null,
        variants,
        costMinor: first(record, 'retail_price', 'price') ?? null,
        currency: first(record, 'currency') ?? null,
        availability: first(record, 'availability', 'availability_status') ?? 'unknown',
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
    try {
      const payload = await this.request<unknown>('GET', fillEndpoint('/store/variants/{id}', { id: externalVariantId }), {
        authHeader: this.authHeader(),
        headers: this.storeIdHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : {};
      return this.normalizeInventory({
        ...record,
        externalVariantId,
        quantity: first(record, 'quantity', 'stock_level', 'inventory_quantity'),
        availability: first(record, 'availability', 'availability_status', 'in_stock'),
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
    if (!order.items.length) throw new SupplierValidationError('A supplier order requires at least one item.', 'printful');
    if (!/^[A-Z]{3}$/.test(order.currency)) throw new SupplierValidationError('A valid order currency is required.', 'printful');
    const recipient = {
      name: addressValue(order.shippingAddress, 'full_name', 'name', 'recipient_name'),
      address1: addressValue(order.shippingAddress, 'line1', 'address1', 'address_line1'),
      address2: addressValue(order.shippingAddress, 'line2', 'address2', 'address_line2'),
      city: addressValue(order.shippingAddress, 'city'),
      state_code: addressValue(order.shippingAddress, 'region', 'state', 'state_code'),
      country_code: addressValue(order.shippingAddress, 'country', 'country_code'),
      zip: addressValue(order.shippingAddress, 'postal_code', 'zip', 'postcode'),
      phone: addressValue(order.shippingAddress, 'phone'),
      email: addressValue(order.shippingAddress, 'email'),
    };
    if (!recipient.name || !recipient.address1 || !recipient.city || !recipient.country_code) {
      throw new SupplierValidationError('A complete shipping address is required for supplier fulfilment.', 'printful');
    }
    const payload = await this.request<unknown>('POST', '/orders', {
      body: {
        external_id: order.externalOrderReference,
        recipient,
        items: order.items.map((item) => ({
          variant_id: item.externalVariantId,
          quantity: item.quantity,
          price: (item.unitPriceMinor / 100).toFixed(2),
          currency: order.currency,
        })),
      },
      authHeader: this.authHeader(),
      headers: this.storeIdHeader(),
      idempotencyKey: order.idempotencyKey,
      maxAttempts: 2,
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : {};
    const id = first(record, 'id', 'order_id');
    if (!id) throw new SupplierValidationError('Printful returned an incomplete order response.', 'printful');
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
      const payload = await this.request<unknown>('GET', fillEndpoint('/orders/{id}', { id: externalOrderId }), {
        authHeader: this.authHeader(),
        headers: this.storeIdHeader(),
      });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : {};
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
    const payload = await this.request<unknown>('DELETE', fillEndpoint('/orders/{id}', { id: externalOrderId }), {
      authHeader: this.authHeader(),
      headers: this.storeIdHeader(),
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
    if (!this.webhookSecret) throw new SupplierAuthError('Printful webhook secret is not configured.', 'printful');
    const rawBody = await request.text();
    const signature = request.headers.get('x-pf-webhook-signature') ?? request.headers.get('x-printful-signature') ?? '';
    if (!verifyLooseHmacSignature(this.webhookSecret, signature, rawBody, 'sha256')) {
      throw new SupplierAuthError('Printful webhook signature verification failed.', 'printful');
    }
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      payload = isRecord(parsed) ? parsed : {};
    } catch {
      throw new SupplierValidationError('Printful webhook payload is not valid JSON.', 'printful');
    }
    const eventId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : typeof payload.type === 'string' ? payload.type : 'printful-unknown';
    const eventType = typeof payload.type === 'string' ? payload.type : 'unknown';
    return { accepted: true, eventId, eventType };
  }
}

export const printfulProvider = {
  providerKey: 'printful',
  displayName: 'Printful',
  supplierType: 'print_on_demand' as const,
  capabilities: CAPABILITIES,
  create: (settings: SupplierConnectionSettings = {}) => new PrintfulAdapter(settings),
};


