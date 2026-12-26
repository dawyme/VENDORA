import { NextResponse, type NextRequest } from 'next/server';
import { isUuid } from '@/lib/commerce/primitives.mjs';
import { supplierServiceClient } from '@/lib/suppliers/server-client';
import { processSupplierWebhook } from '@/lib/suppliers/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Supplier webhook ingress. The provider signs the raw body; the adapter
 * verifies it before any event is recorded. No browser or unauthenticated
 * caller can mark supplier state as processed.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await params;
  if (!isUuid(connectionId)) {
    return NextResponse.json({ received: false, error: 'Invalid supplier connection.' }, { status: 400 });
  }
  let organizationId: string;
  try {
    const client = supplierServiceClient();
    const { data, error } = await client.from('supplier_connections')
      .select('organization_id,enabled').eq('id', connectionId).maybeSingle();
    if (error || !data) return NextResponse.json({ received: false, error: 'Unknown supplier connection.' }, { status: 404 });
    organizationId = String(data.organization_id);
  } catch {
    return NextResponse.json({ received: false, error: 'Supplier webhook is not configured.' }, { status: 500 });
  }
  const client = supplierServiceClient();
  const outcome = await processSupplierWebhook(client, { connectionId, organizationId, request });
  return NextResponse.json(
    { received: outcome.accepted, eventId: outcome.eventId, eventType: outcome.eventType, message: outcome.message },
    {
      status: outcome.accepted ? 200 : 400,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    },
  );
}
