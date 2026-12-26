'use server';

import { supabase } from '@/lib/supabase/server';

const EVENT_TYPES = new Set(['page_view', 'product_view']);

/** Best-effort, privacy-safe public event ingestion. Never returns event or tenant data. */
export async function recordStoreAnalyticsAction(form: FormData): Promise<boolean> {
  const storeSlug = String(form.get('store_slug') ?? '').trim();
  const eventType = String(form.get('event_type') ?? '').trim();
  const sessionId = String(form.get('session_id') ?? '').trim();
  const productSlug = String(form.get('product_slug') ?? '').trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeSlug) || storeSlug.length > 120) return false;
  if (!EVENT_TYPES.has(eventType)) return false;
  if (sessionId.length < 8 || sessionId.length > 128 || /[^a-zA-Z0-9_-]/.test(sessionId)) return false;
  if (productSlug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(productSlug)) return false;
  try {
    const client = await supabase({ readOnly: true });
    const { data, error } = await client.rpc('record_store_analytics_event', {
      p_store_slug: storeSlug,
      p_event_type: eventType,
      p_session_id: sessionId,
      p_product_slug: productSlug || null,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}
