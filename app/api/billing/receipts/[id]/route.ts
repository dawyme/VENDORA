import { NextResponse, type NextRequest } from 'next/server';
import { isUuid } from '@/lib/commerce/primitives.mjs';
import { supabase } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Receipt not found.' }, { status: 404 });
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  const { data, error } = await client.rpc('merchant_billing_receipt', { p_transaction_id: id });
  if (error || !data || typeof data !== 'object') return NextResponse.json({ error: 'Receipt not found.' }, { status: 404 });
  const receipt = data as Record<string, unknown>;
  const number = escapeHtml(receipt.invoice_number);
  const amount = (Number(receipt.amount_minor) / 100).toFixed(2);
  const currency = escapeHtml(receipt.currency);
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>VENDORA receipt ${number}</title><body style="font:16px Arial,sans-serif;max-width:680px;margin:48px auto;padding:24px;color:#21362a"><h1>VENDORA billing receipt</h1><p><strong>Receipt:</strong> ${number}</p><p><strong>Merchant organization:</strong> ${escapeHtml(receipt.organization_name)}</p><p><strong>Subscription:</strong> ${escapeHtml(receipt.plan_name)} (${escapeHtml(receipt.billing_period)})</p><p><strong>Status:</strong> ${escapeHtml(receipt.status)}</p><p><strong>Amount:</strong> ${currency} ${amount}</p><p><strong>Description:</strong> ${escapeHtml(receipt.description)}</p><p><strong>Created:</strong> ${escapeHtml(receipt.created_at)}</p><p><strong>Settled:</strong> ${escapeHtml(receipt.settled_at ?? 'Not settled')}</p><hr><small>Subscription billing only. This receipt does not represent a customer order purchase.</small></body></html>`;
  return new NextResponse(html, { status: 200, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="vendora-${number}.html"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}
