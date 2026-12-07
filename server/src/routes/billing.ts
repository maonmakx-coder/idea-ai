import express, { Router } from 'express';
import { z } from 'zod';
import { config, PLANS, type PlanId } from '../config.js';
import { db } from '../db.js';
import { HttpError } from '../errors.js';
import { parse } from '../validate.js';
import { requireAuth } from '../middleware/auth.js';
import { activeSubscription, latestSubscription } from '../services/subscription.js';
import { ensureCustomer, handleStripeEvent, priceIdFor, stripe, syncSubscription } from '../services/stripe.js';

export const billingRouter = Router();

/** Stripe webhook: must receive the raw body for signature verification. */
export const webhookHandler = [
  express.raw({ type: 'application/json', limit: '1mb' }),
  async (req: express.Request, res: express.Response) => {
    if (!config.stripe.webhookSecret) {
      return res.status(503).json({ error: { code: 'NOT_CONFIGURED', message: 'STRIPE_WEBHOOK_SECRET is not set' } });
    }
    let event;
    try {
      event = stripe().webhooks.constructEvent(req.body as Buffer, req.get('stripe-signature') ?? '', config.stripe.webhookSecret);
    } catch (e) {
      return res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: `Webhook signature verification failed: ${(e as Error).message}` } });
    }
    try {
      await handleStripeEvent(event);
      res.json({ received: true });
    } catch (e) {
      console.error('[stripe webhook]', event.type, e);
      res.status(500).json({ error: { code: 'WEBHOOK_FAILED', message: 'Processing failed; Stripe will retry' } });
    }
  },
];

billingRouter.get('/plans', (_req, res) => {
  res.json({
    currency: 'USD',
    plans: Object.values(PLANS).map((p) => ({ id: p.id, amount: p.amountUsd, currency: 'USD', interval: p.interval })),
    stripeEnabled: config.stripe.enabled,
    testMode: config.stripe.testMode,
    automaticTax: config.stripe.automaticTax,
  });
});

let fxCache: { at: number; rates: Record<string, number>; source: string } | null = null;
/** Indicative exchange rates for display only. The amount actually charged is decided by Stripe Checkout. */
billingRouter.get('/fx', async (_req, res) => {
  if (!fxCache || Date.now() - fxCache.at > 12 * 3600_000) {
    try {
      const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(8000) });
      const j = (await r.json()) as { result: string; rates: Record<string, number> };
      if (j.result === 'success') fxCache = { at: Date.now(), rates: j.rates, source: 'open.er-api.com' };
    } catch {
      /* keep stale cache / none */
    }
  }
  res.json(fxCache ? { base: 'USD', ...fxCache } : { base: 'USD', rates: null, source: null });
});

billingRouter.post('/checkout', requireAuth, async (req, res) => {
  const { plan } = parse(z.object({ plan: z.enum(['monthly', 'yearly']) }), req.body);
  const user = req.user!;
  if (activeSubscription(user.id)) {
    throw new HttpError(409, 'ALREADY_SUBSCRIBED', 'You already have an active subscription. Manage it from the billing page.');
  }
  const customer = await ensureCustomer(user);
  const price = await priceIdFor(plan as PlanId);
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: user.id,
    line_items: [{ price, quantity: 1 }],
    // No payment_method_types: Stripe shows every enabled method (cards, Apple Pay, Google Pay, local methods) per customer location.
    billing_address_collection: 'required',
    customer_update: { address: 'auto', name: 'auto' },
    tax_id_collection: { enabled: true },
    automatic_tax: { enabled: config.stripe.automaticTax },
    allow_promotion_codes: true,
    subscription_data: { metadata: { userId: user.id, plan } },
    metadata: { userId: user.id, plan },
    locale: user.locale === 'ar' ? 'ar' : 'auto',
    success_url: `${config.appUrl}/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.appUrl}/pricing?checkout=cancelled`,
  });
  res.json({ url: session.url });
});

/** Called after redirect from Checkout. Verifies the session with Stripe; activation never trusts the browser. */
billingRouter.get('/checkout/verify', requireAuth, async (req, res) => {
  const { session_id } = parse(z.object({ session_id: z.string().startsWith('cs_') }), req.query);
  const s = await stripe().checkout.sessions.retrieve(session_id);
  if (s.client_reference_id !== req.user!.id) throw new HttpError(403, 'FORBIDDEN', 'This checkout session belongs to another account');
  if (s.payment_status === 'paid' && s.subscription) {
    await syncSubscription(typeof s.subscription === 'string' ? s.subscription : s.subscription.id);
  }
  res.json({ paymentStatus: s.payment_status, status: s.status, active: Boolean(activeSubscription(req.user!.id)) });
});

billingRouter.post('/portal', requireAuth, async (req, res) => {
  const user = req.user!;
  if (!user.stripe_customer_id) throw new HttpError(400, 'NO_CUSTOMER', 'No billing account yet. Subscribe first.');
  const s = await stripe().billingPortal.sessions.create({ customer: user.stripe_customer_id, return_url: `${config.appUrl}/billing` });
  res.json({ url: s.url });
});

billingRouter.post('/cancel', requireAuth, async (req, res) => {
  const sub = activeSubscription(req.user!.id);
  if (!sub) throw new HttpError(400, 'NO_SUBSCRIPTION', 'No active subscription');
  await stripe().subscriptions.update(sub.id, { cancel_at_period_end: true });
  await syncSubscription(sub.id);
  res.json({ subscription: latestSubscription(req.user!.id) });
});

billingRouter.post('/resume', requireAuth, async (req, res) => {
  const sub = activeSubscription(req.user!.id);
  if (!sub) throw new HttpError(400, 'NO_SUBSCRIPTION', 'No active subscription');
  await stripe().subscriptions.update(sub.id, { cancel_at_period_end: false });
  await syncSubscription(sub.id);
  res.json({ subscription: latestSubscription(req.user!.id) });
});

billingRouter.get('/history', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, status, amount, currency, amount_refunded, tax, hosted_invoice_url, invoice_pdf, receipt_number, billing_reason, failure_message, created_at
       FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`,
    )
    .all(req.user!.id);
  res.json({ payments: rows, subscription: activeSubscription(req.user!.id) ?? latestSubscription(req.user!.id) ?? null });
});
