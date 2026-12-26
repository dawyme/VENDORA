export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { formatMoney } from '@/lib/commerce/format';

type UnmatchedPayment = {
  review_flag_id: string;
  webhook_event_id: string;
  provider_code: string;
  provider_event_id: string;
  reason: string;
  status: string;
  amount_minor: number | null;
  currency: string | null;
  provider_session_id: string | null;
  provider_payment_intent_id: string | null;
  event_type: string | null;
  processing_status: string | null;
  error_code: string | null;
  payload_hash: string | null;
  created_at: string;
  resolved_at: string | null;
};

export default async function UnmatchedPaymentsPage() {
  const { client } = await requirePlatformAdmin();
  const { data, error } = await client.rpc('platform_list_unmatched_payments', { p_limit: 100 });
  if (error) throw new Error('Unable to load unmatched platform payments.');
  const payments = (data ?? []) as UnmatchedPayment[];

  return <>
    <section className="admin-page-heading">
      <div>
        <span className="admin-eyebrow">PLATFORM PAYMENT OPERATIONS</span>
        <h1>Unmatched <em>payments.</em></h1>
        <p>Verified provider successes that could not be matched to a tenant payment session. Review references and investigate without exposing buyer PII.</p>
      </div>
      <span className="admin-count-stamp">{payments.filter((payment) => payment.status !== 'resolved').length} OPEN · {payments.length} TOTAL</span>
    </section>

    <section className="admin-panel">
      <div className="admin-panel-heading">
        <div><span className="admin-eyebrow">READ-ONLY OVERSIGHT</span><h2>Unmatched payment reviews</h2></div>
        <Link className="text-action" href="/admin/finance">Payment overview ↗</Link>
      </div>
      <p className="phase4-note">These records have no organization or order linkage. Platform administrators can inspect them here; tenant owners and admins cannot use the merchant acceptance or refund actions for unmatched payments.</p>
      <div className="commerce-table-wrap"><table className="commerce-table">
        <thead><tr><th>PROVIDER / EVENT</th><th>REASON</th><th>AMOUNT</th><th>PROVIDER REFERENCE</th><th>STATUS</th><th>RECEIVED</th></tr></thead>
        <tbody>
          {payments.length === 0 && <tr><td colSpan={6} className="phase4-empty">No unmatched payment reviews. Verified successes without a tenant session will appear here.</td></tr>}
          {payments.map((payment) => <tr key={payment.review_flag_id}>
            <td><strong>{payment.provider_code}</strong><small>{payment.event_type ?? 'Provider event'}</small><code>{payment.provider_event_id}</code></td>
            <td>{payment.reason.replaceAll('_', ' ')}{payment.error_code && <small>{payment.error_code}</small>}</td>
            <td>{payment.amount_minor != null && payment.currency ? formatMoney(payment.amount_minor, payment.currency) : '—'}</td>
            <td><code>{payment.provider_session_id ?? payment.provider_payment_intent_id ?? '—'}</code>{payment.provider_session_id && payment.provider_payment_intent_id && <small>{payment.provider_payment_intent_id}</small>}</td>
            <td><span className={`phase4-tag ${payment.status === 'resolved' ? 'succeeded' : payment.status === 'pending' ? 'pending' : ''}`}>{payment.status.replaceAll('_', ' ')}</span><small>{payment.processing_status ?? '—'}</small></td>
            <td>{new Date(payment.created_at).toLocaleString()}<small>{payment.resolved_at ? `Resolved ${new Date(payment.resolved_at).toLocaleString()}` : 'Awaiting platform review'}</small></td>
          </tr>)}
        </tbody>
      </table></div>
      <p className="phase4-note">Payload hashes and provider references are retained for reconciliation. Raw payloads and customer details are not returned by this screen.</p>
    </section>
  </>;
}
