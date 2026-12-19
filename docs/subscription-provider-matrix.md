# Subscription provider assessment

**Reviewed:** 15 December 2026. Scope is VENDORA platform subscription billing (merchant → VENDORA), not merchant customer checkout. A wallet, one-time payment API, approved PSP registration, or advertised feature is not by itself proof of a usable recurring API. No provider credentials were supplied; no provider sandbox was called and no live transaction was attempted.

| Provider | Recurring evidence / geography | VENDORA status | What is still required |
|---|---|---|---|
| PayPal Subscriptions | Official Subscriptions API supports monthly/yearly plans, subscription creation, cancellation/suspension, test accounts and subscription webhooks. PayPal documents plan revision; the buyer must re-consent, new pricing begins at the next billing cycle, and proration is not automatic. PayPal REST country list includes Trinidad and Tobago; account-level receiving, withdrawal and product access are conditional. | **Awaiting credentials**. Sandbox-only adapter exists; no sandbox credentials or event tests were available. | Authorized PayPal sandbox business + personal accounts, subscription API access, a sandbox webhook ID, verified monthly/yearly plan IDs for each USD tier, account/country feature review, and sandbox lifecycle runbook. Production endpoints are intentionally not implemented/enabled. |
| Stripe Billing | Official Checkout supports recurring prices and subscription mode. Stripe’s supported business-country list does not include Trinidad and Tobago. | **Unsupported for TT platform merchant-of-record**. Optional only for a merchant operating through an eligible Stripe country and separately approved for VENDORA’s multi-tenant model. | Eligible merchant business country/account, approved Connect/Billing architecture, credentials and sandbox. Stripe is not the sole option and is not configured here. |
| WiPay | Official published Payments API describes hosted one-time payment requests, response verification and sandbox credentials; no subscription/recurring endpoint or token billing contract was verified. | **Under development** (recurring unverified); one-time checkout remains separate. | Written recurring product specification, merchant-token storage/mandate rules, renewal/retry/refund webhooks, sandbox account and provider approval. |
| PayWise | Official developer documentation exposes merchant payment/status/cancel flows, sandbox developer access, production approval and a `subscription_services` remittance-purpose label. Public materials did not establish a merchant recurring subscription API or webhook contract. | **Unsupported for recurring pending provider confirmation**. | Clarify whether the label means a PayWise biller category or a merchant recurring collection product; obtain endpoint contract, collection mandate, callbacks/webhooks, sandbox access and approval. |
| PESH | Central Bank lists PESH as a registered PSP/EMI; no public recurring merchant collection API or developer sandbox contract was found. | **Partnership required**. | Formal merchant/aggregator partnership, API and tokenization documentation, sandbox and webhook/refund specifications. |
| Endcash | Central Bank recognizes the wallet; business materials describe wallet/QR and card tokenization through a third-party gateway, not VENDORA subscription collection. | **Unsupported** on current public evidence. | Written recurring API/mandate contract, technical integration and test credentials from Republic Bank. |
| Republic ePay | Republic Bank’s official product page advertises recurring billing and tokenisation, and developer APIs/sandbox, but integration-level recurring API details are not public. | **Awaiting provider approval**. | Merchant Services approval, recurring API spec, sandbox credentials, token/mandate lifecycle, event signing, retry and refund rules. |
| Powertranz / First Atlantic Commerce | Regional acquiring is available through bank relationships; partner commentary refers to repeat/subscription billing, but no public subscription API contract was available to validate. First Citizens’ official page confirms hosted e-commerce, not subscriptions. | **Awaiting provider approval** for Powertranz; **Awaiting provider approval** for First Citizens pending current gateway confirmation. | Acquirer/MID approval, official recurring integration docs, test MID, recurring authorization terms and verified callbacks. First Citizens e-Commerce is not assumed to inherit undocumented Powertranz features. |
| Republic Bank merchant services (other) | Bank merchant acquiring and QR/wallet products are separate from a recurring subscription API. | **Partnership required**. | Bank/acquirer agreement and provider-issued recurring API contract. |
| PESH / WiPay / PayWise / Endcash wallet flows | Wallet transfer or bill-pay capability is not equivalent to subscription mandate/tokenization. | No recurring adapter is enabled. | Written recurring mandate lifecycle, rebilling, refunds, signed event delivery and sandbox evidence. |

## Evidence links

- [PayPal Subscriptions API and integration](https://developer.paypal.com/docs/subscriptions/)
- [PayPal subscriptions test accounts and negative tests](https://developer.paypal.com/docs/subscriptions/test-subscriptions/)
- [PayPal subscription webhook event catalogue](https://developer.paypal.com/docs/subscriptions/reference/webhooks)
- [PayPal upgrade/downgrade plan revision, consent and next-cycle effective date](https://developer.paypal.com/docs/subscriptions/customize/revise-subscriptions/)
- [PayPal REST API country codes](https://developer.paypal.com/reference/country-codes/)
- [PayPal Receive Funds and Automatic Transfer agreement](https://www.paypal.com/c2/legalhub/paypal/recpymt-full?locale.x=en_C2)
- [Stripe global availability](https://stripe.com/global)
- [Stripe Checkout subscription mode](https://docs.stripe.com/api/checkout/sessions)
- [WiPay Payments API](https://docs.wipayfinancial.com/payments-api)
- [WiPay sandbox and hosted checkout documentation](https://wipaycaribbean.com/developers/apis)
- [PayWise developer documentation](https://docs.paywise.co/)
- [PayWise API overview](https://docs.paywise.co/api-reference)
- [Republic ePay official product page](https://www.rfhl.com/trinidad-and-tobago/en/bank/business/payment-solutions/epay)
- [First Citizens e-Commerce official page](https://www.firstcitizensgroup.com/tt/e-commerce/)
- [Central Bank of Trinidad and Tobago payment-services register](https://www.central-bank.org.tt/fintech-and-payments/payment-services/)
- [Endcash Business FAQ](https://business.endcash.com/home/faq)

## Implementation boundary

The recurring provider catalogue and mapping table are distinct from `payment_provider_catalog` for store purchases. Current PayPal code only uses `api-m.sandbox.paypal.com`, validates the remote Plan ID amount/currency/interval against the database price, and sends subscriptions through PayPal-hosted approval. A verified PayPal webhook is required before a subscription becomes paid/active. No raw card data is received or stored. No live PayPal endpoint is available in this implementation. Configure the DB provider status as `sandbox_tested` only after a human completes the provider's documented sandbox lifecycle; configure external Plan IDs only for exact USD amount and monthly/yearly frequency.

`stripe` is deliberately marked unsupported for TT platform merchant-of-record. A future eligible-country connector must be separately assessed and cannot replace PayPal/local provider options.
