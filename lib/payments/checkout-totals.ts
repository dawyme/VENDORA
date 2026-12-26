export type CheckoutTotalLine = { variant_id: string; quantity: number };
export type CheckoutTotalVariant = { currency: string; price_minor: number | null };
export type CheckoutTotalShipping = { code: string; rate_minor: number; currency: string };

/** Calculate an estimate without ever adding minor units across currencies. */
export function checkoutTotals<T extends { variant: CheckoutTotalVariant }>({
  lines, variantMap, shippingCode, shippingMethods, taxRateBps,
}: {
  lines: CheckoutTotalLine[];
  variantMap: Map<string, T>;
  shippingCode: string;
  shippingMethods: CheckoutTotalShipping[];
  taxRateBps: number;
}) {
  const cartCurrencies = new Set(lines.map((line) => variantMap.get(line.variant_id)?.variant.currency).filter((value): value is string => Boolean(value)));
  const currency = cartCurrencies.size === 1 ? Array.from(cartCurrencies)[0] : null;
  const subtotalMinor = currency ? lines.reduce((sum, line) => {
    const entry = variantMap.get(line.variant_id);
    return sum + (entry?.variant.price_minor ?? 0) * line.quantity;
  }, 0) : 0;
  const selectedShipping = shippingMethods.find((method) => method.code === shippingCode);
  const shipping = selectedShipping?.currency === currency ? selectedShipping : undefined;
  const taxMinor = currency ? Math.floor(subtotalMinor * taxRateBps / 10000) : 0;
  const totalMinor = subtotalMinor + (shipping?.rate_minor ?? 0) + taxMinor;
  const currencyMismatch = lines.length > 0 && (!currency || Boolean(selectedShipping && selectedShipping.currency !== currency));
  return { currency, subtotalMinor, shipping, taxMinor, totalMinor, currencyMismatch };
}
