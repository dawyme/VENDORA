import { NextResponse, type NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase/server';
import { siteOrigin } from '@/lib/site-url.mjs';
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
    if (!error) return redirectWithoutCaching(new URL(destination, siteOrigin()));
  }
  return redirectWithoutCaching(new URL('/login?message=The+link+is+invalid+or+expired.', siteOrigin()));
}
