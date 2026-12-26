export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { FlashMessages } from '../WorkspacePrimitives';
import { ExpenseManager, type Expense } from './ExpenseManager';

type CurrencyTotal = {
  currency: string;
  captured_minor: number;
  refunded_minor: number;
  net_minor: number;
  pending_refunds_minor: number;
  failed_payments: number;
  transaction_count: number;
};
type Summary = {
  by_currency: CurrencyTotal[];
  orders: { paid: number; partially_refunded: number; refunded: number; failed: number; unpaid: number };
  ledger: { append_only: boolean; transactions: number; last_transaction_at: string | null };
};
type Transaction = {
  id: string;
  order_id: string;
  order_number: string;
  transaction_type: string;
  status: string;
  amount_minor: number;
  currency: string;
  provider_code: string;
  provider_reference: string | null;
  created_at: string;
};

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const [summaryResult, transactionsResult] = await Promise.all([
    client.rpc('merchant_finance_summary'),
    client.rpc('merchant_list_transactions', { p_limit: 100 }),
  ]);
  if (summaryResult.error || transactionsResult.error) throw new Error('Unable to load financial records.');
  const expensesResult = canManage
    ? await client.from('merchant_expenses').select('id,category,description,amount_minor,currency,expense_date,status,receipt_url,notes,updated_at').order('expense_date', { ascending: false }).limit(100)
    : { data: [], error: null };
  if (expensesResult.error) throw new Error('Unable to load expense records.');
  const expenses = (expensesResult.data ?? []) as Expense[];
  const summary = summaryResult.data as Summary;
  const transactions = (transactionsResult.data ?? []) as Transaction[];
  const currencies = summary.by_currency ?? [];
  const hasSingleCurrency = currencies.length === 1;
  const netCaptured = hasSingleCurrency ? currencies[0].net_minor : null;
  const pendingRefunds = hasSingleCurrency ? currencies[0].pending_refunds_minor : null;

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Finance">
      <FlashMessages message={query.message} saved={query.saved} />
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">FINANCIAL SUMMARY <i /></span>
          <h1>Finance, <em>reconciled.</em></h1>
          <p>Merchant-level totals computed exclusively from append-only, provider-verified transaction records.</p>
        </div>
        <div className="intro-actions"><Link className="button-secondary" href="/dashboard/payments">Payment settings ↗</Link></div>
      </section>

      <section className="phase4-grid">
        <article className="phase4-metric"><small>Net captured</small><strong>{hasSingleCurrency ? formatMoney(netCaptured, currencies[0].currency) : formatMoney(null)}</strong><span>{currencies.length > 1 ? 'mixed currencies — see breakdown' : 'succeeded payments minus succeeded refunds'}</span></article>
        <article className="phase4-metric"><small>Paid orders</small><strong>{summary.orders.paid}</strong><span>verified by provider webhook</span></article>
        <article className="phase4-metric"><small>Pending refunds</small><strong>{hasSingleCurrency ? formatMoney(pendingRefunds, currencies[0].currency) : formatMoney(null)}</strong><span>{currencies.length > 1 ? 'mixed currencies — see breakdown' : 'minor units reserved'}</span></article>
        <article className="phase4-metric"><small>Ledger rows</small><strong>{summary.ledger.transactions}</strong><span>{summary.ledger.append_only ? 'append-only / immutable' : 'integrity unknown'}</span></article>
      </section>

      <div className="phase4-two-col">
        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">BY CURRENCY</span><h2>Captured, refunded and net</h2></div></div>
          <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>CURRENCY</th><th>CAPTURED</th><th>REFUNDED</th><th>NET</th><th>PENDING REFUNDS</th><th>FAILED</th></tr></thead><tbody>
            {currencies.length === 0 && <tr><td colSpan={6} className="phase4-empty">No verified transactions yet. Blank financial metrics are intentional — no estimates are shown.</td></tr>}
            {currencies.map((entry) => <tr key={entry.currency}>
              <td><strong>{entry.currency}</strong></td>
              <td>{formatMoney(entry.captured_minor, entry.currency)}</td>
              <td>{formatMoney(entry.refunded_minor, entry.currency)}</td>
              <td><strong>{formatMoney(entry.net_minor, entry.currency)}</strong></td>
              <td>{formatMoney(entry.pending_refunds_minor, entry.currency)}</td>
              <td>{entry.failed_payments}</td>
            </tr>)}
          </tbody></table></div>
        </section>

        <section className="surface-card commerce-panel">
          <div className="surface-heading"><div><span className="eyebrow-label">ORDER PAYMENT STATES</span><h2>Status distribution</h2></div></div>
          <div className="commerce-kv">
            <div><small>Paid</small><strong>{summary.orders.paid}</strong></div>
            <div><small>Partially refunded</small><strong>{summary.orders.partially_refunded}</strong></div>
            <div><small>Fully refunded</small><strong>{summary.orders.refunded}</strong></div>
            <div><small>Failed</small><strong>{summary.orders.failed}</strong></div>
            <div><small>Unpaid / awaiting verification</small><strong>{summary.orders.unpaid}</strong></div>
            <div><small>Last ledger entry</small><strong>{summary.ledger.last_transaction_at ? new Date(summary.ledger.last_transaction_at).toLocaleString() : '—'}</strong></div>
          </div>
          <p className="phase4-note">
            Financial rows are never overwritten. A pending refund, a confirmed refund and a failed payment are separate ledger entries.
            Platform-level reconciliation findings are visible only in the audited Platform Admin Console.
          </p>
        </section>
      </div>

      <section className="surface-card commerce-panel" style={{ marginTop: 16 }}>
        <div className="surface-heading"><div><span className="eyebrow-label">TRANSACTION HISTORY</span><h2>Ledger entries</h2></div><span className="quiet-badge">READ ONLY</span></div>
        <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>ORDER</th><th>TYPE</th><th>AMOUNT</th><th>STATUS</th><th>REFERENCE</th><th>CREATED</th></tr></thead><tbody>
          {transactions.length === 0 && <tr><td colSpan={6} className="phase4-empty">No transaction history yet.</td></tr>}
          {transactions.map((transaction) => <tr key={transaction.id}>
            <td><Link href={`/dashboard/orders/${transaction.order_id}`}>{transaction.order_number} ↗</Link></td>
            <td>{transaction.transaction_type.replaceAll('_', ' ')}</td>
            <td>{formatMoney(transaction.amount_minor, transaction.currency)}</td>
            <td><span className={`phase4-tag ${transaction.status}`}>{transaction.status}</span></td>
            <td><code>{transaction.provider_reference ?? '—'}</code></td>
            <td>{new Date(transaction.created_at).toLocaleString()}</td>
          </tr>)}
        </tbody></table></div>
      </section>
      <ExpenseManager expenses={expenses} canManage={canManage} />
    </DashboardShell>
  );
}
