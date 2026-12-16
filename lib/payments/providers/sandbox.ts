import 'server-only';
import { randomUUID } from 'node:crypto';
import { canonicalPaymentOrigin, getSandboxWebhookSecret, isProductionEnvironment } from '../config';
import { buildSignedHeader, verifySignedWebhook } from '../signature.mjs';
import type {
  AdapterContext,
  CreatedPaymentSession,
  PaymentProviderAdapter,
  PaymentSessionRequest,
  RefundRequest,
  VerifiedWebhookEvent,
} from '../types';

export type SandboxSignedEvent = { rawBody: string; header: string; eventId: string; eventType: string };

function sign(payload: Record<string, unknown>): SandboxSignedEvent {
  const secret = getSandboxWebhookSecret();
  if (!secret) throw new Error('The sandbox payment simulator is not configured.');
  const rawBody = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    rawBody,
    header: buildSignedHeader(secret, timestamp, rawBody),
    eventId: String(payload.id),
    eventType: String(payload.type),
  };
}

/**
 * Build a provider-style signed event for the DEV/Preview simulator. This is NOT
 * a real payment: no money moves and the resulting records are labelled sandbox.
 * The event still passes the same HMAC verification and database processing path
 * as a live provider event.
 */
export function buildSandboxPaymentEvent(input: {
  paymentSessionId: string;
  providerSessionId: string;
  amountMinor: number;
  currency: string;
  eventType?: 'sandbox.payment.succeeded' | 'sandbox.payment.failed';
  connectionId?: string | null;
  walletCode?: string | null;
  flowType?: string | null;
}): SandboxSignedEvent {
  const eventType = input.eventType ?? 'sandbox.payment.succeeded';
  return sign({
    id: `evt_sbx_${randomUUID()}`,
    type: eventType,
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: input.providerSessionId,
        object: 'checkout.session',
        amount_total: input.amountMinor,
        amount_received: eventType === 'sandbox.payment.succeeded' ? input.amountMinor : 0,
        currency: input.currency.toLowerCase(),
        payment_status: eventType === 'sandbox.payment.succeeded' ? 'paid' : 'unpaid',
        metadata: {
          payment_session_id: input.paymentSessionId,
          simulation: 'true',
          connection_id: input.connectionId ?? '',
          wallet_code: input.walletCode ?? '',
          flow_type: input.flowType ?? '',
          provider_mode: 'test',
        },
      },
    },
  });
}

export function buildSandboxRefundEvent(input: {
  refundId: string;
  providerRefundId: string;
  amountMinor: number;
  currency: string;
}): SandboxSignedEvent {
  return sign({
    id: `evt_sbx_${randomUUID()}`,
    type: 'sandbox.refund.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: input.providerRefundId,
        object: 'refund',
        amount: input.amountMinor,
        currency: input.currency.toLowerCase(),
        status: 'succeeded',
        metadata: { refund_id: input.refundId, provider_refund_id: input.providerRefundId, simulation: 'true' },
      },
    },
  });
}

/**
 * Explicitly non-live provider simulator for isolated DEV/Preview deployments.
 * It is disabled whenever VERCEL_ENV/NODE_ENV is production.
 */
export function makeSandboxAdapter(context: AdapterContext = {}): PaymentProviderAdapter {
  return {
    code: 'sandbox',
    label: 'Sandbox simulator (no real payment)',
    isConfigured: () => !isProductionEnvironment() && Boolean(getSandboxWebhookSecret()),
    configurationReason: () => getSandboxWebhookSecret() && !isProductionEnvironment()
      ? null
      : 'Set VENDORA_PAYMENTS_SANDBOX=true and VENDORA_SANDBOX_WEBHOOK_SECRET in a non-production environment.',
    verifyWebhook: async (rawBody: string, headers: Headers): Promise<VerifiedWebhookEvent | null> => {
      const secret = getSandboxWebhookSecret();
      if (!secret || isProductionEnvironment()) return null;
      const result = verifySignedWebhook({ secret, header: headers.get('x-vendora-signature'), rawBody });
      if (!result.ok) return null;
      try {
        const payload = JSON.parse(rawBody) as Record<string, unknown>;
        const eventId = typeof payload.id === 'string' ? payload.id.trim() : '';
        const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
        if (!eventId || !eventType || eventId.length > 255 || eventType.length > 120) return null;
        return { eventId, eventType, payload, connectionId: context.connectionId ?? null };
      } catch {
        return null;
      }
    },
    createSession: async (request: PaymentSessionRequest): Promise<CreatedPaymentSession> => {
      const origin = canonicalPaymentOrigin();
      if (!origin) throw new Error('A canonical site origin is required for payment redirects.');
      if (!getSandboxWebhookSecret() || isProductionEnvironment()) throw new Error('The sandbox payment simulator is not configured.');
      const providerSessionId = `cs_sbx_${randomUUID()}`;
      return {
        providerSessionId,
        checkoutUrl: `${origin}/checkout/${request.checkoutToken}/sandbox`,
        providerPaymentIntentId: `pi_sbx_${randomUUID()}`,
      };
    },
    createRefund: async (request: RefundRequest): Promise<{ providerRefundId: string }> => {
      if (!getSandboxWebhookSecret() || isProductionEnvironment()) throw new Error('The sandbox payment simulator is not configured.');
      if (!request.refundId || request.amountMinor <= 0) throw new Error('Invalid sandbox refund request.');
      return { providerRefundId: `re_sbx_${randomUUID()}` };
    },
  };
}

export const sandboxProvider = makeSandboxAdapter();
