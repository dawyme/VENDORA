import { NextResponse, type NextRequest } from 'next/server';
import { isUuid } from '@/lib/commerce/primitives.mjs';
import { getCatalogEntry } from '@/lib/payments/catalog';
import { processIncomingWebhook } from '@/lib/payments/webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function walletCode(value: string | null): string | null {
  const code = value?.trim() ?? '';
  if (!code || code.length > 80) return null;
  const entry = getCatalogEntry(code);
  return entry?.isWallet ? entry.code : null;
}

function flowType(wallet: string | null, value: string | null): string | null {
  const flow = value?.trim() ?? '';
  if (!flow || flow.length > 60 || !wallet) return null;
  const entry = getCatalogEntry(wallet);
  return entry?.flows.includes(flow) ? flow : null;
}

function providerMode(value: string | null): 'test' | 'live' | null {
  return value === 'test' || value === 'live' ? value : null;
}

/**
 * Verified payment-provider webhook endpoint. Raw body bytes are required for
 * HMAC verification. No browser redirect, query parameter or client-side request
 * can reach the state-changing path. Query metadata is sanitized and never
 * trusted for signature verification or paid state.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ received: false, error: 'Invalid webhook body.' }, { status: 400 });
  }
  const rawConnectionId = request.nextUrl.searchParams.get('connection_id');
  const connectionId = rawConnectionId && isUuid(rawConnectionId) ? rawConnectionId : null;
  const wallet = walletCode(request.nextUrl.searchParams.get('wallet_code'));
  const outcome = await processIncomingWebhook(provider, rawBody, request.headers, {
    connectionId,
    webhookPath: request.nextUrl.pathname,
    walletCode: wallet,
    flowType: flowType(wallet, request.nextUrl.searchParams.get('flow_type')),
    providerMode: providerMode(request.nextUrl.searchParams.get('mode')),
  });
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
