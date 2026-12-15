import Link from 'next/link';
import { notFound } from 'next/navigation';

const capabilityInfo: Record<string, { title: string; status: string; detail: string }> = {
  marketplace: { title: 'Marketplace', status: 'NOT IMPLEMENTED', detail: 'There is no multi-vendor marketplace, seller moderation, vendor-order allocation or marketplace transaction model in this deployment.' },
  products: { title: 'Products', status: 'ADMIN READ-ONLY DIRECTORY', detail: 'Merchants manage products, options, variants, private images, and inventory in the merchant workspace. This platform console remains a read-only directory with search, filters, pagination, and record details.' },
  orders: { title: 'Orders', status: 'MERCHANT RECORDS ONLY', detail: 'Phase 3 introduces organization-scoped unpaid order records with immutable line-item snapshots, idempotency protection, and status history inside the merchant workspace. Live checkout, payment capture, refunds, and platform-wide order administration are not implemented.' },
  customers: { title: 'Customers', status: 'MERCHANT OWNER/ADMIN ONLY', detail: 'Phase 3 introduces organization-scoped customer records accessible exclusively to each merchant organization’s owner and admin roles under PostgreSQL RLS. Staff accounts and this platform console do not browse customer PII.' },
  payments: { title: 'Payments', status: 'NOT CONNECTED', detail: 'No payment provider or payment-intent workflow is configured. No payment can be initiated or verified from this console.' },
  transactions: { title: 'Transactions', status: 'NOT IMPLEMENTED', detail: 'There is no append-only payment transaction ledger or reconciliation model available.' },
  commissions: { title: 'Commissions', status: 'NOT IMPLEMENTED', detail: 'No marketplace commission rules or ledger entries exist, so amounts are not calculated or estimated.' },
  payouts: { title: 'Payouts', status: 'NOT CONNECTED', detail: 'No payout eligibility, balance ledger or verified transfer provider is configured. No payout action is available.' },
  subscriptions: { title: 'Subscriptions', status: 'RECORDS ONLY', detail: 'Stored subscription rows may be inspected through plan administration, but recurring billing is not connected and collected revenue cannot be inferred.' },
  suppliers: { title: 'Suppliers', status: 'REGISTRY ONLY', detail: 'Supplier contracts and adapter registry exist, but no live provider activation or external supplier operation is enabled. See Integrations for persisted connection and sync records.' },
  analytics: { title: 'Analytics', status: 'LIMITED DATA', detail: 'The overview provides database-backed user, organization, store and subscription-record counts. Commerce analytics, GMV and revenue are unavailable because the required order and financial ledgers do not exist.' },
  reports: { title: 'Reports', status: 'NOT IMPLEMENTED', detail: 'No report builder, export workflow or underlying commerce ledger is installed.' },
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
    <section className="system-next-links"><Link href="/admin"><span>◫</span><strong>Return to platform overview</strong><i>↗</i></Link><Link href="/admin/audit"><span>≋</span><strong>Review platform audit logs</strong><i>↗</i></Link></section>
  </>;
}
