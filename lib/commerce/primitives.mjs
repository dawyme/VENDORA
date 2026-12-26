/** Parse a decimal money string (e.g. "19.99") into exact integer minor units without floating-point drift. */
export function parsePriceToMinor(input, { allowEmpty = false } = {}) {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) {
    return allowEmpty ? { ok: true, value: null } : { ok: false, error: 'Enter a valid price.' };
  }
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: 'Enter a non-negative amount with up to 2 decimal places.' };
  }
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const minor = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return { ok: false, error: 'Amount is out of range.' };
  }
  return { ok: true, value: minor };
}

/** Parse a percentage into exact basis points (0.01% = 1 bp). */
export function parsePercentageToBasisPoints(input) {
  const trimmed = String(input ?? '').trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: 'Enter a percentage from 0.01 to 100 with up to 2 decimal places.' };
  }
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const value = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(value) || value < 1 || value > 10000) {
    return { ok: false, error: 'Enter a percentage from 0.01 to 100.' };
  }
  return { ok: true, value };
}

export function slugify(input) {
  const cleaned = String(input ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
  return cleaned || 'item';
}

export function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
