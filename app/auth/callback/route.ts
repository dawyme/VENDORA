import { NextResponse, type NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase/server';
import { siteOrigin } from '@/lib/site-url.mjs';
import { isMissingPlatformRpc } from '@/lib/platform-admin';
function redirectWithoutCaching(url: URL) {
  const response = NextResponse.redirect(url);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const destination = request.nextUrl.searchParams.get('next') === 'reset-password' ? '/reset-password' : '/dashboard';
  if (code) {
    const client = await supabase();
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (!error) {
      if (destination !== '/reset-password') {
        const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
        if (activeError && !isMissingPlatformRpc(activeError)) return redirectWithoutCaching(new URL('/login?message=Unable+to+verify+account+access.', siteOrigin()));
        if (!activeError && active === false) {
          await client.auth.signOut();
          return redirectWithoutCaching(new URL('/login?message=This+account+is+suspended.', siteOrigin()));
        }
        const { data: role, error: roleError } = await client.rpc('platform_my_role');
        if (roleError && !isMissingPlatformRpc(roleError)) return redirectWithoutCaching(new URL('/login?message=Unable+to+verify+workspace+access.', siteOrigin()));
        if (role === 'SUPER_ADMIN' || role === 'PLATFORM_ADMIN') return redirectWithoutCaching(new URL('/admin', siteOrigin()));
      }
      return redirectWithoutCaching(new URL(destination, siteOrigin()));
    }
  }
  return redirectWithoutCaching(new URL('/login?message=The+link+is+invalid+or+expired.', siteOrigin()));
}
