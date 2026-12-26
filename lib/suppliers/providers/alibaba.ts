import { createHash } from 'node:crypto';
import { SupplierCapabilityError } from '../errors';
import type {
  SupplierCapabilities,
  SupplierConnectionSettings,
  SupplierInventory,
  SupplierOrder,
  SupplierProduct,
} from '../types';
import { BaseSupplierAdapter, stringSetting } from './base';

const ALIBABA_API = 'https://open.alibaba.com/api';

const CAPABILITIES: SupplierCapabilities = {
  catalogImport: true, productSync: true,
  inventorySync: false, orderSubmission: false, orderTracking: false, orderCancellation: false, webhooks: false,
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

/**
 * Alibaba.com wholesale foundation. Product reads are implemented; order
 * operations are intentionally unsupported until an approved partnership
 * account and API scopes exist. The adapter never claims a live Alibaba order.
 */
export class AlibabaAdapter extends BaseSupplierAdapter {
  constructor(settings: SupplierConnectionSettings = {}) {
    super({
      providerKey: 'alibaba',
      displayName: 'Alibaba.com',
      supplierType: 'wholesale',
      capabilities: CAPABILITIES,
      requiredCredentials: [
        { key: 'appKey', label: 'Alibaba app key', required: true },
        { key: 'appSecret', label: 'Alibaba app secret', required: true },
        { key: 'accessToken', label: 'Alibaba access token', required: false },
      ],
      defaultBaseUrl: ALIBABA_API,
      settings,
    });
  }

  private signedQuery(method: string, params: Record<string, string | number>): Record<string, string> {
    const appKey = this.requireCredential('appKey');
    const appSecret = this.requireCredential('appSecret');
    const all: Record<string, string> = {
      app_key: appKey,
      method,
      timestamp: String(Date.now()),
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    };
    const accessToken = this.credentials.accessToken?.trim();
    if (accessToken) all.access_token = accessToken;
    const signBase = `${appSecret}${Object.keys(all).sort().map((key) => `${key}${all[key]}`).join('')}${appSecret}`;
    return { ...all, sign: createHash('md5').update(signBase, 'utf8').digest('hex').toUpperCase() };
  }

  private async call<T>(method: string, params: Record<string, string | number> = {}): Promise<T> {
    return this.request<T>('GET', '', { query: this.signedQuery(method, params), maxAttempts: 2 });
  }

  async testConnection(): Promise<{ ok: boolean; message?: string }> {
    this.assertConnected();
    const method = stringSetting(this.settings, 'method_product', 'alibaba.product.get');
    await this.call(method, { product_id: '1' });
    return { ok: true, message: 'Alibaba API signature accepted.' };
  }

  async importCatalog(cursor: string | null = null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }> {
    this.requireCapability('catalogImport');
    const method = stringSetting(this.settings, 'method_product_list', 'alibaba.product.list');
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
    const method = stringSetting(this.settings, 'method_product', 'alibaba.product.get');
    const payload = await this.call<unknown>(method, { product_id: externalProductId });
    const result = this.unwrap<unknown>(payload);
    const record = isRecord(result) ? result : isRecord(payload) ? payload : {};
    return this.normalizeProduct({
      ...record,
      id: first(record, 'product_id', 'id') ?? externalProductId,
      name: first(record, 'product_title', 'title', 'name') ?? '',
      description: first(record, 'product_detail', 'description') ?? '',
      images: Array.isArray(first(record, 'images', 'imageList')) ? first(record, 'images', 'imageList') : [],
      sku: first(record, 'sku', 'product_code') ?? null,
      variants: Array.isArray(record.skus) ? record.skus : [],
      costMinor: first(record, 'price', 'sku_price') ?? null,
      currency: first(record, 'currency_code') ?? null,
      availability: 'unknown',
      externalUpdatedAt: first(record, 'gmt_modified', 'updated_at') ?? null,
    });
  }

  async syncInventory(): Promise<SupplierInventory[]> {
    throw new SupplierCapabilityError('Alibaba.com inventory synchronization is not supported without an approved partnership account.', 'alibaba');
  }

  async getInventory(): Promise<SupplierInventory | null> {
    throw new SupplierCapabilityError('Alibaba.com inventory synchronization is not supported without an approved partnership account.', 'alibaba');
  }

  async createOrder(): Promise<SupplierOrder> {
    throw new SupplierCapabilityError('Alibaba.com order submission is not supported without an approved partnership account.', 'alibaba');
  }

  async getOrder(): Promise<SupplierOrder | null> {
    throw new SupplierCapabilityError('Alibaba.com order tracking is not supported without an approved partnership account.', 'alibaba');
  }
}

export const alibabaProvider = {
  providerKey: 'alibaba',
  displayName: 'Alibaba.com',
  supplierType: 'wholesale' as const,
  capabilities: CAPABILITIES,
  create: (settings: SupplierConnectionSettings = {}) => new AlibabaAdapter(settings),
};

