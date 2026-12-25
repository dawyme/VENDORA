import type { ReactNode } from 'react';
import './admin-premium.css';
import './theme-admin.css';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { AdminShell } from './AdminShell';
export const dynamic = 'force-dynamic';
export default async function PlatformAdminLayout({ children }: { children: ReactNode }) {
  const { user, role } = await requirePlatformAdmin();
  return <AdminShell email={user.email ?? 'Platform administrator'} role={role}>{children}</AdminShell>;
}
