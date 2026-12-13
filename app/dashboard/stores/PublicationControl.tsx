'use client';
import { setStorePublication } from '@/app/actions';
export function PublicationControl({ storeId, slug, published }: { storeId: string; slug: string; published: boolean }) {
  return <form action={setStorePublication} onSubmit={(event) => {
    if (!window.confirm(published ? 'Unpublish this storefront? It will no longer be visible to the public.' : 'Publish this storefront now? Anyone with its public URL will be able to view it.')) event.preventDefault();
  }}><input type="hidden" name="store_id" value={storeId}/><input type="hidden" name="slug" value={slug}/><input type="hidden" name="published" value={String(!published)}/><button className={published ? 'button-outline-danger' : 'button-primary'}>{published ? 'Unpublish store' : 'Publish storefront'} <span>{published ? '↘' : '↗'}</span></button><span className="publish-action-note">{published ? 'You can publish again at any time.' : 'Your store stays in draft until this action.'}</span></form>;
}
