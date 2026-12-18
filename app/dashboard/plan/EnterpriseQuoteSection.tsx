import { requestEnterpriseQuote, respondEnterpriseQuote } from '../plan-actions';

export type EnterpriseQuote = {
  id: string; status: 'requested' | 'quoted' | 'accepted' | 'declined'; expected_monthly_orders: number; requirements: string;
  quoted_amount_minor: number | null; quoted_period: 'month' | 'year' | null; quote_terms: string | null; quote_reference: string | null;
  quoted_at: string | null; responded_at: string | null; created_at: string;
};

const statusLabel: Record<EnterpriseQuote['status'], string> = {
  requested: 'Awaiting VENDORA quote', quoted: 'Quote ready for your response', accepted: 'Quote accepted', declined: 'Quote declined',
};
const usd = (minor: number | null) => (minor === null ? 'Price unavailable' : `USD ${(Number(minor) / 100).toFixed(2)}`);

export function EnterpriseQuoteSection({ quotes, defaultEmail }: { quotes: EnterpriseQuote[]; defaultEmail?: string }) {
  const open = quotes.find((quote) => quote.status === 'requested' || quote.status === 'quoted');
  return <section className="plan-usage-panel" id="enterprise-quote">
    <div className="plan-panel-heading"><div><span className="eyebrow-label">ENTERPRISE</span><h2>Request a negotiated quote</h2>
      <p>Enterprise is quote-only. A VENDORA administrator reviews your needs and sends a price and terms here. Accepting a quote records the agreement; payment for accepted quotes is not collected online yet.</p></div></div>
    {!open && <form action={requestEnterpriseQuote} className="subscription-mapping-card">
      <label>Contact name<input name="contact_name" required minLength={2} maxLength={120}/></label>
      <label>Contact email<input name="contact_email" type="email" required maxLength={254} defaultValue={defaultEmail ?? ''}/></label>
      <label>Expected orders per month<input name="expected_monthly_orders" type="number" required min={1} max={100000000}/></label>
      <label>What do you need?<textarea name="requirements" required minLength={10} maxLength={2000} rows={4}/></label>
      <button type="submit">Request quote</button>
    </form>}
    {quotes.length > 0 && <div className="plan-usage-list">{quotes.map((quote) => <article key={quote.id} className="plan-usage-row">
      <div><strong>{statusLabel[quote.status]}</strong>
        <small>Requested {new Date(quote.created_at).toLocaleDateString('en-US')} · about {quote.expected_monthly_orders} orders/month</small>
        {quote.quoted_amount_minor !== null && <small>{usd(quote.quoted_amount_minor)} / {quote.quoted_period} · reference {quote.quote_reference}</small>}
        {quote.quote_terms && <small>Terms: {quote.quote_terms}</small>}
      </div>
      {quote.status === 'quoted' && <div>
        <form action={respondEnterpriseQuote}><input type="hidden" name="request_id" value={quote.id}/><input type="hidden" name="decision" value="accept"/><button type="submit">Accept quote</button></form>
        <form action={respondEnterpriseQuote}><input type="hidden" name="request_id" value={quote.id}/><input type="hidden" name="decision" value="decline"/><button type="submit">Decline</button></form>
      </div>}
    </article>)}</div>}
  </section>;
}
