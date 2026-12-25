import Link from 'next/link';
import type { ThemeDevice, ThemePage } from './ThemeStorefront';

const devices: Array<{ id: ThemeDevice; label: string }> = [
  { id: 'desktop', label: 'Desktop' }, { id: 'tablet', label: 'Tablet' }, { id: 'mobile', label: 'Mobile' },
];
const pages: Array<{ id: ThemePage; label: string }> = [
  { id: 'home', label: 'Home' }, { id: 'collection', label: 'Collection' },
  { id: 'product', label: 'Product' }, { id: 'cart', label: 'Bag' }, { id: 'checkout', label: 'Checkout' },
];

export function ThemePreviewControls({ basePath, device = 'desktop', page = 'home', productSlug, extraQuery = '', backHref, backLabel = 'Back to themes', showPages = true }: {
  basePath: string; device?: ThemeDevice; page?: ThemePage; productSlug?: string; extraQuery?: string;
  backHref: string; backLabel?: string; showPages?: boolean;
}) {
  const href = (nextDevice: ThemeDevice, nextPage: ThemePage = page) => {
    const params = new URLSearchParams({ device: nextDevice, page: nextPage });
    if (productSlug) params.set('product', productSlug);
    if (extraQuery) new URLSearchParams(extraQuery).forEach((value, key) => params.set(key, value));
    return `${basePath}?${params.toString()}`;
  };
  return <nav className="theme-preview-controls" aria-label="Preview controls">
    <Link className="theme-preview-back" href={backHref}>← {backLabel}</Link>
    <div className="theme-device-switch">{devices.map((item) => <Link key={item.id} href={href(item.id)} className={device === item.id ? 'active' : ''} aria-current={device === item.id ? 'true' : undefined}>{item.label}</Link>)}</div>
    {showPages && <div className="theme-page-switch">{pages.map((item) => <Link key={item.id} href={href(device, item.id)} className={page === item.id ? 'active' : ''} aria-current={page === item.id ? 'page' : undefined}>{item.label}</Link>)}</div>}
    <span className="theme-preview-note">Presentation only · no payment is processed</span>
  </nav>;
}
