/**
 * Creates the IDEA AI product with monthly ($10) and yearly ($125) recurring USD prices.
 * Idempotent: reuses prices that already carry the lookup keys. Run in test mode first.
 */
import { PLANS } from '../config.js';
import { stripe } from '../services/stripe.js';

const s = stripe();
const existing = await s.prices.list({ lookup_keys: Object.values(PLANS).map((p) => p.lookupKey), limit: 10 });
let productId = existing.data[0]?.product as string | undefined;
if (!productId) {
  const product = await s.products.create({
    name: 'IDEA AI Premium',
    description: 'Premium access to all IDEA AI tools: websites, design, video, Office, Windows apps and programming.',
    tax_code: 'txcd_10103001', // SaaS - business use
  });
  productId = product.id;
}
for (const plan of Object.values(PLANS)) {
  const found = existing.data.find((p) => p.lookup_key === plan.lookupKey);
  if (found) {
    console.log(`${plan.id}: ${found.id} (exists)`);
    continue;
  }
  const price = await s.prices.create({
    product: productId,
    currency: 'usd',
    unit_amount: plan.amountUsd * 100,
    recurring: { interval: plan.interval },
    lookup_key: plan.lookupKey,
    tax_behavior: 'exclusive',
    nickname: `IDEA AI ${plan.id}`,
  });
  console.log(`${plan.id}: ${price.id} (created)`);
}
console.log('Done. Mode:', process.env.STRIPE_SECRET_KEY?.startsWith('sk_live_') ? 'LIVE' : 'TEST');
