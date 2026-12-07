import Stripe from 'stripe';
import { config, PLANS, type PlanId } from '../config.js';
import { db, now } from '../db.js';
import { NotConfiguredError } from '../errors.js';
import { notify } from './notify.js';

let client: Stripe | null = null;
export function stripe(): Stripe {
  if (!config.stripe.enabled) {
    throw new NotConfiguredError('Payments', 'set STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET) on the server');
  }
  client ??= new Stripe(config.stripe.secretKey, { appInfo: { name: 'IDEA AI' } });
  return client;
}

const priceCache = new Map<PlanId, string>();

/** Resolves the Stripe Price ID for a plan: env var first, otherwise by lookup key (created by `npm run stripe:setup`). */
export async function priceIdFor(plan: PlanId): Promise<string> {
  const env = plan === 'monthly' ? config.stripe.priceMonthly : config.stripe.priceYearly;
  if (env) return env;
  const cached = priceCache.get(plan);
  if (cached) return cached;
  const list = await stripe().prices.list({ lookup_keys: [PLANS[plan].lookupKey], active: true, limit: 1 });
  const id = list.data[0]?.id;
  if (!id) {
    throw new NotConfiguredError('Payments', `no Stripe price found for the ${plan} plan. Run "npm run stripe:setup" or set STRIPE_PRICE_${plan.toUpperCase()}`);
  }
  priceCache.set(plan, id);
  return id;
}

export async function planForPrice(priceId: string | undefined | null): Promise<PlanId | 'unknown'> {
  if (!priceId) return 'unknown';
  for (const p of Object.keys(PLANS) as PlanId[]) {
    try {
      if ((await priceIdFor(p)) === priceId) return p;
    } catch {
      /* ignore */
    }
  }
  return 'unknown';
}

export async function ensureCustomer(user: { id: string; email: string; name: string; stripe_customer_id: string | null }) {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const c = await stripe().customers.create({ email: user.email, name: user.name, metadata: { userId: user.id } });
  db.prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(c.id, user.id);
  return c.id;
}

function userIdForCustomer(customerId: string | null | undefined, metaUserId?: string | null): string | null {
  if (metaUserId) {
    const u = db.prepare('SELECT id FROM users WHERE id = ?').get(metaUserId) as { id: string } | undefined;
    if (u) return u.id;
  }
  if (!customerId) return null;
  const u = db.prepare('SELECT id FROM users WHERE stripe_customer_id = ?').get(customerId) as { id: string } | undefined;
  return u?.id ?? null;
}

const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String((v as { id: string }).id) : null);

/** Fetches the subscription from Stripe (source of truth) and stores its state. */
export async function syncSubscription(subId: string) {
  const sub = (await stripe().subscriptions.retrieve(subId)) as unknown as Record<string, any>;
  const customerId = idOf(sub.customer);
  const userId = userIdForCustomer(customerId, sub.metadata?.userId);
  if (!userId) {
    console.warn('[stripe] subscription without matching user', subId);
    return null;
  }
  const item = sub.items?.data?.[0];
  const priceId: string | null = item?.price?.id ?? null;
  // Newer API versions put the period on the subscription item.
  const periodEnd: number | null = item?.current_period_end ?? sub.current_period_end ?? null;
  const plan = await planForPrice(priceId);
  const t = now();
  const prev = db.prepare('SELECT status FROM subscriptions WHERE id = ?').get(sub.id) as { status: string } | undefined;
  db.prepare(
    `INSERT INTO subscriptions (id, user_id, status, plan, price_id, current_period_end, cancel_at_period_end, canceled_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, plan = excluded.plan, price_id = excluded.price_id,
       current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end,
       canceled_at = excluded.canceled_at, updated_at = excluded.updated_at`,
  ).run(
    sub.id,
    userId,
    sub.status,
    plan,
    priceId,
    periodEnd ? periodEnd * 1000 : null,
    sub.cancel_at_period_end ? 1 : 0,
    sub.canceled_at ? sub.canceled_at * 1000 : null,
    (sub.created ?? t / 1000) * 1000,
    t,
  );
  if (prev?.status !== sub.status) {
    if (sub.status === 'active' && prev?.status !== 'trialing') {
      await notify(userId, 'subscription', 'Subscription active', `Your IDEA AI ${plan} plan is now active. Enjoy premium access to all tools.`);
    } else if (sub.status === 'canceled') {
      await notify(userId, 'subscription', 'Subscription ended', 'Your IDEA AI subscription has ended. Your account is back on the free plan (5 AI operations every 12 hours).');
    } else if (sub.status === 'past_due' || sub.status === 'unpaid') {
      await notify(userId, 'billing', 'Payment issue', 'We could not renew your subscription. Please update your payment method in Billing.');
    }
  }
  return { userId, status: sub.status as string };
}

/** Stores / updates a payment record from a Stripe invoice. Never stores card data. */
export async function upsertInvoice(invoiceId: string, forcedStatus?: 'pending' | 'paid' | 'failed', failure?: string) {
  const inv = (await stripe().invoices.retrieve(invoiceId, { expand: ['payments'] })) as unknown as Record<string, any>;
  const customerId = idOf(inv.customer);
  const userId = userIdForCustomer(customerId, inv.subscription_details?.metadata?.userId ?? inv.parent?.subscription_details?.metadata?.userId);
  const subscriptionId = idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
  const paymentIntent = idOf(inv.payment_intent) ?? idOf(inv.payments?.data?.[0]?.payment?.payment_intent);
  const chargeId = idOf(inv.charge) ?? idOf(inv.payments?.data?.[0]?.payment?.charge);
  const status =
    forcedStatus ?? (inv.status === 'paid' ? 'paid' : inv.status === 'open' || inv.status === 'draft' ? 'pending' : 'failed');
  const tax = (inv.total_taxes as { amount: number }[] | undefined)?.reduce((a, t) => a + t.amount, 0) ?? inv.tax ?? 0;
  const t = now();
  const existing = db.prepare('SELECT status FROM payments WHERE id = ?').get(inv.id) as { status: string } | undefined;
  // Never downgrade a refunded/paid record due to out-of-order events.
  const finalStatus = existing?.status === 'refunded' ? 'refunded' : existing?.status === 'paid' && status !== 'paid' ? 'paid' : status;
  db.prepare(
    `INSERT INTO payments (id, user_id, subscription_id, status, amount, currency, tax, payment_intent_id, charge_id, hosted_invoice_url, invoice_pdf, receipt_number, billing_reason, failure_message, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, amount = excluded.amount, currency = excluded.currency, tax = excluded.tax,
       payment_intent_id = COALESCE(excluded.payment_intent_id, payments.payment_intent_id), charge_id = COALESCE(excluded.charge_id, payments.charge_id),
       hosted_invoice_url = excluded.hosted_invoice_url, invoice_pdf = excluded.invoice_pdf, receipt_number = excluded.receipt_number,
       failure_message = excluded.failure_message, updated_at = excluded.updated_at`,
  ).run(
    inv.id,
    userId,
    subscriptionId,
    finalStatus,
    status === 'paid' ? inv.amount_paid : inv.amount_due,
    inv.currency,
    tax,
    paymentIntent,
    chargeId,
    inv.hosted_invoice_url ?? null,
    inv.invoice_pdf ?? null,
    inv.number ?? null,
    inv.billing_reason ?? null,
    failure ?? null,
    (inv.created ?? t / 1000) * 1000,
    t,
  );
  return { userId, invoice: inv, isNew: !existing, previous: existing?.status, subscriptionId };
}

export function formatMoney(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** Main webhook dispatcher. Events are deduplicated by id. */
export async function handleStripeEvent(event: Stripe.Event) {
  const seen = db.prepare('SELECT id FROM stripe_events WHERE id = ?').get(event.id);
  if (seen) return;
  const obj = event.data.object as unknown as Record<string, any>;

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const userId = obj.client_reference_id ?? obj.metadata?.userId;
      const customer = idOf(obj.customer);
      if (userId && customer) {
        db.prepare('UPDATE users SET stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?').run(customer, userId);
      }
      // Activate only when Stripe reports the session as paid.
      if (obj.payment_status === 'paid' && obj.subscription) await syncSubscription(idOf(obj.subscription)!);
      break;
    }
    case 'checkout.session.async_payment_failed': {
      const userId = obj.client_reference_id ?? obj.metadata?.userId;
      if (userId) await notify(userId, 'billing', 'Payment failed', 'Your payment could not be completed. Your account remains on the free plan.');
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      await syncSubscription(obj.id);
      break;
    case 'invoice.finalized':
      await upsertInvoice(obj.id, 'pending');
      break;
    case 'invoice.paid':
    case 'invoice.payment_succeeded': {
      const r = await upsertInvoice(obj.id, 'paid');
      if (r.subscriptionId) await syncSubscription(r.subscriptionId);
      if (r.userId && r.previous !== 'paid' && obj.amount_paid > 0) {
        const amount = formatMoney(obj.amount_paid, obj.currency);
        const renewal = obj.billing_reason === 'subscription_cycle';
        await notify(
          r.userId,
          'payment',
          renewal ? 'Subscription renewed' : 'Payment confirmed',
          `${renewal ? 'Your IDEA AI subscription was renewed.' : 'Thank you! Your payment was received.'} Amount: ${amount}. Invoice: ${obj.hosted_invoice_url ?? 'available in Billing'}`,
        );
      }
      break;
    }
    case 'invoice.payment_failed': {
      const msg = obj.last_finalization_error?.message ?? 'The payment was declined';
      const r = await upsertInvoice(obj.id, 'failed', msg);
      if (r.userId) await notify(r.userId, 'billing', 'Payment failed', `We could not process your payment (${msg}). Please update your payment method in Billing.`);
      break;
    }
    case 'invoice.upcoming': {
      const userId = userIdForCustomer(idOf(obj.customer));
      if (userId) {
        const when = obj.next_payment_attempt ? new Date(obj.next_payment_attempt * 1000).toUTCString() : 'soon';
        await notify(userId, 'billing', 'Upcoming renewal', `Your IDEA AI subscription will renew ${when} for ${formatMoney(obj.amount_due, obj.currency)}.`);
      }
      break;
    }
    case 'charge.refunded': {
      const pi = idOf(obj.payment_intent);
      const row = (pi && (db.prepare('SELECT * FROM payments WHERE payment_intent_id = ?').get(pi) as { id: string; user_id: string } | undefined)) ||
        (obj.invoice && (db.prepare('SELECT * FROM payments WHERE id = ?').get(idOf(obj.invoice)) as { id: string; user_id: string } | undefined));
      if (row) {
        const full = obj.amount_refunded >= obj.amount;
        db.prepare('UPDATE payments SET amount_refunded = ?, status = ?, updated_at = ? WHERE id = ?').run(
          obj.amount_refunded,
          full ? 'refunded' : 'paid',
          now(),
          row.id,
        );
        if (row.user_id) await notify(row.user_id, 'payment', 'Refund issued', `A refund of ${formatMoney(obj.amount_refunded, obj.currency)} was issued to your original payment method.`);
      }
      break;
    }
    default:
      break;
  }
  db.prepare('INSERT OR IGNORE INTO stripe_events (id, type, processed_at) VALUES (?,?,?)').run(event.id, event.type, now());
}
