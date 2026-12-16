import rawCatalog from './provider-catalog.json';
import { PROVIDER_STATUS_LABELS, type ProviderCatalogEntry, type ProviderIntegrationStatus } from './types';

/** Canonical, dependency-honest provider catalog generated from the research matrix. */
export const paymentProviderCatalog = rawCatalog as ProviderCatalogEntry[];

const byCode = new Map(paymentProviderCatalog.map((entry) => [entry.code, entry]));

export function getCatalogEntry(code: string): ProviderCatalogEntry | null {
  return byCode.get(code) ?? null;
}

export function isKnownProviderCode(code: string): boolean {
  return byCode.has(code);
}

export function providerStatusLabel(status: ProviderIntegrationStatus): string {
  return PROVIDER_STATUS_LABELS[status];
}

export function isProviderCheckoutEligible(entry: ProviderCatalogEntry): boolean {
  return entry.adapterProfile !== 'none'
    && entry.webhookProfile !== 'none'
    && entry.sessionProfile !== 'none'
    && !['unavailable_or_discontinued', 'partnership_required', 'under_development'].includes(entry.integrationStatus);
}

export function isProviderLive(entry: ProviderCatalogEntry): boolean {
  return entry.integrationStatus === 'live_and_verified'
    && entry.adapterProfile !== 'none'
    && entry.webhookProfile !== 'none'
    && entry.sessionProfile !== 'none';
}

export function countryMatches(allowed: string[], country: string | null | undefined): boolean {
  if (!country) return true;
  if (allowed.length === 0 || allowed.includes('GLOBAL')) return true;
  return allowed.includes(country.toUpperCase());
}

export function currencyMatches(allowed: string[], currency: string): boolean {
  return allowed.includes(currency.toUpperCase());
}

export function eligibleProvidersFor(input: {
  merchantCountry?: string | null;
  customerCountry?: string | null;
  currency?: string | null;
}): ProviderCatalogEntry[] {
  return paymentProviderCatalog.filter((entry) =>
    isProviderCheckoutEligible(entry)
    && countryMatches(entry.merchantCountries, input.merchantCountry)
    && countryMatches(entry.customerCountries, input.customerCountry)
    && (!input.currency || currencyMatches(entry.currencies, input.currency)));
}

export function eligibleWalletsFor(input: {
  merchantCountry?: string | null;
  customerCountry?: string | null;
  currency?: string | null;
}): ProviderCatalogEntry[] {
  return paymentProviderCatalog.filter((entry) =>
    entry.isWallet
    && entry.integrationStatus !== 'unavailable_or_discontinued'
    && countryMatches(entry.merchantCountries, input.merchantCountry)
    && countryMatches(entry.customerCountries, input.customerCountry)
    && (!input.currency || currencyMatches(entry.currencies, input.currency)));
}
