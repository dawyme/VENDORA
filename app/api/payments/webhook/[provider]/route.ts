import { NextResponse, type NextRequest } from 'next/server';
import { processIncomingWebhook } from '@/lib/payments/webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Verified payment-provider webhook endpoint. Raw body bytes are required for
 * HMAC verification. No browser redirect, query parameter or client-side request
 * can reach the state-changing path.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ received: false, error: 'Invalid webhook body.' }, { status: 400 });
  }
  const outcome = await processIncomingWebhook(provider, rawBody, request.headers);
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
