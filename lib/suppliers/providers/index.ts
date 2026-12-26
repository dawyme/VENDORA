import { supplierRegistry } from '../registry';
import { alibabaProvider } from './alibaba';
import { aliexpressProvider } from './aliexpress';
import { cjdropshippingProvider } from './cjdropshipping';
import { customApiProvider } from './custom-api';
import { printfulProvider } from './printful';
import { printifyProvider } from './printify';
import { ttRegionalProvider } from './tt-regional';

const providers = [
  printfulProvider,
  printifyProvider,
  cjdropshippingProvider,
  aliexpressProvider,
  alibabaProvider,
  ttRegionalProvider,
  customApiProvider,
];

let installed = false;

/** Idempotent registration of the built-in supplier adapters. */
export function installSupplierProviders(): void {
  if (installed) return;
  for (const provider of providers) supplierRegistry.register(provider);
  installed = true;
}

export function supplierRegistryReady() {
  installSupplierProviders();
  return supplierRegistry;
}

export function listInstalledSupplierProviders() {
  installSupplierProviders();
  return supplierRegistry.list();
}

export function createInstalledSupplierAdapter(providerKey: string, settings: Record<string, string | number | boolean | null> = {}) {
  installSupplierProviders();
  return supplierRegistry.create(providerKey, settings);
}

export function installedSupplierProviderKeys(): string[] {
  installSupplierProviders();
  return supplierRegistry.list().map((entry) => entry.providerKey);
}
