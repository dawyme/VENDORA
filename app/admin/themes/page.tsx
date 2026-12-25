export const dynamic = 'force-dynamic';
import type { Metadata } from 'next';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { ThemeAdminConsole, type ThemeDirectory } from '../ThemeAdminConsole';

export const metadata: Metadata = { title: 'Theme operations · VENDORA Admin' };

export default async function ThemeOperationsPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const [{ client }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const { data, error } = await client.rpc('platform_theme_directory');
  const directory = data && typeof data === 'object' && Array.isArray((data as { themes?: unknown }).themes)
    ? data as unknown as ThemeDirectory : { themes: [], versions: [] };
  return <><ThemeAdminConsole directory={directory} unavailable={Boolean(error)} />{query.message && <div className="admin-theme-message" role="status">{query.message}</div>}</>;
}
