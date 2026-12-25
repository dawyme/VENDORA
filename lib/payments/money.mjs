/** Currency minor-unit helpers shared by server adapters and automated tests. */
export const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG',
  'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

export function currencyExponent(currency) {
  return ZERO_DECIMAL_CURRENCIES.has(String(currency ?? '').toUpperCase()) ? 0 : 2;
}

export function minorToDecimal(amountMinor, currency) {
  if (!Number.isSafeInteger(amountMinor)) throw new Error('Amount must be a safe integer in minor units.');
  const exponent = currencyExponent(currency);
  return (amountMinor / (10 ** exponent)).toFixed(exponent);
}

export function decimalToMinor(value, currency) {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const exponent = currencyExponent(currency);
  const [whole, fraction = ''] = text.split('.');
  const padded = fraction.padEnd(exponent, '0').slice(0, exponent);
  const minor = Number(`${whole}${padded}`);
  return Number.isSafeInteger(minor) ? minor : null;
}
