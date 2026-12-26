import type { ReactNode } from 'react';

export function FlashMessages({ message, saved }: { message?: string; saved?: string }) {
  return <>
    {message ? <div className="status-toast" role="alert"><span>!</span>{message}</div> : null}
    {saved ? <div className="status-toast success-toast" role="status"><span>✓</span>{saved}</div> : null}
  </>;
}

export function EmptyState({ icon = '◇', title, description, action }: { icon?: string; title: string; description: string; action?: ReactNode }) {
  return <div className="commerce-empty workspace-empty-state"><span aria-hidden="true">{icon}</span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function PermissionNote({ children }: { children: ReactNode }) {
  return <p className="permission-note">{children}</p>;
}

export function DetailList({ items }: { items: Array<{ label: string; value: ReactNode; wide?: boolean }> }) {
  return <dl className="commerce-kv workspace-detail-list">{items.map((item) => <div key={item.label} className={item.wide ? 'phase4-wide' : undefined}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>;
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export function formatDate(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function inputDateTimeValue(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
