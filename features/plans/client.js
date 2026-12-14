// plans, the page side: plan cards, checkout by card, and "Manage plan".
// (Server side, the rules and what is saved: features/plans/server.js. The plans
// and their prices: features/plans/list.js.)
//
// In the page, with no code at all:
//
//   <div data-vk="plans"></div>    the plan cards are put here, with their buttons
//
// From the app's own code:
//
//   vkPlans.get()        Promise of { plans, currency, accounts, open, signedIn, plan, owned, subscription, pending }
//                        plan: the id this person has paid for, or null. open: can a card be taken yet?
//   vkPlans.buy(id)      go and pay for that plan (asks a signed-out person to sign in first)
//   vkPlans.cancel()     stop the subscription at the end of the time paid for; Promise of the same as get()
//   vkPlans.mount(el)    draw the cards into el
//   document.addEventListener('vk-plans', (e) => e.detail)   after each change, the same as get()
//
// buy and cancel reject with an Error whose message is fit to show. The page only
// shows what a person has: what they may see or do is decided on the server, with
// plans.paidPlan(req). After paying, the person lands back on the page they left
// and the plan is confirmed there by itself.
;(() => {
  'use strict';
  try {
    // kit: begin (these lines open every features/*/client.js; check:features holds them equal)
    const kit = window.vkKit || (window.vkKit = (() => {
      /** A new element with a class and a text. Text only, never HTML. */
      const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      };
      /** Add a <style> once. A feature's CSS lives in its client.js, not in the app's stylesheet. */
      const css = (id, text) => {
        if (document.getElementById(id)) return;
        const style = el('style', '', text);
        style.id = id;
        (document.head || document.documentElement).appendChild(style);
      };
      /** Run once the page's elements exist. An error in one feature stops only that one. */
      const ready = (fn) => {
        const run = () => { try { fn(); } catch (err) { console.error('[vk-features]', err); } };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else setTimeout(run, 0);
      };
      /** The signed-in person's session token, wherever this app keeps it, or null. */
      const token = () => {
        try {
          if (window.vkSignIn && window.vkSignIn.token()) return window.vkSignIn.token();
          if (typeof getToken === 'function') return getToken() || null;
        } catch { /* no token */ }
        return null;
      };
      /** Call this app's API as the signed-in person. Resolves to the JSON; rejects with an Error that has .status and a message fit to show. */
      const send = async (method, path, body, headers) => {
        const started = Date.now();
        const bearer = token();
        for (;;) {
          const h = Object.assign({}, headers);
          if (body !== undefined) h['Content-Type'] = 'application/json';
          if (bearer) h.Authorization = `Bearer ${bearer}`;
          let res;
          try {
            res = await fetch(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
          } catch {
            throw new Error('No connection. Check it and try again.');
          }
          const data = await res.json().catch(() => null);
          // The app is waking up: the platform says so, and the call is tried again for up to a minute.
          if (res.status === 503 && data && data.placeholder === 'waking' && Date.now() - started < 60000) {
            await new Promise((r) => setTimeout(r, (Number(data.retryAfter) || 5) * 1000));
            continue;
          }
          if (res.ok) return data;
          throw Object.assign(new Error((data && data.error) || 'Something went wrong. Try again.'), { status: res.status });
        }
      };
      /** Promise<boolean>: is this the app's owner? Asked once per page. */
      let asked = null;
      const owner = () => asked || (asked = send('GET', '/api/owner/me').then((me) => !!(me && me.owner), () => false));
      /** One short message: the page's own toast() when it has one, else a small one of ours. */
      let note = null;
      let noteTimer = 0;
      const say = (message, isError) => {
        try { if (typeof toast === 'function') { toast(String(message), !!isError); return; } } catch { /* the page's toast failed: use ours */ }
        css('vk-say-css', '.vk-say{position:fixed;inset-inline:0;inset-block-end:1.25rem;z-index:60;inline-size:fit-content;max-inline-size:calc(100% - 2.5rem);margin-inline:auto;padding:.625rem 1.125rem;border-radius:999px;background:var(--fg,#111);color:var(--bg,#fff);font-size:.875rem;font-weight:600;text-align:center}.vk-say.vk-bad{background:var(--danger,#c62828);color:var(--on-accent,#fff)}');
        if (!note) {
          note = el('div');
          note.setAttribute('role', 'status');
          note.setAttribute('aria-live', 'polite');
          document.body.appendChild(note);
        }
        note.className = isError ? 'vk-say vk-bad' : 'vk-say';
        note.textContent = String(message);
        note.hidden = false;
        clearTimeout(noteTimer);
        noteTimer = setTimeout(() => { note.hidden = true; }, 3500);
      };
      /** Tell the page every feature is in place: one 'vk-features-ready' on document, after the default UI is drawn. */
      let fired = false;
      const done = () => {
        if (fired) return;
        fired = true;
        ready(() => setTimeout(() => { window.vkFeaturesReady = true; document.dispatchEvent(new Event('vk-features-ready')); }, 0));
      };
      return { el, css, ready, token, send, owner, say, done };
    })());
    // kit: end

    const CHECKOUT_ID = /^cs_[A-Za-z0-9_]{1,250}$/;
    const WANT_MS = 10 * 60 * 1000; // a plan picked before signing in is carried on with for this long
    const CSS = '.vk-plans{display:grid;gap:1rem}'
      + '.vk-plans-cards{display:grid;gap:1rem;grid-template-columns:1fr}'
      + '@media (min-width:640px){.vk-plans-cards{grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))}}'
      + '.vk-plans-card{position:relative;display:flex;flex-direction:column;margin:0;padding:1.25rem;border:1px solid var(--border,#ddd);border-radius:var(--radius,16px);background:var(--card,transparent)}'
      + '.vk-plans-card.vk-plans-mine{border-color:transparent;background:linear-gradient(var(--card,#fff),var(--card,#fff)) padding-box,var(--grad,var(--accent,#6b4eff)) border-box}'
      + '.vk-plans-name{margin:0;padding-inline-end:6.5rem;font-size:1.0625rem;font-weight:700;letter-spacing:-.015em}'
      + '.vk-plans-tag{position:absolute;inset-block-start:1.25rem;inset-inline-end:1.25rem;padding:.125rem .625rem;border-radius:999px;background:var(--grad,var(--accent,#6b4eff));color:var(--on-accent,#fff);font-size:var(--text-xs,.75rem);font-weight:700}'
      + '.vk-plans-about{margin:.25rem 0 0;color:var(--mute,#767676);font-size:.9375rem}'
      + '.vk-plans-price{margin:.5rem 0 .75rem;font-size:2.25rem;font-weight:800;letter-spacing:-.04em;line-height:1.15}'
      + '.vk-plans-price small{font-size:.875rem;font-weight:500;letter-spacing:0;color:var(--mute,#767676)}'
      + '.vk-plans-perks{flex:1;margin:0 0 1rem;padding:0;color:var(--mute,#767676);font-size:.9375rem}'
      + '.vk-plans-perks li{position:relative;padding-inline-start:1.5rem;list-style:none}'
      + '.vk-plans-perks li::before{content:"✓";position:absolute;inset-inline-start:0;color:var(--accent,#6b4eff);font-weight:800}'
      + '.vk-plans-card button{inline-size:100%;min-block-size:2.75rem;margin:auto 0 0}'
      + '.vk-plans-note{margin:0;color:var(--mute,#767676);font-size:var(--text-sm,.875rem)}'
      + '.vk-plans-owner{padding:.75rem 1rem;border:1px dashed var(--border,#ddd);border-radius:var(--radius,16px)}'
      + '.vk-plans-wait{min-block-size:12rem;border:1px solid var(--border,#ddd);border-radius:var(--radius,16px);background:var(--card,transparent)}'
      + '.vk-plans-manage{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem;padding:1rem 1.25rem;border:1px solid var(--border,#ddd);border-radius:var(--radius,16px);background:var(--card,transparent)}'
      + '.vk-plans-manage div{flex:1 1 14rem}'
      + '.vk-plans-manage p{margin:0;font-size:.9375rem}'
      + '.vk-plans-manage strong{display:block;font-size:var(--text-xs,.75rem);font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mute,#767676)}'
      + '.vk-plans-manage button{inline-size:auto;min-block-size:2.75rem;margin:0}'
      + '@media (max-width:479px){.vk-plans-manage button{inline-size:100%}}'
      + 'dialog.vk-plans-ask>article{max-inline-size:26rem}'
      + 'dialog.vk-plans-ask button[rel=prev]{box-shadow:none}'
      + '.vk-plans-ask-row{display:grid;gap:.5rem;margin-block-start:1rem}'
      + '@media (min-width:480px){.vk-plans-ask-row{grid-template-columns:1fr 1fr}}'
      + '.vk-plans-ask-row button{inline-size:100%;margin:0}';

    // Who a call is made as: the session's token, or '' for nobody.
    const who = () => kit.token() || '';
    const quiet = () => { /* already shown, or shown by the next read */ };

    const roots = new Set(); // where the cards are drawn
    let state = null;        // the last answer of /api/plans/me
    let shown = who();       // whose answer `state` is
    let asks = 0;            // counts the calls, in the order they were made
    let applied = 0;         // the call whose answer `state` shows
    let failed = false;      // the first read did not come back
    let isOwner = false;
    let busy = '';           // the plan being bought right now, or 'cancel'
    let wanted = null;       // { plan, at }: picked while signed out, carried on with after the sign-in

    // ---- words ----
    const money = (cents, currency) => {
      const code = String(currency || 'usd').toUpperCase();
      try {
        // A price is in the currency's smallest unit: cents for dollars, whole yen for yen.
        // (Stripe counts two currencies in hundredths that have no smaller unit.)
        const digits = /^(ISK|UGX)$/.test(code) ? 2 : new Intl.NumberFormat(undefined, { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
        const amount = cents / Math.pow(10, digits);
        return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, minimumFractionDigits: Number.isInteger(amount) ? 0 : digits, maximumFractionDigits: digits }).format(amount);
      } catch {
        return `${(cents / 100).toFixed(2)} ${code}`;
      }
    };
    const day = (iso) => {
      const date = iso ? new Date(iso) : null;
      if (!date || Number.isNaN(date.getTime())) return '';
      try { return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }); } catch { return date.toDateString(); }
    };
    const every = (plan) => (plan.every === 'once' ? 'one time' : plan.every === 'year' ? '/ year' : '/ month');
    // A cancelled plan whose paid time is up, as the server says (never judged by this device's clock).
    // The server lists it a little longer, until payments says it ended.
    const ended = (sub) => !!sub && sub.ended === true;
    const nameOf = (id) => {
      const plan = state && state.plans.find((p) => p.id === id);
      return plan ? plan.name : 'Your plan';
    };

    // ---- the answers ----
    const view = (data) => ({
      plans: Array.isArray(data && data.plans) ? data.plans : [],
      currency: (data && data.currency) || 'usd',
      accounts: !!(data && data.accounts),
      open: !!(data && data.open),
      signedIn: !!(data && data.signedIn),
      plan: (data && data.plan) || null,
      owned: Array.isArray(data && data.owned) ? data.owned : [],
      subscription: (data && data.subscription) || null,
      pending: !!(data && data.pending),
    });
    const apply = (next) => {
      state = next;
      failed = false;
      // The owner is told what is missing. Asked only then, and once.
      if (!isOwner && (!state.accounts || !state.open || !state.plans.length)) {
        kit.owner().then((yes) => { if (yes && !isOwner) { isOwner = true; paint(); } });
      }
      paint();
      document.dispatchEvent(new CustomEvent('vk-plans', { detail: state }));
      return state;
    };
    // An answer can come back after the person signed in or out, or after a later
    // call's answer. It is used only when it was asked as the person here now and
    // no later call is already shown.
    const take = (as, n, data) => {
      if (as !== who()) return false;
      if (n > applied) {
        applied = n;
        shown = as;
        apply(view(data));
      }
      return true;
    };
    const get = () => {
      const as = who();
      const n = ++asks;
      return kit.send('GET', '/api/plans/me').then((data) => (take(as, n, data) ? state : get()), (err) => {
        if (as !== who()) return get();
        if (!state) { failed = true; paint(); }
        throw err;
      });
    };

    const buy = async (id) => {
      const plan = String(id);
      // Nobody is signed in: an account first, then straight on to the checkout.
      if (!who() && window.vkSignIn) {
        wanted = { plan, at: Date.now() };
        window.vkSignIn.open('signup');
        return false;
      }
      const as = who();
      let data;
      try {
        data = await kit.send('POST', '/api/plans/checkout', { plan, back: location.pathname });
      } catch (err) {
        if (as !== who()) return false;
        throw err;
      }
      // Someone else is here now: they are not sent to a checkout the last person started, nor told how it went.
      if (as !== who()) return false;
      if (!data || typeof data.url !== 'string' || !/^https:/i.test(data.url)) throw new Error('Checkout could not be opened. Try again.');
      location.assign(data.url);
      return true;
    };
    const cancel = async () => {
      const as = who();
      const n = ++asks;
      const data = await kit.send('POST', '/api/plans/cancel', {});
      return take(as, n, data) ? state : get();
    };
    /**
     * After paying: ask the server until it knows. Resolves to { paid, wait }, or null when
     * someone else is here now: an answer or a refusal that belongs to an earlier sign-in
     * changes nothing. Rejects only for the person who came back.
     */
    const confirm = async (sessionId) => {
      const as = who(); // the person who came back from paying: asked as them only, and no more once they are gone
      for (let tries = 0; ; tries += 1) {
        const n = ++asks;
        let data;
        try {
          data = await kit.send('POST', '/api/plans/confirm', sessionId ? { sessionId } : {});
        } catch (err) {
          if (as !== who()) return null;
          throw err;
        }
        if (!take(as, n, data)) return null;
        if (!data.wait || tries >= 5) return { paid: !!data.paid, wait: !!data.wait };
        await new Promise((r) => setTimeout(r, 2500));
        if (as !== who()) return null;
      }
    };

    // ---- the cards ----
    const press = async (id) => {
      if (busy) return;
      busy = id;
      paint();
      try {
        if (await buy(id)) return; // on the way to the checkout: the button stays busy
      } catch (err) {
        kit.say(err.message, true);
        get().catch(quiet); // it may have said no because something changed
      }
      busy = '';
      paint();
    };

    let dialog = null;
    const closeAsk = () => {
      if (!dialog) return;
      const gone = dialog;
      dialog = null;
      try { if (gone.open && typeof gone.close === 'function') gone.close(); } catch { /* already closed */ }
      gone.remove();
    };
    /** "Cancel plan?": nothing is cancelled by one tap. */
    const askCancel = () => {
      const sub = state && state.subscription;
      if (!sub || dialog) return;
      const made = kit.el('dialog', 'vk-plans-ask');
      made.setAttribute('aria-labelledby', 'vk-plans-ask-title');
      made.addEventListener('close', () => { if (dialog === made) closeAsk(); });           // Esc
      made.addEventListener('click', (event) => { if (event.target === made) closeAsk(); }); // a tap outside it
      const article = kit.el('article');
      const head = kit.el('header');
      const x = kit.el('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.setAttribute('rel', 'prev');
      x.addEventListener('click', closeAsk);
      const title = kit.el('strong', '', 'Cancel plan?');
      title.id = 'vk-plans-ask-title';
      const heading = kit.el('p');
      heading.append(title);
      head.append(x, heading);
      const until = day(sub.renewsAt);
      const text = kit.el('p', '', sub.active
        ? (until ? `You keep ${nameOf(sub.plan)} until ${until}. After that it stops and you are not charged again.` : `You keep ${nameOf(sub.plan)} for the time you have paid for. After that it stops and you are not charged again.`)
        : 'Your plan is stopped and you are not charged for it again.');
      const row = kit.el('div', 'vk-plans-ask-row');
      const keep = kit.el('button', 'secondary', 'Keep plan');
      keep.type = 'button';
      keep.addEventListener('click', closeAsk);
      const stop = kit.el('button', '', 'Cancel plan');
      stop.type = 'button';
      stop.addEventListener('click', async () => {
        if (busy) return;
        busy = 'cancel';
        stop.setAttribute('aria-busy', 'true');
        stop.disabled = true;
        keep.disabled = true;
        try {
          const now = await cancel();
          const ends = day(now && now.subscription && now.subscription.endsAt);
          busy = '';
          closeAsk();
          paint();
          kit.say(ends ? `Cancelled. Your plan stays on until ${ends}.` : 'Cancelled.');
        } catch (err) {
          busy = '';
          closeAsk();
          paint();
          kit.say(err.message, true);
          get().catch(quiet);
        }
      });
      row.append(keep, stop);
      article.append(head, text, row);
      made.append(article);
      dialog = made;
      document.body.append(made);
      if (typeof made.showModal === 'function') made.showModal(); else made.setAttribute('open', '');
      keep.focus(); // the safe answer is the one under the thumb
    };

    const card = (plan) => {
      const sub = state.subscription;
      const subscribed = !!sub && sub.plan === plan.id;
      const unlocked = state.owned.includes(plan.id);
      const box = kit.el('div', subscribed || unlocked ? 'vk-plans-card vk-plans-mine' : 'vk-plans-card');
      box.append(kit.el('h3', 'vk-plans-name', plan.name));
      if (subscribed) box.append(kit.el('span', 'vk-plans-tag', ended(sub) ? 'Ended' : sub.active ? 'Your plan' : 'Pending'));
      else if (unlocked) box.append(kit.el('span', 'vk-plans-tag', 'Unlocked'));
      if (plan.about) box.append(kit.el('p', 'vk-plans-about', plan.about));
      const price = kit.el('p', 'vk-plans-price', `${money(plan.price, state.currency)} `);
      price.append(kit.el('small', '', every(plan)));
      box.append(price);
      const perks = kit.el('ul', 'vk-plans-perks');
      for (const perk of Array.isArray(plan.perks) ? plan.perks : []) perks.append(kit.el('li', '', perk));
      box.append(perks);
      if (subscribed || unlocked) return box;
      const closed = !state.accounts || !state.open;
      // One plan at a time: while a plan or a payment stands, the row below says what to do.
      if (!closed && (sub || state.pending)) return box;
      const go = kit.el('button', '', closed ? 'Coming soon' : plan.every === 'once' ? 'Unlock' : 'Subscribe');
      go.type = 'button';
      go.disabled = closed || !!busy;
      if (busy === plan.id) go.setAttribute('aria-busy', 'true');
      go.addEventListener('click', () => { press(plan.id); });
      box.append(go);
      return box;
    };

    /** "Manage plan": what the person has, when it renews or ends, and the way out. */
    const manage = () => {
      const sub = state.subscription;
      if (!sub && !state.pending) return null;
      const row = kit.el('div', 'vk-plans-manage');
      const words = kit.el('div');
      words.append(kit.el('strong', '', 'Manage plan'));
      let line = 'Your payment is on its way. This unlocks as soon as it arrives.';
      let canCancel = false;
      if (sub) {
        const name = nameOf(sub.plan);
        canCancel = sub.status !== 'incomplete' && !sub.endsAt;
        if (ended(sub)) line = `${name} has ended. You can pick a plan again in a moment.`;
        else if (!sub.active) line = sub.status === 'incomplete' ? 'Your first payment is being processed. Check back in a moment.' : `A payment for ${name} has not arrived yet.`;
        else if (sub.endsAt) line = `${name} is cancelled and stays on until ${day(sub.endsAt) || 'the end of the time you paid for'}.`;
        else if (day(sub.renewsAt)) line = `${name} renews on ${day(sub.renewsAt)}.`;
        else line = `${name} is on.`;
      }
      words.append(kit.el('p', '', line));
      if (sub && !ended(sub) && state.plans.length > 1) words.append(kit.el('p', 'vk-plans-note', 'To change plans, cancel this one first. You can pick another once it has ended.'));
      row.append(words);
      if (canCancel) {
        const stop = kit.el('button', 'secondary outline', 'Cancel plan');
        stop.type = 'button';
        stop.disabled = !!busy;
        stop.addEventListener('click', askCancel);
        row.append(stop);
      }
      return row;
    };

    const draw = () => {
      const section = kit.el('section', 'vk-plans');
      if (!state) {
        if (!failed) {
          section.append(kit.el('div', 'vk-plans-wait'));
          section.setAttribute('aria-busy', 'true');
          return section;
        }
        const row = kit.el('div', 'vk-plans-manage');
        const words = kit.el('div');
        words.append(kit.el('p', '', 'Plans could not be loaded.'));
        const again = kit.el('button', 'secondary outline', 'Try again');
        again.type = 'button';
        again.addEventListener('click', () => { failed = false; paint(); get().catch(quiet); });
        row.append(words, again);
        section.append(row);
        return section;
      }
      if (!state.plans.length) {
        if (isOwner) section.append(kit.el('p', 'vk-plans-note vk-plans-owner', 'Only you see this: there are no plans yet. Ask your agent to add one.'));
        return section;
      }
      if (!state.accounts) {
        section.append(isOwner
          ? kit.el('p', 'vk-plans-note vk-plans-owner', 'Only you see this: plans need accounts. Ask your agent to turn on sign-in.')
          : kit.el('p', 'vk-plans-note', 'Plans need an account, and this app does not have accounts yet.'));
      } else if (!state.open && isOwner) {
        section.append(kit.el('p', 'vk-plans-note vk-plans-owner', 'Only you see this: nobody can pay until Stripe is connected. Ask your agent: "Connect Stripe".'));
      }
      const cards = kit.el('div', 'vk-plans-cards');
      for (const plan of state.plans) cards.append(card(plan));
      section.append(cards);
      const row = manage();
      if (row) section.append(row);
      return section;
    };
    function paint() {
      for (const root of [...roots]) {
        if (!root.isConnected) { roots.delete(root); continue; }
        root.replaceChildren(draw());
      }
    }

    const mount = (el) => {
      kit.css('vk-plans-css', CSS);
      const spots = el ? [el] : [...document.querySelectorAll('[data-vk="plans"]')];
      for (const spot of spots) roots.add(spot);
      paint();
      if (spots.length && !state) get().catch(quiet);
    };

    window.vkPlans = { get, buy, cancel, mount };

    // A sign-in or sign-out changes whose plan this is: the last person's goes from
    // the screen at once, before the answer. ('vk-reset' is the mobile starter's
    // "the session just ended".)
    const personChanged = () => {
      const now = who();
      if (now === shown) return;
      shown = now;
      const picked = wanted;
      wanted = null;
      if (dialog) closeAsk();
      if (state) {
        applied = asks;
        apply({ ...state, signedIn: !!now, plan: null, owned: [], subscription: null, pending: false });
      }
      if (!roots.size && !picked) return;
      get().then((mine) => {
        // They picked a plan, then made an account: on to the checkout, unless they already have a plan.
        if (!picked || Date.now() - picked.at > WANT_MS || now !== who()) return;
        if (mine.signedIn && mine.open && !mine.subscription && !mine.pending && !mine.owned.includes(picked.plan)) press(picked.plan);
      }).catch(quiet);
    };
    for (const name of ['vk-session', 'vk-sign-in', 'vk-reset']) document.addEventListener(name, personChanged);

    // Back from the checkout with the browser's back button: the page is shown as it was left.
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      busy = '';
      paint();
      if (roots.size) get().catch(quiet);
    });
    // A payment on its way is asked about again when the person comes back to the page.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state && state.pending && roots.size) get().catch(quiet);
    });

    /** Back from the checkout? Reads the marks it left on the address and takes them off. */
    const landed = () => {
      let params;
      try { params = new URLSearchParams(location.search); } catch { return null; }
      const how = params.get('vk-plans');
      if (how !== 'paid' && how !== 'back') return null;
      const session = params.get('session_id') || '';
      params.delete('vk-plans');
      params.delete('session_id');
      const rest = params.toString();
      try { history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash); } catch { /* the address stays as it is */ }
      return how === 'paid' ? { sessionId: CHECKOUT_ID.test(session) ? session : null } : null;
    };

    kit.ready(() => {
      const paid = landed();
      mount();
      if (!paid) return;
      if (!who()) {
        kit.say('Sign in to see your plan.');
        return;
      }
      confirm(paid.sessionId).then((now) => {
        if (!now) return;
        if (now.paid) kit.say('Thank you. You are all set.');
        else if (now.wait) kit.say('Your payment is on its way. This unlocks as soon as it arrives.');
        else kit.say('That checkout did not finish. You can try again.', true);
      }, (err) => {
        kit.say(err.message, true);
        get().catch(quiet);
      });
    });
    kit.done();
  } catch (err) {
    console.error('[vk-features] plans:', err);
  }
})();
