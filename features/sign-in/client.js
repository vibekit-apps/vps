// sign-in, the page side: accounts with an email and a password.
// (Server side and what is saved: features/sign-in/server.js and auth.js.)
//
// With the flag on, a "Sign in" button shows in the top bar; it opens a small
// window to sign in or make an account. To put the button somewhere else:
//
//   <span data-vk="sign-in"></span>
//
// From the app's own code:
//
//   vkSignIn.user()           { id, email, name, createdAt }, or null, straight away
//   vkSignIn.ready            Promise of the same, once the saved session is checked
//   vkSignIn.open()           open the sign-in window (the account window when signed in)
//   vkSignIn.signOut()        Promise, signed out when it resolves
//   vkSignIn.fetch(url, opt)  fetch() that sends who is signed in to the app's own /api routes
//   document.addEventListener('vk-sign-in', (e) => e.detail.user)   after each sign-in or sign-out
//                             (user is null while a new session is still being checked)
//
// On the server, a route knows who is asking with
//   require('./features/sign-in/auth').userFor(req)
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

    const TOKEN = 'vk-sign-in-token';
    const CSS = '@media (max-width:575px){nav.top ul:last-child li.vk-sign-in-item.vk-sign-in-item{display:flex}}dialog.vk-sign-in>article{max-inline-size:26rem}dialog.vk-sign-in button[rel=prev]{box-shadow:none}dialog.vk-sign-in form{margin-block-end:0}.vk-sign-in-status{min-block-size:1.5rem;margin-block-end:.5rem;color:var(--danger,#c62828);font-size:var(--text-sm,.875rem)}.vk-sign-in-swap{inline-size:100%;margin-block:.75rem 0}';

    let memory = null;  // the token for this visit only, while the browser's storage cannot be used (private mode)
    let closed = false; // true from a read or a save that storage refused, until a save works again
    let user = null;
    let dialog = null;

    // Storage is the one answer whenever it works: every tab reads the same one, so a
    // sign-out in another tab is a sign-out here too. The copy in memory is not a
    // second place to look, or this tab would stay signed in after that.
    const token = () => {
      if (closed) return memory;
      try {
        return localStorage.getItem(TOKEN) || null;
      } catch {
        closed = true;
        return memory;
      }
    };
    const keepToken = (value) => {
      try {
        if (value) localStorage.setItem(TOKEN, value); else localStorage.removeItem(TOKEN);
        closed = false;
        memory = null;
      } catch {
        closed = true;
        memory = value || null;
      }
    };
    // The session everything on the screen was drawn for. It is set before the server
    // has said whose session it is: other features (Favorites) already read and draw
    // with the saved token while that answer is on its way.
    let drawn = token();

    const paintButtons = () => {
      for (const button of document.querySelectorAll('.vk-sign-in-button')) button.textContent = user ? 'Account' : 'Sign in';
    };
    const setUser = (next) => {
      const before = user ? user.id : null;
      const from = drawn;
      user = next || null;
      drawn = token();
      paintButtons();
      // The page is told when the person changed, and also when only the session did
      // (taken away or replaced before the server said whose it was): what was drawn
      // with the last session is not this one's.
      if ((user ? user.id : null) !== before || drawn !== from) document.dispatchEvent(new CustomEvent('vk-sign-in', { detail: { user } }));
      return user;
    };

    /** Ask the server who the saved session belongs to. A session it no longer knows is dropped. */
    const check = async () => {
      const held = token();
      if (!held) return setUser(null);
      try {
        const data = await kit.send('GET', '/api/sign-in/me');
        // The answer is about the session it was asked with. After a sign-in or a
        // sign-out in the meantime (here or in another tab) it is about a session that
        // is no longer the one here, and using it would undo that sign-in or sign-out.
        if (token() !== held) return user;
        if (!data || !data.user) keepToken(null);
        return setUser(data && data.user);
      } catch {
        return user; // no answer (offline): keep what we knew
      }
    };
    const enter = async (path, fields) => {
      const data = await kit.send('POST', path, fields);
      keepToken(data.token);
      return setUser(data.user);
    };
    const signOut = async () => {
      // The call goes out with the session as it is now, and the page is signed out at
      // once: a late answer has nothing left to change, so it cannot end a sign-in made
      // while it was on its way.
      const told = kit.send('POST', '/api/sign-in/logout').catch(() => { /* signed out here whatever the server said */ });
      keepToken(null);
      setUser(null);
      await told;
    };
    const signedFetch = (url, options) => {
      const opt = Object.assign({}, options);
      const headers = new Headers(opt.headers || {});
      const bearer = token();
      if (bearer && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${bearer}`);
      opt.headers = headers;
      return fetch(url, opt);
    };

    // ---- the window ----
    const close = () => {
      if (!dialog) return;
      const gone = dialog;
      dialog = null;
      try { if (gone.open && typeof gone.close === 'function') gone.close(); } catch { /* already closed */ }
      gone.remove();
    };
    const input = (form, label, type, name, autocomplete) => {
      const box = kit.el('label', '', label);
      const field = kit.el('input');
      field.type = type;
      field.name = name;
      field.setAttribute('autocomplete', autocomplete);
      field.required = name !== 'name';
      box.append(field);
      form.append(box);
      return field;
    };
    const draw = (mode) => {
      const article = kit.el('article');
      const head = kit.el('header');
      const x = kit.el('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.setAttribute('rel', 'prev');
      x.addEventListener('click', close);
      const title = kit.el('strong', '', user ? 'Your account' : mode === 'signup' ? 'Create an account' : 'Sign in');
      title.id = 'vk-sign-in-title';
      const heading = kit.el('p');
      heading.append(title);
      head.append(x, heading);
      article.append(head);

      if (user) {
        article.append(kit.el('p', '', `Signed in as ${user.email}`));
        const out = kit.el('button', 'secondary', 'Sign out');
        out.type = 'button';
        out.addEventListener('click', async () => {
          out.setAttribute('aria-busy', 'true');
          out.disabled = true;
          await signOut();
          close();
        });
        article.append(out);
      } else {
        const form = kit.el('form');
        form.noValidate = true;
        const name = mode === 'signup' ? input(form, 'Name', 'text', 'name', 'name') : null;
        const email = input(form, 'Email', 'email', 'email', 'email');
        const password = input(form, 'Password', 'password', 'password', mode === 'signup' ? 'new-password' : 'current-password');
        if (mode === 'signup') form.append(kit.el('small', '', 'At least 8 characters.'));
        const status = kit.el('p', 'vk-sign-in-status');
        status.setAttribute('role', 'status');
        const go = kit.el('button', '', mode === 'signup' ? 'Create account' : 'Sign in');
        go.type = 'submit';
        form.append(status, go);
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          status.textContent = '';
          go.setAttribute('aria-busy', 'true');
          go.disabled = true;
          try {
            const fields = { email: email.value.trim(), password: password.value };
            if (name && name.value.trim()) fields.name = name.value.trim();
            await enter(mode === 'signup' ? '/api/sign-in/signup' : '/api/sign-in/login', fields);
            close();
          } catch (err) {
            status.textContent = err.message;
            go.removeAttribute('aria-busy');
            go.disabled = false;
          }
        });
        const swap = kit.el('button', 'secondary outline vk-sign-in-swap', mode === 'signup' ? 'I already have an account' : 'Create an account');
        swap.type = 'button';
        swap.addEventListener('click', () => draw(mode === 'signup' ? 'login' : 'signup'));
        article.append(form, swap);
      }
      dialog.replaceChildren(article);
      const firstField = article.querySelector('input');
      if (firstField) firstField.focus();
    };
    const open = (mode) => {
      kit.css('vk-sign-in-css', CSS);
      if (!dialog || !dialog.isConnected) {
        const made = kit.el('dialog', 'vk-sign-in');
        made.setAttribute('aria-labelledby', 'vk-sign-in-title');
        made.addEventListener('close', () => { if (dialog === made) close(); });           // Esc
        made.addEventListener('click', (event) => { if (event.target === made) close(); }); // a tap outside it
        dialog = made;
        document.body.append(made);
        if (typeof made.showModal === 'function') made.showModal(); else made.setAttribute('open', '');
      }
      draw(mode === 'signup' ? 'signup' : 'login');
      return dialog;
    };

    // Set before the first check: the check itself reads the token through window.vkSignIn.
    window.vkSignIn = { user: () => user, ready: null, open, close, signOut, token, fetch: signedFetch };
    window.vkSignIn.ready = check();

    // Signed in or out in another tab: this one follows. When the token here is no
    // longer the one the screen was drawn for (taken away by a sign-out, or replaced
    // by someone else's sign-in), the account goes from the screen at once, without
    // waiting for the server, and so does everything drawn for it (its account window,
    // the Favorites of that account). That holds too while the server has not yet
    // said whose the first token was: its Favorites are already on the screen by then.
    // A new token is then asked about.
    // (event.key is null when the other tab cleared all of the site's storage.)
    window.addEventListener('storage', (event) => {
      if (event.key !== TOKEN && event.key !== null) return;
      const held = token();
      if (held !== drawn) {
        if (user) close(); // the account window was this account's
        setUser(null);
      }
      if (held) check();
    });

    const button = () => {
      const made = kit.el('a', 'secondary vk-sign-in-button', user ? 'Account' : 'Sign in');
      made.href = '#sign-in';
      made.setAttribute('role', 'button');
      made.addEventListener('click', (event) => {
        event.preventDefault();
        open();
      });
      return made;
    };
    kit.ready(() => {
      const spots = [...document.querySelectorAll('[data-vk="sign-in"]')];
      if (!spots.length) {
        // The starter's own top bar, when the page still has it: just before its last button.
        const last = document.querySelector('nav.top ul:last-child > li:last-child');
        if (last) {
          const item = kit.el('li', 'vk-sign-in-item');
          item.dataset.vk = 'sign-in';
          last.before(item);
          spots.push(item);
        }
      }
      if (spots.length) kit.css('vk-sign-in-css', CSS);
      for (const spot of spots) {
        if (!spot.querySelector('.vk-sign-in-button')) spot.append(button());
      }
    });
    kit.done();
  } catch (err) {
    console.error('[vk-features] sign-in:', err);
  }
})();
