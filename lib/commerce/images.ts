export const PRODUCT_IMAGES_BUCKET = 'product-images';
export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_PRODUCT_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export type VerifiedImageFormat = {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
};

/** Detect image type strictly from leading magic bytes; never trust filenames or headers. */
export function sniffImageFormat(bytes: Uint8Array): VerifiedImageFormat | null {
  if (bytes.byteLength < 12) return null;

  // Explicitly reject SVG/HTML/XML payloads even if disguised with an image header extension.
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 256))).trimStart().toLowerCase();
  if (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.startsWith('<!doctype html') || headText.includes('<svg')) {
    return null;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }

  // WebP: RIFF ???? WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { mimeType: 'image/webp', extension: 'webp' };
  }

  return null;
}

export function validateProductImageBytes(
  declaredMime: string,
  bytes: Uint8Array,
): { ok: true; format: VerifiedImageFormat } | { ok: false; error: string } {
  if (bytes.byteLength <= 0) {
    return { ok: false, error: 'Image file is empty.' };
  }
  if (bytes.byteLength > MAX_PRODUCT_IMAGE_BYTES) {
    return { ok: false, error: 'Image exceeds the 5 MB maximum size.' };
  }
  const normalizedDeclared = declaredMime.trim().toLowerCase();
  if (normalizedDeclared === 'image/svg+xml') {
    return { ok: false, error: 'SVG files are not permitted.' };
  }
  if (!ALLOWED_PRODUCT_IMAGE_MIMES.has(normalizedDeclared)) {
    return { ok: false, error: 'Only JPEG, PNG, and WebP images are permitted.' };
  }
  const sniffed = sniffImageFormat(bytes);
  if (!sniffed) {
    return { ok: false, error: 'File contents do not match a valid JPEG, PNG, or WebP image.' };
  }
  if (sniffed.mimeType !== normalizedDeclared) {
    return { ok: false, error: 'Declared file type does not match the actual image contents.' };
  }
  return { ok: true, format: sniffed };
}

export function buildProductImagePath(organizationId: string, productId: string, imageUuid: string, extension: VerifiedImageFormat['extension']): string {
  const path = `${organizationId.toLowerCase()}/${productId.toLowerCase()}/${imageUuid.toLowerCase()}.${extension}`;
  if (!isValidProductImagePath(path, organizationId, productId)) {
    throw new Error('Generated storage path failed validation.');
  }
  return path;
}

const IMAGE_PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export function isValidProductImagePath(path: string, organizationId?: string, productId?: string): boolean {
  if (!IMAGE_PATH_RE.test(path)) return false;
  const [org, prod] = path.split('/');
  if (organizationId && org !== organizationId.toLowerCase()) return false;
  if (productId && prod !== productId.toLowerCase()) return false;
  return true;
}
