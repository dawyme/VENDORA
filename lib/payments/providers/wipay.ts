import 'server-only';
import { randomUUID } from 'node:crypto';
import { canonicalPaymentOrigin } from '../config';
import { verifyWiPayRedirectHash } from '../signature.mjs';
import { minorToDecimal } from '../money.mjs';
import type {
  AdapterContext,
  CreatedPaymentSession,
  PaymentProviderAdapter,
  PaymentSessionRequest,
  RefundRequest,
  VerifiedWebhookEvent,
} from '../types';

const WIPAY_ENDPOINTS: Record<string, string> = {
  TT: 'https://tt.wipayfinancial.com/plugins/payments/request',
  JM: 'https://jm.wipayfinancial.com/plugins/payments/request',
  BB: 'https://bb.wipayfinancial.com/plugins/payments/request',
  GY: 'https://gy.wipayfinancial.com/plugins/payments/request',
};

/** Public shared sandbox credentials from WiPay's official API documentation. */
export const WIPAY_PUBLIC_SANDBOX = {
  accountNumber: '1234567890',
  apiKey: '123',
};

function endpointFor(country: string | null | undefined): string {
  return WIPAY_ENDPOINTS[(country ?? 'TT').toUpperCase()] ?? WIPAY_ENDPOINTS.TT;
}

/** Verify a WiPay success-redirect hash. This is NOT payment proof. */
export function verifyWiPayReturn(query: URLSearchParams, apiKey: string): { ok: boolean; reason?: string } {
  const status = query.get('status') ?? '';
  const transactionId = query.get('transaction_id') ?? '';
  const total = query.get('total') ?? '';
  const hash = query.get('hash') ?? '';
  if (status !== 'success') return { ok: false, reason: 'Provider reported an unsuccessful or incomplete return.' };
  if (!verifyWiPayRedirectHash({ transactionId, total, apiKey, hash })) return { ok: false, reason: 'Redirect hash did not match.' };
  return { ok: true };
}

/**
 * WiPay hosted-payments adapter using the official public sandbox account.
 * The redirect hash can be verified, but official docs do not define a
 * server-verifiable payment webhook, so this adapter NEVER returns a verified
 * payment event and cannot mark an order paid. A merchant-specific WAPI/status
 * credential and provider confirmation are required before live checkout.
 */
export function makeWiPayAdapter(context: AdapterContext = {}): PaymentProviderAdapter {
  const accountNumber = context.credentials?.accountNumber ?? WIPAY_PUBLIC_SANDBOX.accountNumber;
  const apiKey = context.credentials?.apiKey ?? WIPAY_PUBLIC_SANDBOX.apiKey;
  const isSandbox = context.mode !== 'live';

  return {
    code: 'wipay',
    label: 'WiPay hosted redirect',
    isConfigured: () => Boolean(accountNumber && apiKey),
    configurationReason: () => isSandbox
      ? 'Official public sandbox account is available. Live checkout requires a verified WiPay Business account and a server-verifiable WAPI/status integration.'
      : 'Live WiPay merchant account and WAPI/webhook confirmation are required.',
    verifyWebhook: async (): Promise<VerifiedWebhookEvent | null> => null,
    createSession: async (request: PaymentSessionRequest): Promise<CreatedPaymentSession> => {
      const origin = canonicalPaymentOrigin();
      if (!origin) throw new Error('A canonical site origin is required for payment redirects.');
      if (!isSandbox && !context.credentials?.accountNumber) throw new Error('Live WiPay merchant credentials are required.');
      const country = (request.customerCountry ?? 'TT').toUpperCase();
      const orderId = `vnd-${request.paymentSessionId.replaceAll('-', '').slice(0, 24)}`;
      const body = new URLSearchParams({
        account_number: accountNumber,
        country_code: country,
        currency: request.currency.toUpperCase(),
        environment: isSandbox ? 'sandbox' : 'live',
        fee_structure: 'merchant_absorb',
        method: 'credit_card',
        order_id: orderId,
        origin: 'VENDORA',
        response_url: `${origin}/checkout/${request.checkoutToken}/return?provider=wipay`,
        total: minorToDecimal(request.amountMinor, request.currency),
        data: JSON.stringify({ payment_session_id: request.paymentSessionId, wallet_code: request.walletCode ?? '' }),
      });
      const response = await fetch(endpointFor(country), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('WiPay could not create a hosted payment request.');
      const created = await response.json() as { url?: string; transaction_id?: string; message?: string };
      if (!created.url || !created.url.startsWith('https://') || !created.transaction_id) {
        throw new Error('WiPay returned an incomplete hosted payment response.');
      }
      return { providerSessionId: created.transaction_id, checkoutUrl: created.url, providerPaymentIntentId: null };
    },
    createRefund: async (request: RefundRequest): Promise<{ providerRefundId: string }> => {
      throw new Error(`WiPay refund ${request.refundId} requires a portal/merchant-account operation; no authorized refund API is configured.`);
    },
    testConnection: async () => {
      const origin = canonicalPaymentOrigin();
      if (!origin || !isSandbox) return { ok: false, message: 'WiPay sandbox connection test requires a non-production Preview origin and sandbox mode.' };
      try {
        const body = new URLSearchParams({
          account_number: accountNumber,
          country_code: 'TT',
          currency: 'TTD',
          environment: 'sandbox',
          fee_structure: 'merchant_absorb',
          method: 'credit_card',
          order_id: `vnd-test-${randomUUID().replaceAll('-', '').slice(0, 16)}`,
          origin: 'VENDORA connection test',
          response_url: `${origin}/checkout/return?provider=wipay&connection_test=1`,
          total: '1.00',
        });
        const response = await fetch(WIPAY_ENDPOINTS.TT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body,
          cache: 'no-store',
        });
        const created = await response.json() as { url?: string; transaction_id?: string };
        if (!response.ok || !created.url || !created.transaction_id) throw new Error('incomplete response');
        return { ok: true, message: 'WiPay public sandbox hosted-page API responded. No card was charged and no order was marked paid.' };
      } catch {
        return { ok: false, message: 'WiPay public sandbox hosted-page API did not return a valid hosted URL.' };
      }
    },
  };
}

export const wiPayProvider = makeWiPayAdapter();
