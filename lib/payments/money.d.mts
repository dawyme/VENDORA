export declare const ZERO_DECIMAL_CURRENCIES: Set<string>;
export declare function currencyExponent(currency: string): number;
export declare function minorToDecimal(amountMinor: number, currency: string): string;
export declare function decimalToMinor(value: unknown, currency: string): number | null;
