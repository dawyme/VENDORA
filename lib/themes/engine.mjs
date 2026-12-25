import { getTheme, listThemes, themeCategories } from './catalog.mjs';

export const THEME_VERSION = '1.0.0';
export const THEME_SECTIONS = ['hero', 'featured-products', 'categories', 'story', 'newsletter'];
export const THEME_FONTS = ['serif', 'sans', 'display', 'mono', 'rounded'];
export const THEME_FAMILIES = ['editorial', 'bold', 'minimal', 'marketplace', 'gallery', 'dashboard', 'dark', 'playful', 'clinical', 'retro', 'magazine', 'service'];
export const THEME_HEADERS = ['classic', 'centered', 'split', 'utility', 'minimal'];
export const THEME_HEROES = ['split', 'overlay', 'center', 'full', 'stack'];
export const THEME_PRODUCT_LAYOUTS = ['grid', 'masonry', 'tiles', 'list', 'rail'];
export const THEME_DETAIL_LAYOUTS = ['editorial', 'bold', 'minimal', 'luxury', 'technical', 'sport', 'gallery', 'casual'];
export const LEGACY_THEME_KEYS = ['botanical', 'atelier', 'horizon'];

const manifestKeys = new Set([
  'id', 'version', 'name', 'category', 'designStyle', 'description', 'designIdentity',
  'family', 'layout', 'header', 'hero', 'productLayout', 'detailLayout', 'palette', 'fonts',
  'motif', 'supportedSections', 'tags', 'features', 'sampleStore', 'sampleProducts',
]);
const settingKeys = new Set(['primaryColor', 'accentColor', 'font', 'logoUrl', 'bannerText', 'headline', 'navigation', 'sections']);
const hex = /^#[0-9a-fA-F]{6}$/;
const idPattern = /^[a-z][a-z0-9-]{2,63}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;
const safeText = (value, max = 500) => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneOf = (value, values) => values.includes(value);

export class ThemeValidationError extends Error {
  constructor(message, issues = []) {
    super(message);
    this.name = 'ThemeValidationError';
    this.issues = issues;
  }
}

function fail(message, issues = []) { throw new ThemeValidationError(message, issues); }
function check(condition, message, issues) { if (!condition) fail(message, issues); }

/** Reject hidden executable keys and active-content strings before JSON is persisted. */
export function assertSafeThemeJson(value, path = 'manifest') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeThemeJson(item, `${path}[${index}]`));
    return;
  }
  if (!plainObject(value)) {
    check(typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null,
      `${path} contains an unsupported value`, [path]);
    if (typeof value === 'string') {
      check(!/javascript\s*:|<script|data:text\/html/i.test(value), `${path} contains active content`, [path]);
    }
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    check(!/^(script|javascript|on\w+|srcdoc|html)$/i.test(key), `${path}.${key} is not an allowed field`, [`${path}.${key}`]);
    assertSafeThemeJson(item, `${path}.${key}`);
  }
}

/** Validate and normalize a declarative manifest. Unknown fields are rejected. */
export function normalizeThemeManifest(input) {
  const issues = [];
  try {
    // Registry rows may augment a manifest with non-executable catalog metadata.
    // Remove only those two known fields; every other unknown field is still rejected.
    if (plainObject(input)) {
      input = { ...input };
      delete input.access_tier;
      delete input.featured;
    }
    check(plainObject(input), 'Theme manifest must be a JSON object', issues);
    assertSafeThemeJson(input);
    for (const key of Object.keys(input)) check(manifestKeys.has(key), `Unknown manifest field: ${key}`, [`${key}`]);
    for (const key of ['id', 'version', 'name', 'category', 'designStyle', 'description', 'designIdentity', 'family', 'layout', 'header', 'hero', 'productLayout', 'detailLayout', 'motif']) {
      check(typeof input[key] === 'string' && input[key].length > 0, `Manifest ${key} is required`, [key]);
    }
    check(idPattern.test(input.id), 'Theme ID must be a safe lowercase identifier', ['id']);
    check(versionPattern.test(input.version), 'Theme version must use major.minor.patch', ['version']);
    check(input.name.length >= 2 && input.name.length <= 80, 'Theme name must be 2–80 characters', ['name']);
    check(input.category.length <= 60 && input.designStyle.length <= 80 && input.designIdentity.length <= 160, 'Theme identity text is too long', ['identity']);
    check(input.description.length <= 500, 'Theme description is too long', ['description']);
    check(oneOf(input.family, THEME_FAMILIES), 'Unsupported theme layout family', ['family']);
    check(/^[a-z][a-z0-9-]{2,80}$/.test(input.layout), 'Unsupported theme layout identifier', ['layout']);
    check(oneOf(input.header, THEME_HEADERS), 'Unsupported header layout', ['header']);
    check(oneOf(input.hero, THEME_HEROES), 'Unsupported hero layout', ['hero']);
    check(oneOf(input.productLayout, THEME_PRODUCT_LAYOUTS), 'Unsupported product layout', ['productLayout']);
    check(oneOf(input.detailLayout, THEME_DETAIL_LAYOUTS), 'Unsupported product detail layout', ['detailLayout']);
    check(plainObject(input.palette), 'Theme palette is required', ['palette']);
    for (const key of ['primary', 'accent', 'background', 'surface', 'text', 'muted']) check(hex.test(input.palette?.[key] ?? ''), `Palette ${key} must be a hex colour`, [`palette.${key}`]);
    check(plainObject(input.fonts) && oneOf(input.fonts.heading, THEME_FONTS) && oneOf(input.fonts.body, THEME_FONTS), 'Unsupported theme typography', ['fonts']);
    check(Array.isArray(input.supportedSections) && input.supportedSections.length >= 1 && input.supportedSections.length <= 8 && input.supportedSections.every((section) => oneOf(section, THEME_SECTIONS)) && new Set(input.supportedSections).size === input.supportedSections.length, 'Unsupported homepage sections', ['supportedSections']);
    for (const key of ['tags', 'features']) check(Array.isArray(input[key]) && input[key].length <= 12 && input[key].every((item) => safeText(item, 60)), `Theme ${key} must be a bounded string list`, [key]);
    check(plainObject(input.sampleStore), 'Sample store is required', ['sampleStore']);
    for (const key of ['name', 'slug', 'description', 'headline', 'bannerText']) check(safeText(input.sampleStore?.[key], key === 'description' ? 500 : 160), `Sample store ${key} is invalid`, [`sampleStore.${key}`]);
    check(idPattern.test(input.sampleStore?.slug ?? ''), 'Sample store slug is invalid', ['sampleStore.slug']);
    check(Array.isArray(input.sampleProducts) && input.sampleProducts.length >= 1 && input.sampleProducts.length <= 8, 'Sample catalog must contain 1–8 products', ['sampleProducts']);
    input.sampleProducts.forEach((product, index) => {
      const path = `sampleProducts[${index}]`;
      check(plainObject(product), `${path} must be an object`, [path]);
      for (const key of ['slug', 'name', 'description', 'currency', 'art', 'category']) check(safeText(product?.[key], key === 'description' ? 500 : 120), `${path}.${key} is invalid`, [`${path}.${key}`]);
      check(idPattern.test(product.slug), `${path}.slug is invalid`, [`${path}.slug`]);
      check(Number.isSafeInteger(product.priceMinor) && product.priceMinor >= 0, `${path}.priceMinor is invalid`, [`${path}.priceMinor`]);
      check(product.compareAtPriceMinor === null || (Number.isSafeInteger(product.compareAtPriceMinor) && product.compareAtPriceMinor >= 0), `${path}.compareAtPriceMinor is invalid`, [`${path}.compareAtPriceMinor`]);
      check(/^[A-Z]{3}$/.test(product.currency), `${path}.currency is invalid`, [`${path}.currency`]);
      check(/^[a-z][a-z0-9-]{1,40}$/.test(product.art), `${path}.art is invalid`, [`${path}.art`]);
    });
    return JSON.parse(JSON.stringify(input));
  } catch (error) {
    if (error instanceof ThemeValidationError) throw error;
    fail('Invalid theme manifest', issues);
  }
}

function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !/localhost|127\.0\.0\.1/i.test(url.hostname);
  } catch { return false; }
}

/** Validate merchant-controlled presentation settings; no executable JSON is accepted. */
export function normalizeThemeSettings(input, manifest) {
  const normalizedManifest = manifest ? normalizeThemeManifest(manifest) : null;
  const source = input ?? {};
  check(plainObject(source), 'Theme settings must be a JSON object', ['settings']);
  assertSafeThemeJson(source, 'settings');
  for (const key of Object.keys(source)) check(settingKeys.has(key), `Unknown theme setting: ${key}`, [`settings.${key}`]);
  const result = {
    primaryColor: source.primaryColor ?? normalizedManifest?.palette.primary ?? '#183d2c',
    accentColor: source.accentColor ?? normalizedManifest?.palette.accent ?? '#d4f277',
    font: source.font ?? 'theme',
    bannerText: source.bannerText ?? '',
    headline: source.headline ?? '',
    navigation: source.navigation ?? [
      { label: 'Shop', href: '#featured' }, { label: 'Collections', href: '#categories' }, { label: 'Our story', href: '#story' },
    ],
    sections: source.sections ?? normalizedManifest?.supportedSections ?? ['hero', 'featured-products', 'story'],
  };
  check(hex.test(result.primaryColor) && hex.test(result.accentColor), 'Theme colours must be six-digit hex values', ['settings.colors']);
  check(result.font === 'theme' || oneOf(result.font, THEME_FONTS), 'Unsupported theme font', ['settings.font']);
  check(safeText(result.bannerText, 160) && safeText(result.headline, 160), 'Theme banner or headline is invalid', ['settings.copy']);
  if (source.logoUrl !== undefined && source.logoUrl !== null && source.logoUrl !== '') check(safeUrl(source.logoUrl), 'Logo must be a secure HTTPS URL', ['settings.logoUrl']);
  if (source.logoUrl) result.logoUrl = source.logoUrl;
  check(Array.isArray(result.navigation) && result.navigation.length <= 8, 'Navigation must contain at most 8 items', ['settings.navigation']);
  result.navigation = result.navigation.map((item) => {
    check(plainObject(item) && Object.keys(item).every((key) => key === 'label' || key === 'href'), 'Navigation items must contain only label and href', ['settings.navigation']);
    check(safeText(item.label, 40) && item.label.trim().length > 0, 'Navigation label is invalid', ['settings.navigation']);
    check(safeText(item.href, 200) && (item.href.startsWith('#') || (item.href.startsWith('/') && !item.href.startsWith('//'))) && !/javascript:|\/\/|\s/.test(item.href), 'Navigation target is unsafe', ['settings.navigation']);
    return { label: item.label.trim(), href: item.href };
  });
  check(Array.isArray(result.sections) && result.sections.length >= 1 && result.sections.length <= 8 && result.sections.every((section) => oneOf(section, THEME_SECTIONS)) && new Set(result.sections).size === result.sections.length, 'Homepage sections are invalid', ['settings.sections']);
  if (normalizedManifest) result.sections = result.sections.filter((section) => normalizedManifest.supportedSections.includes(section));
  check(result.sections.length > 0, 'At least one supported homepage section is required', ['settings.sections']);
  return JSON.parse(JSON.stringify(result));
}

export function themeStyle(manifest, settings = {}) {
  // Catalog rows may carry registry-only metadata alongside a valid manifest.
  // Keep that metadata out of the strict declarative manifest validator.
  const manifestInput = { ...manifest };
  delete manifestInput.access_tier;
  delete manifestInput.featured;
  const normalized = settings && Object.keys(settings).length ? settings : normalizeThemeSettings({}, manifestInput);
  const fonts = {
    serif: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
    sans: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    display: '"Arial Black", "Helvetica Neue", Arial, sans-serif',
    mono: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
    rounded: '"Avenir Next", "Trebuchet MS", ui-rounded, system-ui, sans-serif',
  };
  const heading = normalized.font === 'theme' || !normalized.font ? fonts[manifest.fonts.heading] : fonts[normalized.font];
  const body = normalized.font === 'theme' || !normalized.font ? fonts[manifest.fonts.body] : fonts[normalized.font];
  return {
    '--theme-primary': normalized.primaryColor ?? manifest.palette.primary,
    '--theme-accent': normalized.accentColor ?? manifest.palette.accent,
    '--theme-bg': manifest.palette.background,
    '--theme-surface': manifest.palette.surface,
    '--theme-text': manifest.palette.text,
    '--theme-muted': manifest.palette.muted,
    '--theme-heading-font': heading,
    '--theme-body-font': body,
    '--theme-radius': manifest.family === 'minimal' || manifest.family === 'clinical' ? '4px' : manifest.family === 'playful' ? '22px' : '10px',
  };
}

export function resolveTheme(store, additionalManifests = []) {
  if (!store?.theme_id) return { manifest: null, settings: {}, compatible: false, legacy: true };
  const manifest = [...additionalManifests, ...listThemes()].find((entry) => entry.id === store.theme_id) ?? null;
  if (!manifest) return { manifest: null, settings: {}, compatible: false, legacy: false };
  try {
    const normalized = normalizeThemeManifest(manifest);
    const storeSettings = store.theme_settings ?? {
      primaryColor: store.primary_color,
      accentColor: store.accent_color,
      ...(store.logo_url ? { logoUrl: store.logo_url } : {}),
    };
    const settings = normalizeThemeSettings(storeSettings, normalized);
    return { manifest: normalized, settings, compatible: store.theme_version === normalized.version, legacy: false };
  } catch {
    return { manifest: null, settings: {}, compatible: false, legacy: false };
  }
}

export function getPreviewStore(manifest) {
  const normalized = normalizeThemeManifest(manifest);
  const settings = normalizeThemeSettings({
    bannerText: normalized.sampleStore.bannerText,
    headline: normalized.sampleStore.headline,
  }, normalized);
  return {
    name: normalized.sampleStore.name, slug: normalized.sampleStore.slug,
    description: normalized.sampleStore.description, logo_url: null,
    primary_color: normalized.palette.primary, accent_color: normalized.palette.accent,
    theme_key: 'botanical', homepage_sections: normalized.supportedSections.map((type) => ({ type })),
    seo_title: `${normalized.name} sample store`, seo_description: normalized.description,
    theme_id: normalized.id, theme_version: normalized.version, theme_settings: settings,
  };
}

export function getPreviewProducts(manifest) {
  const normalized = normalizeThemeManifest(manifest);
  return normalized.sampleProducts.map((product) => ({
    slug: product.slug, name: product.name, description: product.description,
    price_minor: product.priceMinor, compare_at_price_minor: product.compareAtPriceMinor,
    currency: product.currency, primary_image_id: null, images: [], category: product.category, art: product.art,
    variants: [{ title: 'Standard', price_minor: product.priceMinor, currency: product.currency, availability: 'in_stock', options: {} }],
  }));
}

export function filterThemes(items, { query = '', category = '', style = '', featured = false } = {}) {
  const needle = query.trim().toLowerCase();
  return items.filter((theme) => {
    const haystack = `${theme.name} ${theme.category} ${theme.designStyle} ${theme.tags.join(' ')}`.toLowerCase();
    return (!needle || haystack.includes(needle)) && (!category || theme.category === category)
      && (!style || theme.designStyle === style) && (!featured || theme.featured === true);
  });
}

export function categoryLabel(category) {
  const labels = {
    fashion: 'Fashion & clothing', shoes: 'Shoes & sneakers', electronics: 'Electronics & technology',
    beauty: 'Beauty & cosmetics', health: 'Health & wellness', furniture: 'Furniture & home décor',
    grocery: 'Grocery & supermarkets', food: 'Food & restaurants', automotive: 'Automotive & parts',
    climate: 'Air conditioning & refrigeration', jewelry: 'Jewelry & luxury', watches: 'Watches & accessories',
    sports: 'Sports & fitness', baby: 'Baby & children', toys: 'Toys & games', books: 'Books & stationery',
    art: 'Art & handmade', digital: 'Digital products', pet: 'Pet supplies', general: 'General retail',
  };
  return labels[category] ?? category;
}

export function themeCompatibility(manifest, version) {
  try {
    const normalized = normalizeThemeManifest(manifest);
    return { compatible: normalized.version === version, reason: normalized.version === version ? 'compatible' : `Expected ${normalized.version}, received ${version}` };
  } catch (error) {
    return { compatible: false, reason: error instanceof Error ? error.message : 'Invalid manifest' };
  }
}

export { getTheme, listThemes, themeCategories };
