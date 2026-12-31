/* Checkout for the bag. Runs on Cloudflare; every other address is a plain file.
   The browser only says which products it wants. Prices, stock and the bundle deal
   are worked out here from the same data Pages CMS edits, so they can't be faked.
   Needs one secret in Cloudflare: STRIPE_SECRET_KEY. */
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});
const blank = v => v === undefined || v === null || v === '';
const cents = n => Math.round(Number(n) * 100);

class BagError extends Error {}

/* Same rule as bundleTotal() in assets/js/main.js: biggest deal first, repeating,
   dearest pieces first, never more than buying them one by one. */
export function bundleTotal(prices, tiers) {
  const deals = (tiers || [])
    .map(t => ({ quantity: Number(t.quantity), total: cents(t.total) }))
    .filter(t => t.quantity > 0 && t.total > 0)
    .sort((a, b) => a.quantity - b.quantity);
  const left = prices.slice().sort((a, b) => b - a);
  let total = 0;
  while (left.length) {
    const deal = deals.filter(t => t.quantity <= left.length).pop();
    const take = left.splice(0, deal ? deal.quantity : 1);
    const full = take.reduce((s, n) => s + n, 0);
    total += deal ? Math.min(deal.total, full) : full;
  }
  return total;
}

/* Turns the bag into Stripe line items and a discount, or throws BagError. */
export function priceBag(items, store) {
  if (!Array.isArray(items) || !items.length || items.length > 50) throw new BagError('Your bag is empty.');
  const bundle = store.bundle || {};
  const bundled = [];
  const lines = items.map(item => {
    const p = store.products.find(x => x && !x.hidden && x.id === (item && item.id));
    if (!p) throw new BagError('Something in your bag is no longer for sale. Please remove it and try again.');
    const label = `${p.name} (${p.colour}, ${item.size})`;
    const sizes = p.sizes && p.sizes.length ? p.sizes : store.sizes;
    if (!sizes.includes(item.size)) throw new BagError(`Please choose a size for ${p.name}.`);
    if (p.sold_out || (p.sold_out_sizes || []).includes(item.size)) throw new BagError(`${label} is sold out.`);
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > 20) throw new BagError('Please choose between 1 and 20 of each item.');
    const amount = cents(p.price);
    if (!(amount > 0)) throw new BagError(`${p.name} can't be bought online yet.`);
    if (bundle.category && p.category === bundle.category) {
      for (let i = 0; i < item.qty; i++) bundled.push(amount);
    }
    return { label, amount, qty: item.qty, photo: (p.photos || []).filter(Boolean)[0] };
  });
  const gross = lines.reduce((s, l) => s + l.amount * l.qty, 0);
  const saved = bundled.reduce((s, n) => s + n, 0) - bundleTotal(bundled, bundle.tiers);
  return { lines, saved, total: gross - saved };
}

async function stripe(path, form, key) {
  const res = await fetch('https://api.stripe.com/v1/' + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form)
  });
  return { ok: res.ok, status: res.status, body: await res.json() };
}

async function checkout(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Use the bag to check out.' });
  const origin = new URL(request.url).origin;
  const from = request.headers.get('origin');
  if (from && from !== origin) return json(403, { error: 'Use the bag to check out.' });

  const closed = why => {
    console.error('Checkout closed: ' + why);
    return json(503, { error: 'Checkout is not open yet. Please check back soon.' });
  };
  const key = (env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return closed('STRIPE_SECRET_KEY is not set.');
  if (!/^(sk|rk)_(test|live)_/.test(key)) return closed('STRIPE_SECRET_KEY must start with sk_ or rk_.');

  const file = await env.ASSETS.fetch(new URL('/checkout-data.json', origin));
  if (!file.ok) return closed('checkout-data.json is missing from the build.');
  const store = await file.json();
  const ship = store.shipping || {};
  /* A country with no price set in Pages CMS is not shipped to. */
  const rates = { CA: ship.canada, US: ship.usa };
  const countries = Object.keys(rates).filter(c => !blank(rates[c]) && Number(rates[c]) >= 0);
  if (!countries.length) return closed('set a shipping price in Pages CMS (Settings > Shipping).');

  let items, country;
  try {
    const text = await request.text();
    if (text.length > 20000) throw new Error('too long');
    ({ items, country } = JSON.parse(text));
  } catch (e) { return json(400, { error: 'Your bag could not be read. Please refresh and try again.' }); }

  if (!countries.includes(country)) return json(400, { error: 'Please choose where we are shipping to.' });

  let bag;
  try { bag = priceBag(items, store); } catch (e) {
    if (e instanceof BagError) return json(400, { error: e.message });
    throw e;
  }

  const currency = (store.currency || 'CAD').toLowerCase();
  const form = {
    mode: 'payment',
    success_url: origin + '/thank-you?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: origin + '/shop',
    /* never offer Klarna (higher fees), whatever the Stripe account has switched on */
    'excluded_payment_method_types[0]': 'klarna',
    'metadata[order]': bag.lines.map(l => `${l.qty} x ${l.label}`).join('; ').slice(0, 500)
  };
  bag.lines.forEach((l, i) => {
    const at = `line_items[${i}]`;
    form[`${at}[quantity]`] = l.qty;
    form[`${at}[price_data][currency]`] = currency;
    form[`${at}[price_data][unit_amount]`] = l.amount;
    form[`${at}[price_data][product_data][name]`] = l.label;
    if (l.photo) form[`${at}[price_data][product_data][images][0]`] = new URL(l.photo, origin + '/').href;
  });

  /* One country per checkout, so nobody can pick the cheaper rate for the other one. */
  const free = !blank(ship.free_over) && Number(ship.free_over) > 0 && bag.total >= cents(ship.free_over);
  const cost = free ? 0 : cents(rates[country]);
  const rate = 'shipping_options[0][shipping_rate_data]';
  form['shipping_address_collection[allowed_countries][0]'] = country;
  form[`${rate}[type]`] = 'fixed_amount';
  form[`${rate}[display_name]`] = cost ? 'Shipping' : 'Free shipping';
  form[`${rate}[fixed_amount][amount]`] = cost;
  form[`${rate}[fixed_amount][currency]`] = currency;

  if (bag.saved > 0) {
    /* One reusable coupon per discount amount, so the Stripe account stays tidy. */
    const id = `bundle-${currency}-${bag.saved}`;
    const made = await stripe('coupons', { id, name: 'Bundle deal', duration: 'once', amount_off: bag.saved, currency }, key);
    const exists = made.body.error && made.body.error.code === 'resource_already_exists';
    if (!made.ok && !exists) {
      console.error('Stripe coupon failed', made.status, made.body.error && made.body.error.message);
      return json(502, { error: 'Checkout is having trouble. Please try again in a minute.' });
    }
    form['discounts[0][coupon]'] = id;
  }

  const session = await stripe('checkout/sessions', form, key);
  if (!session.ok || !session.body.url) {
    console.error('Stripe checkout failed', session.status, session.body.error && session.body.error.message);
    return json(502, { error: 'Checkout is having trouble. Please try again in a minute.' });
  }
  return json(200, { url: session.body.url });
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/checkout') return env.ASSETS.fetch(request);
    try { return await checkout(request, env); } catch (e) {
      console.error('Checkout crashed', e && e.message);
      return json(500, { error: 'Checkout is having trouble. Please try again in a minute.' });
    }
  }
};
