export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';

type Run = {
  run_id: string;
  status: string;
  reason: string;
  summary: Record<string, unknown>;
  actor_user_id: string;
  created_at: string;
  findings: Array<{
    finding_type: string;
    severity: string;
    entity_id: string | null;
    detail: Record<string, unknown>;
  }>;
};

export default async function FinancialAuditPage() {
  const { client, role } = await requirePlatformAdmin();
  const { data, error } = await client.rpc('platform_list_reconciliation_runs', { p_limit: 50 });
  if (error) throw new Error('Unable to load financial audit records.');
  const runs = (data ?? []) as Run[];

  return (
    <>
      <section className="admin-page-heading">
        <div>
          <span className="admin-eyebrow">FINANCIAL AUDIT RECORD</span>
          <h1>Every finding, <em>attributed.</em></h1>
          <p>Append-only reconciliation runs, platform operator attribution, and immutable finding details.</p>
        </div>
        <span className="admin-count-stamp">{role} · READ ONLY</span>
      </section>

      <div className="phase4-note">
        These records cover explicitly authorized platform reconciliation runs. Tenant-level payment/refund/fulfilment actions are logged in the
        tenant&apos;s append-only commerce audit table. Platform control-plane mutations remain in the <Link href="/admin/audit">platform audit history</Link>.
      </div>

      <div className="phase4-stack" style={{ marginTop: 16 }}>
        {runs.length === 0 && <div className="admin-empty-state"><span>≋</span><h2>No reconciliation runs yet.</h2><p>A SUPER_ADMIN can run an audited check from the finance overview.</p></div>}
        {runs.map((run) => <section className="admin-panel" key={run.run_id}>
          <div className="admin-panel-heading">
            <div><span className="admin-eyebrow">RECONCILIATION RUN</span><h2>{new Date(run.created_at).toLocaleString()}</h2><p>{run.reason}</p></div>
            <span className={`phase4-tag ${run.status === 'findings' ? 'pending' : 'succeeded'}`}>{run.status}</span>
          </div>
          <div className="commerce-kv">
            <div><small>Run ID</small><strong><code>{run.run_id}</code></strong></div>
            <div><small>Operator</small><strong><code>{run.actor_user_id}</code></strong></div>
            <div><small>Findings</small><strong>{run.findings.length}</strong></div>
            <div><small>Orders / transactions / events</small><strong>{String(run.summary.orders ?? 0)} / {String(run.summary.transactions ?? 0)} / {String(run.summary.webhook_events ?? 0)}</strong></div>
          </div>
          {run.findings.length > 0 && <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>SEVERITY</th><th>FINDING</th><th>ENTITY</th><th>DETAIL</th></tr></thead><tbody>
            {run.findings.map((finding, index) => <tr key={`${finding.finding_type}-${index}`}>
              <td><span className={`phase4-tag ${finding.severity === 'critical' ? 'failed' : 'pending'}`}>{finding.severity}</span></td>
              <td>{finding.finding_type.replaceAll('_', ' ')}</td>
              <td><code>{finding.entity_id ?? '—'}</code></td>
              <td><code>{JSON.stringify(finding.detail ?? {})}</code></td>
            </tr>)}
          </tbody></table></div>}
        </section>)}
      </div>
    </>
  );
}
