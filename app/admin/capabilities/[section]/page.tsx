import Link from 'next/link';
import { notFound } from 'next/navigation';

const capabilityInfo: Record<string, { title: string; status: string; detail: string }> = {
  marketplace: { title: 'Marketplace', status: 'NOT IMPLEMENTED', detail: 'There is no multi-vendor marketplace, seller moderation, vendor-order allocation or marketplace transaction model in this deployment.' },
  products: { title: 'Products', status: 'ADMIN READ-ONLY DIRECTORY', detail: 'Merchants manage products, options, variants, private images, and inventory in the merchant workspace. This platform console remains a read-only directory with search, filters, pagination, and record details.' },
  orders: { title: 'Orders', status: 'PLATFORM-WIDE READ-ONLY OVERSIGHT', detail: 'Phase 4 extends organization-scoped order records with customer checkout, verified provider payments, refunds and independent fulfilment. Authorized platform administrators can inspect platform-wide order metadata in Finance, but cannot mutate tenant orders or read customer PII. Marketplace vendor-order allocation remains future work.' },
  customers: { title: 'Customers', status: 'MERCHANT OWNER/ADMIN ONLY', detail: 'Phase 3 introduces organization-scoped customer records accessible exclusively to each merchant organization’s owner and admin roles under PostgreSQL RLS. Staff accounts and this platform console do not browse customer PII.' },
  payments: { title: 'Payments', status: 'INTEGRATION FRAMEWORK · CREDENTIAL-GATED', detail: 'Stripe Checkout and a non-production sandbox simulator are implemented with server-side HMAC verification and payment-session records. A real live payment requires provider credentials and account authorization in the deployment environment. The platform console monitors provider readiness but cannot configure tenant providers or initiate a payment.' },
  transactions: { title: 'Transactions', status: 'READ-ONLY LEDGER OVERSIGHT', detail: 'An append-only tenant-scoped transaction ledger records verified payments, pending/refund transactions and failed payments with provider references, amounts and currencies. Authorized platform administrators can inspect platform-wide transaction metadata and run explicitly audited SUPER_ADMIN reconciliation checks.' },
  commissions: { title: 'Commissions', status: 'NOT IMPLEMENTED', detail: 'No marketplace commission rules or ledger entries exist, so amounts are not calculated or estimated.' },
  payouts: { title: 'Payouts', status: 'NOT CONNECTED', detail: 'No payout eligibility, balance ledger or verified transfer provider is configured. No payout action is available.' },
  subscriptions: { title: 'Subscriptions', status: 'RECORDS ONLY', detail: 'Stored subscription rows may be inspected through plan administration, but recurring billing is not connected and collected revenue cannot be inferred.' },
  suppliers: { title: 'Suppliers', status: 'REGISTRY ONLY', detail: 'Supplier contracts and adapter registry exist, but no live provider activation or external supplier operation is enabled. See Integrations for persisted connection and sync records.' },
  analytics: { title: 'Analytics', status: 'LIMITED DATA', detail: 'The overview provides database-backed user, organization, store and subscription-record counts. Phase 4 adds financial summaries and payment operational counts, but full commerce analytics, cohort reporting, GMV trends and exportable reports remain future roadmap work.' },
  reports: { title: 'Reports', status: 'NOT IMPLEMENTED', detail: 'An underlying append-only transaction ledger and audited reconciliation findings exist, but no report builder or export workflow is installed.' },
  support: { title: 'Support', status: 'NOT IMPLEMENTED', detail: 'No support ticket or case-management record model is installed.' },
  disputes: { title: 'Disputes', status: 'NOT IMPLEMENTED', detail: 'No dispute, chargeback or resolution case model is installed.' },
  settings: { title: 'Platform settings', status: 'LIMITED', detail: 'No general settings editor is exposed. Platform roles, feature flags, domains, plans and audit history have separate reviewed sections.' },
};

type Props = { params: Promise<{ section: string }> };
export default async function PlatformCapabilityPage({ params }: Props) {
  const { section } = await params;
  const capability = capabilityInfo[section];
  if (!capability) notFound();
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">PLATFORM CAPABILITY STATUS</span><h1>{capability.title}, <em>truthfully.</em></h1><p>This section is available to authorized platform administrators as a capability and data-coverage report.</p></div><span className="admin-count-stamp">{capability.status}</span></section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">CURRENT DEPLOYMENT</span><h2>{capability.status}</h2><p>{capability.detail}</p></div></div><div className="admin-security-note"><span>i</span><p>No synthetic records, financial amounts, external provider states or unverified operations are displayed. This status reflects the implemented application data model, not a live provider health check.</p></div></section>
    <section className="system-next-links"><Link href="/admin/finance"><span>＄</span><strong>Payment & transaction oversight</strong><i>↗</i></Link><Link href="/admin"><span>◫</span><strong>Return to platform overview</strong><i>↗</i></Link><Link href="/admin/audit"><span>≋</span><strong>Review platform audit logs</strong><i>↗</i></Link></section>
  </>;
}
