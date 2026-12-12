import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function supabase({ readOnly = false }: { readOnly?: boolean } = {}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase is not configured. See .env.example.');
  const jar = await cookies();
  return createServerClient(url, key, { cookies: {
    getAll: () => jar.getAll(),
    setAll: (items) => { if (!readOnly) items.forEach(({ name, value, options }) => jar.set(name, value, options)); },
  }});
}
