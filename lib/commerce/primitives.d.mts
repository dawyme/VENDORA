export function parsePriceToMinor(
  input: string,
  options?: { allowEmpty?: boolean },
): { ok: true; value: number | null } | { ok: false; error: string };

export function parsePercentageToBasisPoints(
  input: string,
): { ok: true; value: number } | { ok: false; error: string };

export function slugify(input: string): string;

export function isUuid(value: string | null | undefined): value is string;
