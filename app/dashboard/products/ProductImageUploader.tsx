'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function ProductImageUploader({
  productId,
  disabled = false,
}: {
  productId: string;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [altText, setAltText] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [status, setStatus] = useState<{ kind: 'idle' | 'uploading' | 'error' | 'success'; message?: string }>({ kind: 'idle' });

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem('file') as HTMLInputElement | null;
    const file = fileInput?.files?.[0];
    if (!file) {
      setStatus({ kind: 'error', message: 'Choose a JPEG, PNG, or WebP image file.' });
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setStatus({ kind: 'error', message: 'Only JPEG, PNG, and WebP images are permitted. SVG files are blocked.' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setStatus({ kind: 'error', message: 'Image must be 5 MB or smaller.' });
      return;
    }

    setStatus({ kind: 'uploading', message: 'Validating and uploading to private storage…' });
    const body = new FormData();
    body.set('product_id', productId);
    body.set('alt_text', altText);
    body.set('is_primary', String(isPrimary));
    body.set('file', file);

    try {
      const response = await fetch('/api/commerce/product-images', { method: 'POST', body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setStatus({ kind: 'error', message: payload.error || 'Image upload failed.' });
        return;
      }
      setStatus({ kind: 'success', message: 'Image uploaded securely to private product-images storage.' });
      setAltText('');
      setIsPrimary(false);
      form.reset();
      router.refresh();
    } catch {
      setStatus({ kind: 'error', message: 'Network error during upload.' });
    }
  }

  return (
    <form onSubmit={onSubmit} className="commerce-upload-form">
      <div className="field-grid two-col">
        <label className="field-wide">
          Image file (JPEG, PNG, or WebP · max 5 MB · no SVG)
          <input name="file" type="file" accept="image/jpeg,image/png,image/webp" required disabled={disabled || status.kind === 'uploading'} />
        </label>
        <label>
          Alt text <span className="field-aside">Optional, max 200 chars</span>
          <input
            type="text"
            maxLength={200}
            value={altText}
            onChange={(event) => setAltText(event.target.value)}
            placeholder="Describe the product image"
            disabled={disabled || status.kind === 'uploading'}
          />
        </label>
        <label className="commerce-checkbox-label">
          <input
            type="checkbox"
            checked={isPrimary}
            onChange={(event) => setIsPrimary(event.target.checked)}
            disabled={disabled || status.kind === 'uploading'}
          />
          <span>Set as primary product image</span>
        </label>
      </div>
      <div className="commerce-upload-footer">
        <small>Stored exclusively in the private <code>product-images</code> bucket. Draft and archived product images are never exposed publicly.</small>
        <button type="submit" className="button-secondary" disabled={disabled || status.kind === 'uploading'}>
          {status.kind === 'uploading' ? 'Uploading…' : 'Upload image'}
        </button>
      </div>
      {status.message && (
        <p className={`commerce-inline-status is-${status.kind}`} role="status">
          {status.message}
        </p>
      )}
    </form>
  );
}
