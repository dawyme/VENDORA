/** Internal, provider-independent supplier contract. Provider implementations stay server-only. */
export type SupplierType = 'print_on_demand' | 'wholesale' | 'dropshipping' | 'manufacturer' | 'regional' | 'custom';
export type Availability = 'available' | 'unavailable' | 'unknown';

/**
 * Honest integration states. `live_and_verified` is never inferred from the presence
 * of an adapter; it requires a verified live credential and a real successful call.
 */
export type SupplierIntegrationStatus =
  | 'live_and_verified'
  | 'adapter_implemented'
  | 'sandbox_tested'
  | 'foundation'
  | 'partnership_required'
  | 'unsupported';

export interface SupplierCapabilities {
  catalogImport: boolean;
  productSync: boolean;
  inventorySync: boolean;
  orderSubmission: boolean;
  orderTracking: boolean;
  orderCancellation: boolean;
  webhooks: boolean;
}

export interface SupplierVariant {
  externalVariantId: string;
  sku: string | null;
  name: string;
  options: Record<string, string>;
  costMinor: number | null;
  currency: string | null;
  inventoryQuantity: number | null;
  availability: Availability;
  metadata: Record<string, unknown>;
}

export interface SupplierProduct {
  providerKey: string;
  externalProductId: string;
  name: string;
  description: string;
  images: string[];
  sku: string | null;
  variants: SupplierVariant[];
  costMinor: number | null;
  currency: string | null;
  availability: Availability;
  shippingInformation: Record<string, unknown>;
  providerMetadata: Record<string, unknown>;
  externalUpdatedAt: string | null;
}

export interface SupplierInventory {
  externalVariantId: string;
  quantity: number | null;
  availability: Availability;
  updatedAt: string | null;
}

export interface SupplierOrderInput {
  idempotencyKey: string;
  externalOrderReference: string;
  currency: string;
  items: Array<{ externalVariantId: string; quantity: number; unitPriceMinor: number }>;
  shippingAddress: Record<string, string>;
}
export interface SupplierOrder {
  externalOrderId: string;
  status: 'accepted' | 'processing' | 'shipped' | 'delivered' | 'cancelled' | 'failed' | 'unknown';
  trackingNumber: string | null;
  trackingUrl: string | null;
  providerMetadata: Record<string, unknown>;
}
export interface SupplierConnectionCredentials { [key: string]: string }
export interface SupplierConnectionSettings { [key: string]: string | number | boolean | null }

export interface SupplierWebhookEvent {
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

export interface SupplierAdapter {
  readonly providerKey: string;
  readonly displayName: string;
  readonly supplierType: SupplierType;
  readonly capabilities: Readonly<SupplierCapabilities>;
  connect(credentials: SupplierConnectionCredentials): Promise<void>;
  testConnection(): Promise<{ ok: boolean; message?: string }>;
  disconnect(): Promise<void>;
  importCatalog(cursor?: string | null): Promise<{ products: SupplierProduct[]; nextCursor: string | null }>;
  syncProducts(externalProductIds?: string[]): Promise<SupplierProduct[]>;
  syncInventory(externalVariantIds?: string[]): Promise<SupplierInventory[]>;
  getProduct(externalProductId: string): Promise<SupplierProduct | null>;
  getInventory(externalVariantId: string): Promise<SupplierInventory | null>;
  createOrder(order: SupplierOrderInput): Promise<SupplierOrder>;
  getOrder(externalOrderId: string): Promise<SupplierOrder | null>;
  cancelOrder?(externalOrderId: string): Promise<SupplierOrder>;
  getShippingInformation?(externalOrderId: string): Promise<Record<string, unknown> | null>;
  handleWebhook?(request: Request): Promise<{ accepted: boolean; eventId: string; eventType?: string }>;
}

export interface SupplierProviderDefinition {
  providerKey: string;
  displayName: string;
  supplierType: SupplierType;
  /**
   * Most providers have fixed capabilities. The custom API adapter derives them
   * from the endpoints a merchant configures, so capabilities may be a function.
   */
  capabilities: SupplierCapabilities | ((settings: SupplierConnectionSettings) => SupplierCapabilities);
  create(settings: SupplierConnectionSettings): SupplierAdapter;
}

export interface PaidOrderForFulfilment {
  id: string;
  organizationId: string;
  paymentStatus: 'pending' | 'paid' | 'refunded' | 'partially_refunded';
  orderStatus: 'pending' | 'confirmed' | 'cancelled' | 'fulfilled';
  paymentVerifiedAt: string | null;
  refundVerifiedAt: string | null;
}

export type SupplierOperation = 'catalog_import' | 'product_sync' | 'inventory_sync' | 'connection_test' | 'order_submit' | 'order_sync' | 'webhook';
