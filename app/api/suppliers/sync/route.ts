import { NextResponse, type NextRequest } from 'next/server';
import { supplierCronSecret } from '@/lib/suppliers/config';
import { runScheduledSupplierSyncs } from '@/lib/suppliers/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Scheduled supplier synchronization. Requires the server-only cron secret.
 * Manual sync and automatic sync remain opt-in per connection.
 */
export async function POST(request: NextRequest) {
  const secret = supplierCronSecret();
  const authorization = request.headers.get('authorization') ?? '';
  const provided = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!secret || provided !== secret) {
    return NextResponse.json({ ok: false, error: 'Scheduled supplier synchronization is not authorized.' }, { status: 401 });
  }
  const result = await runScheduledSupplierSyncs();
  return NextResponse.json({ ...result, ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(request: NextRequest) {
  return POST(request);
}
