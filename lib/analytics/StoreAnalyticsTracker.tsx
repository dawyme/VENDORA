'use client';

import { useEffect } from 'react';
import { recordStoreAnalyticsAction } from '@/app/storefront-actions';

const SESSION_KEY = 'vendora-analytics-session';

function sessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) return existing;
    const next = crypto.randomUUID();
    window.sessionStorage.setItem(SESSION_KEY, next);
    return next;
  } catch {
    return crypto.randomUUID();
  }
}

/** Mounted only on public, non-preview storefront pages. */
export function StoreAnalyticsTracker({ storeSlug, eventType, productSlug }: { storeSlug: string; eventType: 'page_view' | 'product_view'; productSlug?: string }) {
  useEffect(() => {
    const form = new FormData();
    form.set('store_slug', storeSlug);
    form.set('event_type', eventType);
    form.set('session_id', sessionId());
    if (productSlug) form.set('product_slug', productSlug);
    void recordStoreAnalyticsAction(form);
  }, [storeSlug, eventType, productSlug]);
  return null;
}
