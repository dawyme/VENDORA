import type { SupplierCapabilities, SupplierIntegrationStatus, SupplierType } from './types';

export interface SupplierCredentialField {
  key: string;
  label: string;
  /** Secret values are encrypted server-side and never returned to the browser. */
  secret: boolean;
  required: boolean;
  help: string;
}

export interface SupplierCatalogEntry {
  providerKey: string;
  displayName: string;
  supplierType: SupplierType;
  integrationStatus: SupplierIntegrationStatus;
  summary: string;
  regions: string[];
  currencies: string[];
  capabilities: SupplierCapabilities;
  /** True when capabilities are derived from merchant-configured endpoints. */
  capabilitiesConfigurable: boolean;
  credentialFields: SupplierCredentialField[];
  apiMode: 'live' | 'sandbox' | 'both';
  docsUrl: string;
  onboarding: string;
  dependencies: string;
  notes: string;
  requiresPartnership: boolean;
}

const ALL_CAPABILITIES: SupplierCapabilities = {
  catalogImport: true, productSync: true, inventorySync: true, orderSubmission: true, orderTracking: true, orderCancellation: true, webhooks: true,
};

const NO_CAPABILITIES: SupplierCapabilities = {
  catalogImport: false, productSync: false, inventorySync: false, orderSubmission: false, orderTracking: false, orderCancellation: false, webhooks: false,
};

export const SUPPLIER_STATUS_LABELS: Record<SupplierIntegrationStatus, string> = {
  live_and_verified: 'Live and verified',
  adapter_implemented: 'Adapter implemented — awaiting live verification',
  sandbox_tested: 'Sandbox tested',
  foundation: 'Foundation — credentials or approval required',
  partnership_required: 'Partnership required',
  unsupported: 'Unsupported',
};

export const supplierProviderCatalog: SupplierCatalogEntry[] = [
  {
    providerKey: 'printful',
    displayName: 'Printful',
    supplierType: 'print_on_demand',
    integrationStatus: 'adapter_implemented',
    summary: 'Print-on-demand fulfilment, catalog, inventory and order submission through the official Printful API.',
    regions: ['US', 'EU', 'GB', 'CA', 'AU', 'MX', 'JP', 'GLOBAL'],
    currencies: ['USD', 'EUR', 'GBP', 'CAD', 'AUD'],
    capabilities: ALL_CAPABILITIES,
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'accessToken', label: 'Printful access token', secret: true, required: true, help: 'Create a Personal Access Token in Printful → Settings → Stores → API.' },
    ],
    apiMode: 'live',
    docsUrl: 'https://developers.printful.com/docs',
    onboarding: 'Generate a Printful personal access token and paste it into the connection form. The token is encrypted before it is stored.',
    dependencies: 'Printful account with API access. Printful does not provide a public sandbox for store catalog reads; live catalog calls are read-only until an order is submitted.',
    notes: 'Adapter endpoints follow the official Printful API. No live credential has been verified in this environment, so the connection is marked adapter-implemented rather than live-and-verified.',
    requiresPartnership: false,
  },
  {
    providerKey: 'printify',
    displayName: 'Printify',
    supplierType: 'print_on_demand',
    integrationStatus: 'adapter_implemented',
    summary: 'Printify catalog import, product sync, order submission and shipment tracking through the official Printify API.',
    regions: ['US', 'CA', 'GB', 'EU', 'AU', 'GLOBAL'],
    currencies: ['USD', 'CAD', 'GBP', 'EUR', 'AUD'],
    capabilities: {
      ...ALL_CAPABILITIES,
      // Printify does not expose a public stock-level endpoint for catalog variants.
      inventorySync: false,
    },
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'accessToken', label: 'Printify bearer token', secret: true, required: true, help: 'Printify → Settings → API → Generate token.' },
      { key: 'shopId', label: 'Shop ID', secret: false, required: false, help: 'Optional. The first shop is used when this is blank.' },
    ],
    apiMode: 'live',
    docsUrl: 'https://developers.printify.com/',
    onboarding: 'Generate a Printify API token and paste it into the connection form. The token is encrypted before storage.',
    dependencies: 'Printify account with a shop. Printify order cancellation is available for orders that have not entered production.',
    notes: 'Printify does not publish a public variant stock endpoint, so inventory synchronization is honestly disabled for this provider. Order tracking and cancellation use official endpoints.',
    requiresPartnership: false,
  },
  {
    providerKey: 'cjdropshipping',
    displayName: 'CJdropshipping',
    supplierType: 'dropshipping',
    integrationStatus: 'adapter_implemented',
    summary: 'CJdropshipping product catalog, warehouse stock, order creation and tracking through the official CJ API.',
    regions: ['US', 'CN', 'EU', 'GB', 'AU', 'GLOBAL'],
    currencies: ['USD', 'EUR', 'GBP', 'CAD', 'AUD'],
    capabilities: ALL_CAPABILITIES,
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'email', label: 'CJ account email', secret: false, required: true, help: 'The email address used for your CJdropshipping account.' },
      { key: 'apiKey', label: 'CJ API key', secret: true, required: true, help: 'CJdropshipping → API → Generate API key.' },
    ],
    apiMode: 'live',
    docsUrl: 'https://developers.cjdropshipping.com/',
    onboarding: 'Enter the CJ account email and API key. The key is encrypted and exchanged for a short-lived access token for each API call.',
    dependencies: 'CJdropshipping account with API access enabled and sufficient balance for order submission.',
    notes: 'Adapter follows the official CJ API v2 authentication and order endpoints. No live account has been verified here, so it is not marked live-and-verified.',
    requiresPartnership: false,
  },
  {
    providerKey: 'aliexpress',
    displayName: 'AliExpress Dropshipping',
    supplierType: 'dropshipping',
    integrationStatus: 'foundation',
    summary: 'AliExpress Dropshipping Center API foundation for product detail, stock, order creation and fulfilment status.',
    regions: ['CN', 'GLOBAL'],
    currencies: ['USD', 'EUR', 'GBP', 'BRL'],
    capabilities: {
      ...NO_CAPABILITIES,
      catalogImport: true,
      productSync: true,
      inventorySync: true,
      orderSubmission: true,
      orderTracking: true,
      webhooks: false,
    },
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'appKey', label: 'AliExpress app key', secret: false, required: true, help: 'From the AliExpress Dropshipping Center developer app.' },
      { key: 'appSecret', label: 'AliExpress app secret', secret: true, required: true, help: 'Kept server-side and encrypted.' },
      { key: 'accessToken', label: 'Access token', secret: true, required: true, help: 'OAuth access token for the approved app.' },
    ],
    apiMode: 'live',
    docsUrl: 'https://developers.aliexpress.com/',
    onboarding: 'Apply for an approved AliExpress Dropshipping developer app, then paste the app key, secret and access token.',
    dependencies: 'Approved AliExpress Dropshipping developer application and merchant authorization. App approval is a manual partnership step.',
    notes: 'The adapter implements the official TOP signature and dropshipping method names. It is a foundation only: no approved app credential exists in this environment, so order submission cannot be exercised end to end.',
    requiresPartnership: true,
  },
  {
    providerKey: 'alibaba',
    displayName: 'Alibaba.com',
    supplierType: 'wholesale',
    integrationStatus: 'partnership_required',
    summary: 'Alibaba.com wholesale product and order foundation. Requires an approved international trade API account.',
    regions: ['CN', 'GLOBAL'],
    currencies: ['USD', 'CNY', 'EUR', 'GBP'],
    capabilities: {
      ...NO_CAPABILITIES,
      catalogImport: true,
      productSync: true,
    },
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'appKey', label: 'Alibaba app key', secret: false, required: true, help: 'From an approved Alibaba.com open-platform app.' },
      { key: 'appSecret', label: 'Alibaba app secret', secret: true, required: true, help: 'Kept server-side and encrypted.' },
      { key: 'accessToken', label: 'Access token', secret: true, required: false, help: 'Optional for account-level product reads.' },
    ],
    apiMode: 'live',
    docsUrl: 'https://open.alibaba.com/',
    onboarding: 'Alibaba.com wholesale API access is granted by partnership application. Provide approved app credentials only after access is granted.',
    dependencies: 'Approved Alibaba.com open-platform account and product/order API scopes.',
    notes: 'Unsupported for order submission in this environment. The adapter exposes product reads and a documented extension point; it never claims a live Alibaba order.',
    requiresPartnership: true,
  },
  {
    providerKey: 'tt_regional',
    displayName: 'Trinidad & Tobago Supplier Network',
    supplierType: 'regional',
    integrationStatus: 'adapter_implemented',
    summary: 'Connect a compatible Trinidad and Tobago supplier API for local catalog, inventory, order and tracking synchronization.',
    regions: ['TT'],
    currencies: ['TTD', 'USD'],
    capabilities: ALL_CAPABILITIES,
    capabilitiesConfigurable: false,
    credentialFields: [
      { key: 'apiKey', label: 'Supplier API key', secret: true, required: true, help: 'API key issued by the Trinidad and Tobago supplier.' },
      { key: 'apiSecret', label: 'Supplier API secret', secret: true, required: false, help: 'Optional shared secret for signed requests.' },
    ],
    apiMode: 'both',
    docsUrl: 'https://vendora.example/suppliers/tt-regional',
    onboarding: 'Enter the supplier API base URL in Connection settings and the issued API key. Endpoint paths can be adjusted for the supplier’s REST contract.',
    dependencies: 'A regional supplier that exposes a JSON REST catalog, inventory and order API. Vendora does not manufacture or guarantee a supplier endpoint.',
    notes: 'Built for TT suppliers that expose a compatible REST API. Endpoint paths are configurable per connection; no TT supplier credential is included or implied.',
    requiresPartnership: false,
  },
  {
    providerKey: 'custom_api',
    displayName: 'Custom Supplier API',
    supplierType: 'custom',
    integrationStatus: 'adapter_implemented',
    summary: 'Connect any JSON REST supplier API with configurable endpoints, authentication and capability mapping.',
    regions: ['GLOBAL'],
    currencies: ['USD', 'EUR', 'GBP', 'TTD'],
    capabilities: ALL_CAPABILITIES,
    capabilitiesConfigurable: true,
    credentialFields: [
      { key: 'apiKey', label: 'API key or bearer token', secret: true, required: false, help: 'Used for bearer, API-key header or query authentication.' },
      { key: 'apiSecret', label: 'API secret', secret: true, required: false, help: 'Optional shared secret for signed webhooks.' },
    ],
    apiMode: 'both',
    docsUrl: 'https://vendora.example/suppliers/custom-api',
    onboarding: 'Provide the supplier base URL and the endpoint paths for products, inventory and orders. Capabilities are enabled only for endpoints you configure.',
    dependencies: 'A supplier that exposes a documented JSON REST API. Vendora cannot invent endpoints or bypass a supplier’s authentication.',
    notes: 'This is a generic integration framework, not a live supplier. Each connection declares exactly which operations are configured; unconfigured operations stay disabled.',
    requiresPartnership: false,
  },
];

const catalogByKey = new Map(supplierProviderCatalog.map((entry) => [entry.providerKey, entry]));

export function getSupplierCatalogEntry(providerKey: string): SupplierCatalogEntry | null {
  return catalogByKey.get(providerKey) ?? null;
}

export function supplierStatusLabel(status: SupplierIntegrationStatus): string {
  return SUPPLIER_STATUS_LABELS[status];
}

export function isSupplierProviderKey(value: string): boolean {
  return catalogByKey.has(value);
}

/** Providers that can be connected by a merchant without a manual partnership step. */
export function connectableSupplierCatalog(): SupplierCatalogEntry[] {
  return supplierProviderCatalog.filter((entry) => !entry.requiresPartnership || entry.integrationStatus !== 'partnership_required');
}

export function supplierCapabilityList(capabilities: SupplierCapabilities): string[] {
  return ([
    ['catalogImport', 'Catalog import'],
    ['productSync', 'Product sync'],
    ['inventorySync', 'Inventory sync'],
    ['orderSubmission', 'Order submission'],
    ['orderTracking', 'Tracking sync'],
    ['orderCancellation', 'Order cancellation'],
    ['webhooks', 'Webhooks'],
  ] as Array<[keyof SupplierCapabilities, string]>)
    .filter(([key]) => capabilities[key])
    .map(([, label]) => label);
}
