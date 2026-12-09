/** A configured origin is a trust boundary for authentication links and redirects. */
export function siteOrigin() {
  const raw = process.env.NEXT_PUBLIC_SITE_URL;
  if (!raw) throw new Error('NEXT_PUBLIC_SITE_URL must be configured.');
  let url;
  try { url = new URL(raw); } catch { throw new Error('NEXT_PUBLIC_SITE_URL must be an absolute URL.'); }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local && process.env.NODE_ENV !== 'production')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('NEXT_PUBLIC_SITE_URL must be an HTTPS origin (HTTP localhost is allowed only in development).');
  }
  return url.origin;
}
