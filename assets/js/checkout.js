/* Sends the bag to /api/checkout, then on to Stripe's payment page.
   Loaded before main.js so a paid-for bag is emptied before it is drawn. */
(function () {
  'use strict';
  const KEY = 'sf-cart-v1';
  const SHIP_KEY = 'sf-ship-v1';
  if (/^\/thank-you(\.html)?$/.test(location.pathname) && new URLSearchParams(location.search).get('session_id')) {
    try { localStorage.removeItem(KEY); } catch (e) {}
  }

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.querySelector('.drawer__foot a.btn--fill');
    /* a Checkout link set in the CMS takes over from Stripe */
    if (!btn || /^https?:/.test(btn.getAttribute('href') || '')) return;
    btn.setAttribute('role', 'button');
    const note = document.createElement('p');
    note.className = 'small';
    note.style.marginTop = '10px';
    note.setAttribute('role', 'alert');
    btn.after(note);

    /* Ships to: one option per country with a price in Settings → Shipping */
    const ship = SITE.shipping || {};
    const places = [['CA', 'Canada', ship.canada], ['US', 'United States', ship.usa]]
      .filter(([, , price]) => price !== undefined && price !== null && price !== '');
    const select = document.createElement('select');
    select.className = 'small';
    select.setAttribute('aria-label', 'Ship to');
    select.style.cssText = 'background:none;border:0;border-bottom:1px solid;color:inherit;padding:4px 0;cursor:pointer';
    places.forEach(([code, name, price]) => {
      const cost = Number(price) ? '+ ' + SITE.symbol + Number(price).toFixed(2) : 'free';
      select.add(new Option(name + ' ' + cost, code));
    });
    try { const last = localStorage.getItem(SHIP_KEY); if (places.some(p => p[0] === last)) select.value = last; } catch (err) {}
    select.addEventListener('change', () => { try { localStorage.setItem(SHIP_KEY, select.value); } catch (err) {} });
    const row = btn.previousElementSibling;
    if (places.length && row && row.lastElementChild) row.lastElementChild.replaceWith(select);

    let busy = false;
    const setBusy = on => { busy = on; btn.style.opacity = on ? '.5' : ''; btn.setAttribute('aria-disabled', String(on)); };
    /* coming back from Stripe with the Back button */
    addEventListener('pageshow', () => setBusy(false));

    btn.addEventListener('click', async e => {
      e.preventDefault();
      if (busy) return;
      note.textContent = '';
      let bag = [];
      try { bag = JSON.parse(localStorage.getItem(KEY)) || []; } catch (err) {}
      if (!bag.length) { note.textContent = 'Your bag is empty.'; return; }
      setBusy(true);
      try {
        const res = await fetch('/api/checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ country: select.value, items: bag.map(i => ({ id: i.id, size: i.size, qty: i.qty })) })
        });
        const out = await res.json();
        if (out.url) { location.href = out.url; return; }
        note.textContent = out.error;
      } catch (err) {
        note.textContent = 'Checkout could not be reached. Please try again.';
      }
      setBusy(false);
    });
  });
})();
