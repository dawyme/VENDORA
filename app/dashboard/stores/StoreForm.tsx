import { saveStore } from '@/app/actions';

type StoreValues = {
  id?: string; name?: string; slug?: string; description?: string; logo_url?: string | null;
  primary_color?: string; accent_color?: string; theme_key?: string; homepage_sections?: Array<{ type?: string }>;
  seo_title?: string; seo_description?: string;
};
const sectionOptions = [
  ['hero', 'Hero introduction'], ['featured-products', 'Featured products'], ['story', 'Brand story'], ['newsletter', 'Newsletter sign-up'],
] as const;

export function StoreForm({ store }: { store?: StoreValues }) {
  const selected = new Set(store?.homepage_sections?.map((section) => section.type) ?? ['hero', 'featured-products', 'story']);
  return <form action={saveStore} className="store-form">
    {store?.id && <input type="hidden" name="store_id" value={store.id} />}
    <div className="form-section-title"><span>01</span><div><h3>Store identity</h3><p>Give your storefront a name and its own address.</p></div></div>
    <div className="form-fields two-col">
      <label>Store name<input name="name" defaultValue={store?.name ?? ''} minLength={2} maxLength={100} placeholder="Juniper & Co." required /></label>
      <label>Store URL slug<div className="slug-input"><span>vendora.store/s/</span><input name="slug" defaultValue={store?.slug ?? ''} pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={3} maxLength={48} placeholder="juniper-co" required /></div></label>
      <label className="wide-field">Short description<textarea name="description" defaultValue={store?.description ?? ''} maxLength={1000} rows={3} placeholder="A few words about what makes your shop yours." /></label>
      <label className="wide-field">Logo URL <span className="label-note">Optional · secure image URL</span><input name="logo_url" type="url" defaultValue={store?.logo_url ?? ''} placeholder="https://example.com/your-logo.png" /></label>
    </div>
    <div className="form-section-title"><span>02</span><div><h3>Brand and theme</h3><p>Choose a polished starting point. Change it whenever you like.</p></div></div>
    <div className="theme-picker">
      {[
        ['botanical', 'Botanical', 'Warm, natural, considered'], ['atelier', 'Atelier', 'Editorial, product-led'], ['horizon', 'Horizon', 'Airy, confident, modern'],
      ].map(([key, title, sub]) => <label className={`theme-choice ${store?.theme_key === key || (!store?.theme_key && key === 'botanical') ? 'chosen' : ''}`} key={key}><input type="radio" name="theme_key" value={key} defaultChecked={store?.theme_key === key || (!store?.theme_key && key === 'botanical')} /><span className={`theme-swatch theme-${key}`}><i></i><i></i><i></i></span><strong>{title}</strong><small>{sub}</small></label>)}
    </div>
    <div className="form-fields two-col color-fields">
      <label>Primary brand color<input className="color-input" type="color" name="primary_color" defaultValue={store?.primary_color ?? '#183d2c'} /></label>
      <label>Accent color<input className="color-input" type="color" name="accent_color" defaultValue={store?.accent_color ?? '#d4f277'} /></label>
    </div>
    <div className="form-section-title"><span>03</span><div><h3>Homepage and discovery</h3><p>Arrange the foundations of your public homepage. A full visual editor is not included yet.</p></div></div>
    <div className="section-checks">{sectionOptions.map(([key, label]) => <label key={key}><input type="checkbox" name="sections" value={key} defaultChecked={selected.has(key)} /><span>{label}</span></label>)}</div>
    <div className="form-fields two-col seo-fields">
      <label>Search title <span className="label-note">Up to 70 characters</span><input name="seo_title" maxLength={70} defaultValue={store?.seo_title ?? ''} placeholder="Shop Juniper & Co." /></label>
      <label>Search description <span className="label-note">Up to 200 characters</span><textarea name="seo_description" maxLength={200} rows={2} defaultValue={store?.seo_description ?? ''} placeholder="A short introduction for search and social sharing." /></label>
    </div>
    <div className="form-submit"><span>Changes save as a draft. Publish when everything looks right.</span><button className="dash-primary">Save draft <span>↗</span></button></div>
  </form>;
}
