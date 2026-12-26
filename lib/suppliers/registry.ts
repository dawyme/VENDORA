import type { SupplierAdapter, SupplierCapabilities, SupplierProviderDefinition, SupplierConnectionSettings } from './types';

const REQUIRED_CAPABILITIES: Array<keyof SupplierCapabilities> = [
  'catalogImport', 'productSync', 'inventorySync', 'orderSubmission', 'orderTracking', 'orderCancellation', 'webhooks',
];

export interface SupplierRegistryEntry {
  providerKey: string;
  displayName: string;
  supplierType: SupplierProviderDefinition['supplierType'];
  capabilities: SupplierCapabilities;
}

export function resolveSupplierCapabilities(
  capabilities: SupplierCapabilities | ((settings: SupplierConnectionSettings) => SupplierCapabilities),
  settings: SupplierConnectionSettings = {},
): SupplierCapabilities {
  return typeof capabilities === 'function' ? capabilities(settings) : capabilities;
}

export class SupplierRegistry {
  private readonly providers = new Map<string, SupplierProviderDefinition>();

  register(provider: SupplierProviderDefinition): void {
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(provider.providerKey)) throw new Error('Invalid supplier provider key.');
    if (this.providers.has(provider.providerKey)) throw new Error(`Supplier provider already registered: ${provider.providerKey}`);
    const defaults = resolveSupplierCapabilities(provider.capabilities);
    for (const capability of REQUIRED_CAPABILITIES) {
      if (typeof defaults[capability] !== 'boolean') throw new Error(`Missing capability declaration: ${capability}`);
    }
    this.providers.set(provider.providerKey, provider);
  }

  list(): SupplierRegistryEntry[] {
    return [...this.providers.values()].map((provider) => ({
      providerKey: provider.providerKey,
      displayName: provider.displayName,
      supplierType: provider.supplierType,
      capabilities: resolveSupplierCapabilities(provider.capabilities),
    }));
  }

  has(providerKey: string): boolean {
    return this.providers.has(providerKey);
  }

  definition(providerKey: string): SupplierProviderDefinition | null {
    return this.providers.get(providerKey) ?? null;
  }

  create(providerKey: string, settings: SupplierConnectionSettings = {}): SupplierAdapter {
    const definition = this.providers.get(providerKey);
    if (!definition) throw new Error('Supplier provider is not available.');
    const adapter = definition.create(settings);
    const expected = resolveSupplierCapabilities(definition.capabilities, settings);
    if (adapter.providerKey !== definition.providerKey || adapter.displayName !== definition.displayName) {
      throw new Error('Supplier adapter identity does not match its registered provider.');
    }
    for (const capability of REQUIRED_CAPABILITIES) {
      if (adapter.capabilities[capability] !== expected[capability]) {
        throw new Error(`Supplier adapter capability mismatch: ${capability}`);
      }
    }
    if (adapter.capabilities.orderCancellation && !adapter.cancelOrder) throw new Error('Provider declared order cancellation without implementing it.');
    if (adapter.capabilities.webhooks && !adapter.handleWebhook) throw new Error('Provider declared webhooks without implementing them.');
    if (adapter.capabilities.orderTracking && !adapter.getShippingInformation) throw new Error('Provider declared shipping information without implementing it.');
    return adapter;
  }
}

// Providers are installed by `installSupplierProviders()` from the server-only
// provider module. The registry itself stays empty until that explicit call.
export const supplierRegistry = new SupplierRegistry();
