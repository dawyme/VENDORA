export function sha256Hex(value: string): string;
export function signWebhookPayload(secret: string, timestamp: number, rawBody: string): string;
export function buildSignedHeader(secret: string, timestamp: number, rawBody: string): string;
export function parseSignedHeader(header: string | null | undefined): { timestamp: number; signatures: string[] } | null;
export function verifySignedWebhook(options: {
  secret: string | null | undefined;
  header: string | null | undefined;
  rawBody: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): { ok: true; timestamp: number } | { ok: false; reason: string };
