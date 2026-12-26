import { createHash } from 'node:crypto';
import { SupplierApiError, SupplierValidationError } from '../errors';
import type {
  SupplierCapabilities,
  SupplierConnectionSettings,
  SupplierInventory,
  SupplierOrder,
  SupplierOrderInput,
  SupplierProduct,
} from '../types';
import { BaseSupplierAdapter, stringSetting } from './base';

const ALIEXPRESS_API = 'https://api-sg.aliexpress.com/sync';

const CAPABILITIES: SupplierCapabilities = {
  catalogImport: true, productSync: true, inventorySync: true, orderSubmission: true,
  orderTracking: true, orderCancellation: false, webhooks: false,
};

const STATUS_MAP: Record<string, SupplierOrder['status']> = {
  pending: 'processing', 'WAIT_BUYER_ACCEPT_ORDER': 'accepted', 'WAIT_SELLER_SEND_GOODS': 'processing',
  'WAIT_BUYER_RECEIVE_GOODS': 'shipped', 'ORDER_FINISH': 'delivered', 'ORDER_CANCEL': 'cancelled',
  'FUND_SUCCESS': 'delivered',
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
  for (const key of ['data', 'result', 'list', 'items', 'products', 'aeopOrderList']) {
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
    .map((item) => (typeof item === 'string' ? item : isRecord(item) ? (typeof item.url === 'string' ? item.url : '') : ''))
    .filter((item) => item.startsWith('https://'))
    .slice(0, 30);
}

export class AliExpressAdapter extends BaseSupplierAdapter {
  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'aliexpress',
      displayName: 'AliExpress Dropshipping',
      supplierType: 'dropshipping',
      capabilities: CAPABILITIES,
      requiredCredentials: [
        { key: 'appKey', label: 'AliExpress app key', required: true },
        { key: 'appSecret', label: 'AliExpress app secret', required: true },
        { key: 'accessToken', label: 'AliExpress access token', required: true },
      ],
      defaultBaseUrl: ALIEXPRESS_API,
      settings,
    });
  }

  private signedQuery(method: string, params: Record<string, string | number>): Record<string, string> {
    const appKey = this.requireCredential('appKey');
    const appSecret = this.requireCredential('appSecret');
    const accessToken = this.requireCredential('accessToken');
    const all: Record<string, string> = {
      app_key: appKey,
      method,
      access_token: accessToken,
      timestamp: String(Date.now()),
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    };
    const signBase = `${appSecret}${Object.keys(all).sort().map((key) => `${key}${all[key]}`).join('')}${appSecret}`;
    const sign = createHash('md5').update(signBase, 'utf8').digest('hex').toUpperCase();
    return { ...all, sign };
  }

  private async call<T>(method: string, params: Record<string, string | number> = {}): Promise<T> {
    return this.request<T>('GET', '', {
      query: this.signedQuery(method, params),
      maxAttempts: 2,
    });
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    this.assertConnected();
    const method = stringSetting(this.settings, 'method_product', 'aliexpress.ds.product.get');
    await this.call(method, { product_id: '1' });
    return { ok: true, message: 'AliExpress API signature accepted.' };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const method = stringSetting(this.settings, 'method_product_list', 'aliexpress.ds.product.list');
    const payload = await this.call<unknown>(method, { page: cursor && /^\d+$/.test(cursor) ? cursor : '1', page_size: '50' });
    const list = findList(payload);
    return { products: list.map((item) => this.normalizeProduct(item)), nextCursor: list.length >= 50 ? String(Number(cursor ?? '1') + 1) : null };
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
      const method = stringSetting(this.settings, 'method_product', 'aliexpress.ds.product.get');
      const payload = await this.call<unknown>(method, { product_id: externalProductId });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const variants = Array.isArray(record.aeopAeProductSKUs) ? record.aeopAeProductSKUs
        : Array.isArray(record.skus) ? record.skus : Array.isArray(record.variants) ? record.variants : [];
      return this.normalizeProduct({
        ...record,
        id: first(record, 'product_id', 'id', 'aliexpress_product_id') ?? externalProductId,
        name: first(record, 'product_title', 'title', 'name') ?? '',
        description: first(record, 'product_detail', 'description') ?? '',
        images: imagesFrom(first(record, 'aeopAeProductPropertys', 'images', 'imageList')),
        sku: first(record, 'sku', 'product_code') ?? null,
        variants: variants.map((variant) => {
          const item = isRecord(variant) ? variant : {};
          const options: Record<string, string> = {};
          for (const key of ['sku_code', 'sku_price', 'ipm_sku_stock']) {
            const value = item[key];
            if (value !== undefined && value !== null && value !== '') options[key] = String(value);
          }
          return {
            id: first(item, 'sku_id', 'id', 'sku_code') ?? '',
            name: first(item, 'sku_code', 'title') ?? 'Default',
            sku: first(item, 'sku_code') ?? null,
            currency: first(item, 'currency_code') ?? null,
            price: first(item, 'sku_price', 'price') ?? null,
            options,
            inventoryQuantity: first(item, 'ipm_sku_stock', 'stock') ?? null,
          };
        }),
        costMinor: first(record, 'sku_price', 'price') ?? null,
        currency: first(record, 'currency_code') ?? null,
        availability: first(record, 'product_status') === 'on' ? 'available' : 'unknown',
        externalUpdatedAt: first(record, 'gmt_modified', 'updated_at') ?? null,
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
      const method = stringSetting(this.settings, 'method_inventory', 'aliexpress.ds.product.get');
      const payload = await this.call<unknown>(method, { product_id: externalVariantId });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const quantity = first(record, 'ipm_sku_stock', 'stock', 'inventory');
      return this.normalizeInventory({
        externalVariantId,
        quantity,
        availability: first(record, 'product_status') === 'on' ? 'available' : 'unknown',
        updatedAt: first(record, 'gmt_modified', 'updated_at'),
      });
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
  }

  async createOrder(order: SupplierOrderInput): Promise<SupplierOrder> {
    this.requireCapability('orderSubmission');
    this.assertConnected();
    if (!order.items.length) throw new SupplierValidationError('A supplier order requires at least one item.', 'aliexpress');
    const method = stringSetting(this.settings, 'method_order_create', 'aliexpress.ds.order.create');
    const payload = await this.call<unknown>(method, {
      order: JSON.stringify({
        external_order_id: order.externalOrderReference,
        items: order.items.map((item) => ({ variant_id: item.externalVariantId, quantity: item.quantity, price: item.unitPriceMinor / 100 })),
        shipping_address: order.shippingAddress,
        currency: order.currency,
      }),
    });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
    const id = first(record, 'order_id', 'id', 'aliexpress_order_id');
    if (!id) throw new SupplierValidationError('AliExpress returned an incomplete order response.', 'aliexpress');
    return {
      externalOrderId: String(id),
      status: STATUS_MAP[String(first(record, 'order_status', 'status') ?? '')] ?? 'accepted',
      trackingNumber: null,
      trackingUrl: null,
      providerMetadata: { rawStatus: first(record, 'order_status', 'status') ?? null },
    };
  }

  async getOrder(externalOrderId: string): Promise<SupplierOrder | null> {
    try {
      const method = stringSetting(this.settings, 'method_order_get', 'aliexpress.ds.order.get');
      const payload = await this.call<unknown>(method, { order_id: externalOrderId });
      const result = this.unwrap<unknown>(payload);
      const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
      const rawStatus = first(record, 'order_status', 'status');
      return {
        externalOrderId,
        status: STATUS_MAP[String(rawStatus ?? '')] ?? 'unknown',
        trackingNumber: typeof first(record, 'tracking_number', 'logistics_no') === 'string' ? String(first(record, 'tracking_number', 'logistics_no')) : null,
        trackingUrl: typeof first(record, 'tracking_url', 'logistics_url') === 'string' ? String(first(record, 'tracking_url', 'logistics_url')) : null,
        providerMetadata: { rawStatus: rawStatus ?? null },
      };
    } catch (error) {
      if (error instanceof SupplierApiError && error.status === 404) return null;
      throw error;
    }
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
}

export const aliexpressProvider = {
  providerKey: 'aliexpress',
  displayName: 'AliExpress Dropshipping',
  supplierType: 'dropshipping' as const,
  capabilities: CAPABILITIES,
  create: (settings: SupplierConnectionSettings = {}) => new AliExpressAdapter(settings),
};
