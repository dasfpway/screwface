/* Sends the bag to /api/checkout, then on to Stripe's payment page.
   Loaded before main.js so a paid-for bag is emptied before it is drawn. */
(function () {
  'use strict';
  const KEY = 'sf-cart-v1';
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
          body: JSON.stringify({ items: bag.map(i => ({ id: i.id, size: i.size, qty: i.qty })) })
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
