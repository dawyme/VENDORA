import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase/server';
import { isMissingPlatformRpc, readPlatformRole } from '@/lib/platform-admin';
import { isUuid, sanitizeNextError } from '@/lib/commerce/format';
import { buildProductImagePath, MAX_PRODUCT_IMAGE_BYTES, PRODUCT_IMAGES_BUCKET, validateProductImageBytes } from '@/lib/commerce/images';

export async function POST(request: Request) {
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError && !isMissingPlatformRpc(activeError)) {
    return NextResponse.json({ error: 'Unable to verify account access.' }, { status: 500, headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (!activeError && active === false) {
    return NextResponse.json({ error: 'Account suspended.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (await readPlatformRole(client)) {
    return NextResponse.json({ error: 'Platform operators cannot upload merchant images.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const { data: onboarding, error: onboardingError } = await client
    .from('initial_merchant_onboardings')
    .select('organization_id')
    .eq('user_id', user.id)
    .maybeSingle();
  if (onboardingError || !onboarding) {
    return NextResponse.json({ error: 'Merchant organization required.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const { data: membership, error: membershipError } = await client
    .from('organization_members')
    .select('role')
    .eq('user_id', user.id)
    .eq('organization_id', onboarding.organization_id)
    .maybeSingle();
  if (membershipError || !membership || !['owner', 'admin'].includes(membership.role)) {
    return NextResponse.json({ error: 'Owner or admin permission required to upload product images.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Invalid upload request.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const productId = String(formData.get('product_id') ?? '').trim();
  const altText = String(formData.get('alt_text') ?? '').trim().slice(0, 200);
  const isPrimary = formData.get('is_primary') === 'true';
  const file = formData.get('file');

  if (!isUuid(productId)) {
    return NextResponse.json({ error: 'Valid product ID required.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Choose an image file to upload.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (file.size <= 0 || file.size > MAX_PRODUCT_IMAGE_BYTES) {
    return NextResponse.json({ error: 'Image must be between 1 byte and 5 MB.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const { data: product, error: productError } = await client
    .from('merchant_products')
    .select('id, organization_id')
    .eq('id', productId)
    .eq('organization_id', onboarding.organization_id)
    .maybeSingle();
  if (productError || !product) {
    return NextResponse.json({ error: 'Product not found in your organization.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateProductImageBytes(file.type, bytes);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }

  // Pre-check quota before pushing bytes into storage; attach_product_image re-checks transactionally.
  const { data: planSummary, error: planError } = await client.rpc('merchant_plan_summary');
  if (planError || !planSummary) {
    return NextResponse.json({ error: 'Plan storage limit could not be verified.' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const storageLimitMb = Number(planSummary?.limits?.storage_mb);
  const storageUsedBytes = Number(planSummary?.usage?.storage_bytes ?? 0);
  if (!Number.isInteger(storageLimitMb) || storageLimitMb < 0 || storageUsedBytes + bytes.byteLength > storageLimitMb * 1024 * 1024) {
    return NextResponse.json({ error: 'Plan storage limit reached.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const storagePath = buildProductImagePath(onboarding.organization_id, productId, randomUUID(), validation.format.extension);
  const { error: uploadError } = await client.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .upload(storagePath, bytes, {
      contentType: validation.format.mimeType,
      upsert: false,
      cacheControl: '300',
    });

  if (uploadError) {
    return NextResponse.json({ error: 'Could not upload image to private storage.' }, { status: 502, headers: { 'Cache-Control': 'private, no-store' } });
  }

  const { data: imageId, error: attachError } = await client.rpc('attach_product_image', {
    p_organization_id: onboarding.organization_id,
    p_product_id: productId,
    p_storage_path: storagePath,
    p_mime_type: validation.format.mimeType,
    p_file_size_bytes: bytes.byteLength,
    p_alt_text: altText,
    p_is_primary: isPrimary,
  });

  if (attachError || !imageId) {
    // Clean up orphaned object if DB quota or validation rejected attachment.
    await client.storage.from(PRODUCT_IMAGES_BUCKET).remove([storagePath]);
    return NextResponse.json(
      { error: sanitizeNextError(attachError, 'Could not save product image record.') },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  return NextResponse.json(
    { id: imageId, mime_type: validation.format.mimeType, file_size_bytes: bytes.byteLength },
    { status: 201, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
