// favorites, the page side: a heart on anything, kept for each person.
// (Server side and what is saved: features/favorites/server.js.)
//
// In the page, with no code at all:
//
//   <span data-vk="favorites" data-id="recipe-12"></span>    a heart button is put here
//
// From the app's own code:
//
//   vkFavorites.button(id)         a ready heart <button> to place anywhere
//   vkFavorites.mount(el)          fill el, and every data-vk="favorites" inside it, with hearts
//   vkFavorites.toggle(id)         save or drop it; resolves to true when it is now saved
//   vkFavorites.toggle(id, true)   save it whatever it was (false drops it)
//   vkFavorites.has(id)            true or false, straight away
//   vkFavorites.list()             Promise of every saved id, oldest first
//   document.addEventListener('vk-favorites', (e) => e.detail.ids)   after each change
//
// An id is any name the app gives a thing, up to 200 characters. A signed-in
// person's favorites follow their account; anyone else's stay with this device.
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

    const DEVICE = 'vk-device';
    const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
    let memory = '';
    const newKey = () => {
      const bytes = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
      else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    };
    /** This device's random key: what a list is kept under while nobody is signed in. */
    const device = () => {
      try {
        let key = localStorage.getItem(DEVICE) || '';
        if (!DEVICE_KEY.test(key)) {
          key = newKey();
          localStorage.setItem(DEVICE, key);
        }
        return key;
      } catch {
        return memory || (memory = newKey()); // storage is closed (private mode): the list lasts for this visit
      }
    };
    const call = (method, path, body) => kit.send(method, path, body, { 'X-VK-Device': device() });

    // Who a call is made as: the session's token, or '' for this device's own list.
    // Every call is sent with the token of that moment, so the token at the start of
    // a call says whose list its answer is.
    const who = () => kit.token() || '';

    let ids = new Set();
    let shown = who();    // whose list `ids` is
    let loading = null;   // the newest read of that list
    let asks = 0;         // counts the calls, in the order they were made
    let applied = 0;      // the call whose answer `ids` shows

    const paint = (button) => {
      const on = ids.has(button.dataset.vkId);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.textContent = on ? '♥' : '♡';
    };
    const changed = () => {
      for (const button of document.querySelectorAll('button.vk-heart')) paint(button);
      document.dispatchEvent(new CustomEvent('vk-favorites', { detail: { ids: [...ids] } }));
    };
    const idsOf = (data) => new Set(Array.isArray(data && data.ids) ? data.ids : []);
    // An answer can come back after the person signed in or out, or after a later
    // call's answer. It is used only when it was asked as the person here now
    // (otherwise it is someone else's list) and no later call is already shown.
    const load = () => {
      const as = who();
      if (as !== shown) {
        // Someone else is here now: the last person's hearts go at once, before the answer.
        shown = as;
        ids = new Set();
        applied = asks;
        changed();
      }
      const n = ++asks;
      const mine = call('GET', '/api/favorites/list').then((data) => {
        if (as !== who()) return list();
        if (n > applied) {
          applied = n;
          ids = idsOf(data);
          changed();
        }
        return loading === mine ? [...ids] : loading; // a newer read is on its way: its answer is the one to give
      }, () => (as !== who() ? list() : [...ids]));
      loading = mine;
      return mine;
    };

    const has = (id) => ids.has(String(id));
    const list = () => (loading && who() === shown ? loading : load());
    const toggle = async (id, on) => {
      const key = String(id);
      const as = who();
      if (as !== shown) load(); // start from this person's list (empty until it is read), never the last person's
      const n = ++asks;
      const want = typeof on === 'boolean' ? on : !ids.has(key);
      const was = ids.has(key);
      // Shown at once, then put right if the server says otherwise.
      if (want) ids.add(key); else ids.delete(key);
      changed();
      try {
        const data = await call('POST', '/api/favorites/toggle', { id: key, on: want });
        if (as !== who()) return (await list()).includes(key);
        if (n > applied) {
          applied = n;
          ids = idsOf(data);
        }
      } catch (err) {
        if (as !== who()) return (await list()).includes(key);
        if (n > applied) { if (was) ids.add(key); else ids.delete(key); }
        kit.say(err.message, true);
      }
      changed();
      return ids.has(key);
    };

    const button = (id) => {
      kit.css('vk-favorites-css', 'button.vk-heart.vk-heart{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;inline-size:2.75rem;block-size:2.75rem;border-radius:50%;font-size:1.5rem;line-height:1;color:var(--mute,#767676);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .12s ease}button.vk-heart.vk-heart[aria-pressed="true"]{color:var(--accent,#e0245e)}button.vk-heart.vk-heart:active{transform:scale(.88)}button.vk-heart.vk-heart:focus-visible{outline:2px solid var(--accent,#e0245e);outline-offset:2px}');
      const heart = kit.el('button', 'vk-heart');
      heart.type = 'button';
      heart.dataset.vkId = String(id);
      heart.setAttribute('aria-label', 'Favorite');
      heart.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation(); // a heart inside a row or a link does not also open it
        toggle(heart.dataset.vkId);
      });
      paint(heart);
      return heart;
    };
    const fill = (spot) => {
      const id = spot.dataset.id;
      if (!id || spot.querySelector('button.vk-heart')) return;
      spot.appendChild(button(id));
    };
    const mount = (root) => {
      const el = root || document;
      if (el.matches && el.matches('[data-vk="favorites"]')) fill(el);
      for (const spot of el.querySelectorAll('[data-vk="favorites"][data-id]')) fill(spot);
    };

    window.vkFavorites = { has, list, toggle, button, mount };

    // A sign-in or sign-out changes whose list this is. ('vk-reset' is the mobile
    // starter's "the session just ended": the hearts go then, not when it next knows who is here.)
    for (const name of ['vk-session', 'vk-sign-in', 'vk-reset']) document.addEventListener(name, () => { load(); });
    kit.ready(() => {
      mount(document);
      load();
    });
    kit.done();
  } catch (err) {
    console.error('[vk-features] favorites:', err);
  }
})();
