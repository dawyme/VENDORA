export type ThemeFamily = 'editorial' | 'bold' | 'minimal' | 'marketplace' | 'gallery' | 'dashboard' | 'dark' | 'playful' | 'clinical' | 'retro' | 'magazine' | 'service';
export type ThemeHeader = 'classic' | 'centered' | 'split' | 'utility' | 'minimal';
export type ThemeHero = 'split' | 'overlay' | 'center' | 'full' | 'stack';
export type ThemeProductLayout = 'grid' | 'masonry' | 'tiles' | 'list' | 'rail';
export type ThemeDetailLayout = 'editorial' | 'bold' | 'minimal' | 'luxury' | 'technical' | 'sport' | 'gallery' | 'casual';
export type ThemeSection = 'hero' | 'featured-products' | 'categories' | 'story' | 'newsletter';
export type ThemeFont = 'serif' | 'sans' | 'display' | 'mono' | 'rounded';

export type ThemePalette = {
  primary: string; accent: string; background: string; surface: string; text: string; muted: string;
};
export type ThemeSampleProduct = {
  slug: string; name: string; description: string; priceMinor: number; currency: string;
  art: string; category: string; compareAtPriceMinor: number | null;
};
export type ThemeManifest = {
  id: string; version: string; name: string; category: string; designStyle: string;
  description: string; designIdentity: string; family: ThemeFamily; layout: string;
  header: ThemeHeader; hero: ThemeHero; productLayout: ThemeProductLayout; detailLayout: ThemeDetailLayout;
  palette: ThemePalette; fonts: { heading: ThemeFont; body: ThemeFont }; motif: string;
  supportedSections: ThemeSection[]; tags: string[]; features: string[];
  sampleStore: { name: string; slug: string; description: string; headline: string; bannerText: string };
  sampleProducts: ThemeSampleProduct[];
};
export type ThemeNavigationItem = { label: string; href: string };
export type ThemeSettings = {
  primaryColor?: string; accentColor?: string; font?: ThemeFont | 'theme';
  logoUrl?: string; bannerText?: string; headline?: string;
  navigation?: ThemeNavigationItem[]; sections?: ThemeSection[];
};
export type ThemeRegistryRow = {
  theme_id: string; name: string; category: string; design_style: string;
  status: 'published' | 'unpublished' | 'archived'; featured: boolean;
  access_tier: 'free' | 'premium';
  current_version: string; tags: string[]; manifest: ThemeManifest;
  updated_at?: string;
};
export type ThemeDraft = {
  store_id: string; theme_id: string; version: string; settings: ThemeSettings;
  status: 'draft' | 'published'; updated_at: string;
};
export type ThemeHistory = {
  id: string; store_id: string; theme_id: string | null; version: string | null;
  settings: ThemeSettings; previous_theme_id: string | null; previous_version: string | null;
  previous_settings: ThemeSettings; action: 'published' | 'rolled_back'; created_at: string;
};

export const THEME_CATALOG_VERSION: string;
export const themes: ThemeManifest[];
export const themeCategories: string[];
export function getTheme(id: string): ThemeManifest | null;
export function listThemes(): ThemeManifest[];
