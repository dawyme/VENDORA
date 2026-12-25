'use client';

/* eslint-disable @next/next/no-img-element */
import { useState } from 'react';
import { ThemeArtwork } from './ThemeArtwork';

export function SafeThemeImage({ src, alt, art = 'box', motif = 'general', className = '', eager = false }: {
  src?: string | null; alt: string; art?: string; motif?: string; className?: string; eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <ThemeArtwork art={art} motif={motif} name={alt} className={className} />;
  return <img className={className} src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setFailed(true)} />;
}
