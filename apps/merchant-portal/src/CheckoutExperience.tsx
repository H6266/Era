import { ArrowLeft, CheckCircle2, Clock3, ShieldCheck } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

export default function CheckoutExperience() {
  const location = useLocation();
  const isDemo = location.pathname === "/checkout/demo";

  return (
    <main className="checkout-page">
      <header className="checkout-header">
        <Link className="checkout-brand" to="/login"><span className="brand-mark">E</span><strong>ERA Checkout</strong></Link>
        <span className={isDemo ? "checkout-env checkout-env-demo" : "checkout-env"}>{isDemo ? "DEMO" : "SECURE"}</span>
      </header>

      <div className="checkout-layout">
        <section className="checkout-summary">
          <span className="checkout-eyebrow">PAYMENT REQUEST</span>
          <h1>{isDemo ? "Merchant checkout preview" : "Checkout unavailable"}</h1>
          {isDemo ? (
            <>
              <p>This is a safe interface preview. No merchant, amount, payment method, or transaction will be created.</p>
              <div className="checkout-demo-card">
                <span>Sample merchant</span><strong>ERA demonstration business</strong>
                <div><span>Amount</span><strong>Not initialized</strong></div>
                <div><span>Currency</span><strong>Not initialized</strong></div>
              </div>
            </>
          ) : (
            <p>ERA could not verify a live hosted checkout session. Do not retry or submit payment details until a valid checkout link is provided.</p>
          )}
        </section>

        <section className="checkout-panel" aria-label="Checkout status">
          {isDemo ? (
            <>
              <div className="checkout-status-icon"><Clock3 size={22} /></div>
              <h2>Awaiting backend checkout session</h2>
              <p>A live checkout requires a merchant identity, validated amount and currency, configured payment methods, transaction record, and secure verification endpoint.</p>
              <button className="checkout-primary" type="button" disabled>Continue to payment</button>
              <div className="checkout-notice"><ShieldCheck size={15} /> No sensitive information is collected in this demo.</div>
            </>
          ) : (
            <>
              <div className="checkout-status-icon"><CheckCircle2 size={22} /></div>
              <h2>Checkout session not available</h2>
              <p>Use the complete payment link supplied by the merchant. ERA cannot open a hosted checkout without a valid session identifier.</p>
              <Link className="checkout-secondary" to="/login"><ArrowLeft size={15} /> Return to ERA</Link>
            </>
          )}
        </section>
      </div>

      <footer className="checkout-footer"><ShieldCheck size={13} /> ERA Checkout · Secure payment verification requires an authorized backend session</footer>
    </main>
  );
}
