import { db, now } from '../db.js';

export interface SubscriptionRow {
  id: string;
  user_id: string;
  status: string;
  plan: string;
  price_id: string | null;
  current_period_end: number | null;
  cancel_at_period_end: number;
  canceled_at: number | null;
  created_at: number;
  updated_at: number;
}

const ACTIVE = new Set(['active', 'trialing']);

/** Latest subscription for the user (any status). */
export function latestSubscription(userId: string): SubscriptionRow | undefined {
  return db
    .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(userId) as SubscriptionRow | undefined;
}

/**
 * A user is premium only while Stripe reports the subscription as active/trialing and the
 * paid period has not ended. Cancelled-at-period-end subscriptions stay premium until then.
 */
export function activeSubscription(userId: string): SubscriptionRow | undefined {
  const rows = db
    .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC')
    .all(userId) as SubscriptionRow[];
  const t = now();
  return rows.find((s) => ACTIVE.has(s.status) && (!s.current_period_end || s.current_period_end > t));
}

export const isPremium = (userId: string) => Boolean(activeSubscription(userId));
