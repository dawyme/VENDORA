import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase/server';
import { isUuid } from '@/lib/commerce/format';
import { PRODUCT_IMAGES_BUCKET } from '@/lib/commerce/images';

export async function GET(_request: Request, context: { params: Promise<{ imageId: string }> }) {
  const { imageId } = await context.params;
  if (!isUuid(imageId)) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) {
    return new NextResponse('Unauthorized', { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  }

  // Enforced by product_images RLS (active org member only; cross-tenant & suspended return null).
  const { data: image, error } = await client
    .from('product_images')
    .select('storage_path, mime_type, file_size_bytes')
    .eq('id', imageId)
    .maybeSingle();

  if (error || !image) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const { data: blob, error: downloadError } = await client.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .download(image.storage_path);

  if (downloadError || !blob) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      'Content-Type': image.mime_type,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': 'private, no-store',
    },
  });
}
