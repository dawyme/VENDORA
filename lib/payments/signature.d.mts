export declare function sha256Hex(value: string): string;
export declare function md5Hex(value: string): string;
export declare function signWebhookPayload(secret: string, timestamp: number | string, rawBody: string): string;
export declare function buildSignedHeader(secret: string, timestamp: number | string, rawBody: string): string;
export declare function parseSignedHeader(header: unknown): { timestamp: number; signatures: string[] } | null;
export declare function constantTimeEqual(left: unknown, right: unknown): boolean;
export declare function verifySignedWebhook(input: {
  secret?: string | null;
  header?: string | null;
  rawBody: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): { ok: boolean; reason?: string; timestamp?: number };
export declare function hmacDigest(secret: string, payload: string, algorithm?: string, encoding?: 'hex' | 'base64'): string;
export declare function verifyRawHmac(input: {
  secret?: string | null;
  signature?: string | null;
  rawBody: string;
  algorithm?: string;
  encoding?: 'hex' | 'base64';
  prefix?: string;
  signedPayload?: string;
}): boolean;
export declare function withinReplayWindow(timestamp: unknown, toleranceSeconds?: number, nowSeconds?: number): boolean;
export declare function adyenHmacPayload(item: Record<string, unknown>): string;
export declare function verifyAdyenHmac(input: { hexKey?: string | null; signature?: string | null; item: Record<string, unknown> }): boolean;
export declare function verifyRapydHmac(input: {
  secretKey?: string | null;
  accessKey?: string | null;
  urlPath?: string | null;
  salt?: string | null;
  timestamp?: string | number | null;
  signature?: string | null;
  rawBody: string;
}): boolean;
export declare function verifyNuveiDigest(input: {
  secret?: string | null;
  signature?: string | null;
  timestamp?: string | number | null;
  rawBody: string;
}): boolean;
export declare function verifyAuthorizeNetHmac(input: { signatureKey?: string | null; signature?: string | null; rawBody: string }): boolean;
export declare function verifyWiPayRedirectHash(input: { transactionId?: string | null; total?: string | null; apiKey?: string | null; hash?: string | null }): boolean;
