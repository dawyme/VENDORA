import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase/server';
import { isUuid } from '@/lib/commerce/format';
import { PRODUCT_IMAGES_BUCKET } from '@/lib/commerce/images';

type PublishedImageRef = {
  storage_path: string;
  mime_type: string;
  file_size_bytes: number;
  alt_text: string;
};

export async function GET(_request: Request, context: { params: Promise<{ imageId: string }> }) {
  const { imageId } = await context.params;
  if (!isUuid(imageId)) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const client = await supabase({ readOnly: true });
  // Strictly returns metadata only for published products in published stores of active orgs.
  // Draft, archived, unpublished-store, and suspended-org assets always return null.
  const { data, error } = await client.rpc('get_published_product_image_ref', { p_image_id: imageId });
  const image = data as PublishedImageRef | null;
  if (error || !image || !image.storage_path) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  // Private bucket read authorized solely by the storage.objects RLS policy
  // public.is_published_product_image_path(name); no service-role key is used.
  const { data: blob, error: downloadError } = await client.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .download(image.storage_path);

  if (downloadError || !blob) {
    return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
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
      'Cache-Control': 'no-store',
    },
  });
}
