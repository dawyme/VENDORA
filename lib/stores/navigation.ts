import type { PublicStore } from './Storefront';

export type StoreNavigationItem = { id?: string; label: string; href: string; parent_id?: string | null; position?: number };

/** A published database menu takes precedence, including an intentionally empty menu. */
export function navigationForStore(store: PublicStore, fallback: StoreNavigationItem[] = []): StoreNavigationItem[] {
  if (Array.isArray(store.navigation)) return store.navigation;
  return fallback;
}

export function navigationChildren(items: StoreNavigationItem[], parentId: string | undefined): StoreNavigationItem[] {
  return items.filter((item) => (item.parent_id ?? null) === (parentId ?? null)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.label.localeCompare(b.label));
}
