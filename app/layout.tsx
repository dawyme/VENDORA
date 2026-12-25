import type { Metadata } from 'next';
import './globals.css';
import './theme-engine.css';
import './dashboard/stores/theme-manager.css';
import { SiteChrome } from './SiteChrome';
import { supabase } from '@/lib/supabase/server';

export const metadata: Metadata = { title: 'VENDORA — Your Business. Your Store. Your World.', description: 'A new home for ambitious businesses.' };

async function hasSession() {
  try {
    const client = await supabase({ readOnly: true });
    const { data } = await client.auth.getUser();
    return Boolean(data.user);
  } catch {
    return false;
  }
}

export default async function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  const signedIn = await hasSession();
  return <html lang="en"><body><SiteChrome signedIn={signedIn}>{children}</SiteChrome></body></html>;
}
