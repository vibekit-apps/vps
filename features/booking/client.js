// booking, the page side: people pick a service, a day and a free time and ask to book it.
// (Server side, the services, the open hours, the time zone and what is saved:
// features/booking/server.js. Its top lines are the ones to change for a business.)
//
// In the page, with no code at all:
//
//   <div data-vk="booking"></div>    the services, the days and the free times, then a name and an
//                                    email or phone; below, this person's bookings, and for the
//                                    owner every upcoming one, to confirm or decline
//
// From the app's own code, to draw its own:
//
//   vkBooking.open({ service, date })   Promise of { timezone, today, services, days, service, date, times }
//                                       (both optional: the first service, the first day with a free time)
//   vkBooking.book({ service, date, time, name, contact, note })   Promise of the booking
//   vkBooking.mine()                    Promise of this person's upcoming bookings, soonest first
//   vkBooking.cancel(id)                cancel one of this person's own
//   vkBooking.all()                     the owner only: Promise of every upcoming booking, soonest first (none once they sign out)
//   vkBooking.decide(id, 'confirmed')   the owner only: or 'declined'; Promise of the booking (null once they sign out)
//   vkBooking.mount(el)                 fill el, and every data-vk="booking" inside it
//   document.addEventListener('vk-booking', (e) => e.detail.bookings)   after this person's list changes
//
// A booking is { id, service, serviceName, minutes, date: 'YYYY-MM-DD', time: 'HH:MM', status,
// name, contact, note }, its date and time on the business's clock. Its status is 'pending'
// until the owner decides, then 'confirmed' or 'declined', or 'cancelled' by its person. The
// owner gets an email for each new one. A signed-in person's bookings follow their account;
// anyone else's stay with this device.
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

    const CSS = '.vk-booking{display:grid;gap:1.5rem}.vk-booking section{display:grid;gap:.75rem;margin:0}.vk-booking h3{margin:0;font-size:1rem}.vk-booking-chips{display:flex;flex-wrap:wrap;gap:.5rem}.vk-booking-days{display:flex;gap:.5rem;margin-inline:-.25rem;padding:.25rem;overflow-x:auto;scroll-snap-type:x proximity;scrollbar-width:none;-webkit-overflow-scrolling:touch}.vk-booking-days::-webkit-scrollbar{display:none}.vk-booking-times{display:grid;grid-template-columns:repeat(auto-fill,minmax(5.5rem,1fr));gap:.5rem}button.vk-booking-chip.vk-booking-chip{all:unset;box-sizing:border-box;display:inline-flex;flex:none;flex-direction:column;align-items:center;justify-content:center;gap:.125rem;min-block-size:2.75rem;min-inline-size:2.75rem;padding:.375rem .875rem;border:1px solid var(--border,#e5e7eb);border-radius:var(--radius,.75rem);background:var(--card,#f4f4f5);color:var(--fg,#111);font-size:.9375rem;font-weight:600;line-height:1.2;text-align:center;cursor:pointer;scroll-snap-align:start;-webkit-tap-highlight-color:transparent}button.vk-booking-chip.vk-booking-chip[aria-pressed="true"]{border-color:var(--accent,#4f46e5);background:var(--accent,#4f46e5);color:var(--on-accent,#fff)}button.vk-booking-chip.vk-booking-chip:focus-visible{outline:2px solid var(--accent,#4f46e5);outline-offset:2px}.vk-booking-chip small{font-size:.75rem;font-weight:500;opacity:.8}button.vk-booking-chip.vk-booking-day{min-inline-size:4.25rem}.vk-booking-msg{margin:0;color:var(--mute,#6b7280);font-size:.875rem}.vk-booking-error{margin:0;color:var(--danger,#c62828);font-size:.875rem;font-weight:600;overflow-wrap:anywhere}.vk-booking-error:empty{display:none}.vk-booking form{display:grid;gap:.25rem;margin:0}.vk-booking form>button{inline-size:100%;min-block-size:3rem;margin-block-start:.25rem}.vk-booking-done{padding:1rem;border:1px solid var(--border,#e5e7eb);border-radius:var(--radius,.75rem);background:var(--card,#f4f4f5)}.vk-booking-done p{margin:0;overflow-wrap:anywhere}.vk-booking ul{display:grid;gap:.5rem;margin:0;padding:0}.vk-booking li{display:grid;gap:.5rem;margin:0;padding:.75rem;border:1px solid var(--border,#e5e7eb);border-radius:var(--radius,.75rem);background:var(--card,#f4f4f5);list-style:none}.vk-booking li p{margin:0;overflow-wrap:anywhere}.vk-booking li small{color:var(--mute,#6b7280)}.vk-booking-pill{justify-self:start;padding:.125rem .625rem;border-radius:999px;background:var(--raise,#e5e7eb);color:var(--fg,#111);font-size:.75rem;font-weight:700}.vk-booking-pill.vk-booking-confirmed{background:var(--ok,#2e7d32);color:var(--on-accent,#fff)}.vk-booking-pill.vk-booking-declined,.vk-booking-pill.vk-booking-cancelled{border:1px solid var(--border,#e5e7eb);background:none;color:var(--mute,#6b7280)}.vk-booking-acts{display:flex;flex-wrap:wrap;gap:.5rem}.vk-booking-acts>button{inline-size:auto;min-block-size:2.75rem;margin:0;padding-inline:1rem}@media (min-width:576px){.vk-booking li{grid-template-columns:minmax(0,1fr) auto;align-items:center}.vk-booking li>.vk-booking-acts{grid-column:2;grid-row:1/span 2;justify-content:flex-end}}';

    const DEVICE = 'vk-device';
    const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
    let memory = '';
    const newKey = () => {
      const bytes = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
      else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    };
    /** This device's random key: whose a booking is while nobody is signed in. */
    const device = () => {
      try {
        let key = localStorage.getItem(DEVICE) || '';
        if (!DEVICE_KEY.test(key)) {
          key = newKey();
          localStorage.setItem(DEVICE, key);
        }
        return key;
      } catch {
        return memory || (memory = newKey()); // storage is closed (private mode): the key lasts for this visit
      }
    };
    const call = (method, path, body) => kit.send(method, path, body, { 'X-VK-Device': device() });
    // Who is here: the session's token, or '' for this device.
    const who = () => kit.token() || '';

    // ---- words for days and times: the visitor's own way of writing them, on the business's clock ----
    const format = (options) => {
      try { return new Intl.DateTimeFormat(undefined, Object.assign({ timeZone: 'UTC' }, options)); } catch { return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'UTC' }, options)); }
    };
    const WEEKDAY = format({ weekday: 'short' });
    const SHORT = format({ month: 'short', day: 'numeric' });
    const LONG = format({ weekday: 'short', month: 'short', day: 'numeric' });
    const CLOCK = format({ hour: 'numeric', minute: '2-digit' });
    const asDate = (date, time) => new Date(`${date}T${time || '12:00'}:00Z`);
    const timeLabel = (date, time) => CLOCK.format(asDate(date, time));
    const dayLabel = (date) => LONG.format(asDate(date));
    const when = (b) => `${dayLabel(b.date)}, ${timeLabel(b.date, b.time)}`;
    const nextDay = (date) => new Date(asDate(date).getTime() + 86400000).toISOString().slice(0, 10);
    /** "Times are New York time", only for a visitor whose own clock is set elsewhere. */
    const zoneNote = (zone) => {
      let here = '';
      try { here = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* unknown: say it */ }
      return zone && zone !== here ? `Times are ${zone.split('/').pop().replace(/_/g, ' ')} time.` : '';
    };
    const STATUS = { pending: 'Waiting for confirmation', confirmed: 'Confirmed', declined: 'Declined', cancelled: 'Cancelled' };
    const pill = (status) => kit.el('span', `vk-booking-pill vk-booking-${status}`, STATUS[status] || status);
    const button = (label, cls, onClick) => {
      const b = kit.el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', onClick);
      return b;
    };
    const chip = (label, on, onClick, small, cls) => {
      const b = button(label, `vk-booking-chip${cls ? ` ${cls}` : ''}`, onClick);
      if (small) b.appendChild(kit.el('small', '', small));
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      return b;
    };

    // ---- this person's bookings, and the owner's list ----
    let mineList = [];   // soonest first
    let allList = [];    // the owner's: every upcoming one
    let isOwner = false;
    let shown = who();   // whose bookings mineList is
    let reads = 0;       // counts the reads of mineList, in the order they were made
    let applied = 0;     // the read whose answer mineList shows
    let allReads = 0;
    let allApplied = 0;
    let asking = '';     // the booking whose Cancel was tapped once: asks "sure?" in its row
    const busy = new Set(); // bookings with a cancel or a decision on its way
    const widgets = new Set();

    const changed = () => {
      for (const w of widgets) {
        if (w.root.isConnected) w.lists(); else widgets.delete(w);
      }
      document.dispatchEvent(new CustomEvent('vk-booking', { detail: { bookings: [...mineList] } }));
    };
    const listOf = (data) => (Array.isArray(data && data.bookings) ? data.bookings : []);
    // An answer can come back after the person signed in or out, or after a later read's
    // answer: it is used only when it was asked as the person here now, and nothing newer is shown.
    const mine = async () => {
      const as = who();
      if (as !== shown) {
        // Someone else is here now: the last person's bookings go at once, before the answer.
        shown = as;
        mineList = [];
        applied = reads;
        changed();
      }
      const n = ++reads;
      const got = listOf(await call('GET', '/api/booking/mine'));
      if (as !== who()) return mine();
      if (n > applied) {
        applied = n;
        mineList = got;
        changed();
      }
      return got;
    };
    // The owner's own calls (the list, a decision). Their answers name other people, so one
    // that comes back after the owner signed out is not handed on: it resolves to null.
    let drops = 0;       // counts the times the owner's list was dropped (a sign-out, or "not the owner")
    const asOwner = async (method, path, body) => {
      const d = drops;
      const data = await call(method, path, body);
      return d === drops ? data : null;
    };
    const all = async () => {
      const n = ++allReads;
      const got = listOf(await asOwner('GET', '/api/booking/all'));
      if (n > allApplied) {
        allApplied = n;
        allList = got;
        changed();
      }
      return got;
    };
    const refresh = () => {
      mine().catch(() => {});
      if (isOwner) all().catch(() => {});
    };
    // Whether the person here is the owner is asked again whenever the session changes. Only the
    // newest ask's answer is used, so a late "yes" for an owner who has signed out shows nothing.
    let ownerAsks = 0;
    const dropAll = () => {
      isOwner = false;
      allList = [];
      allApplied = allReads;
      drops += 1;            // an owner's read still on its way is dropped, its answer to the caller too
    };
    const checkOwner = (ask) => {
      const n = ++ownerAsks;
      ask.then((yes) => {
        if (n !== ownerAsks) return;
        if (!yes) {
          if (isOwner) { dropAll(); changed(); }
          return;
        }
        isOwner = true;
        all().catch(() => {});
      });
    };

    const open = (options) => {
      const q = new URLSearchParams();
      if (options && options.service) q.set('service', options.service);
      if (options && options.date) q.set('date', options.date);
      const query = q.toString();
      return call('GET', `/api/booking/open${query ? `?${query}` : ''}`);
    };
    const book = async (details) => {
      const data = await call('POST', '/api/booking/book', details);
      refresh();
      return data.booking;
    };
    const act = async (id, path, body, send = call) => {
      busy.add(id);
      changed();
      try {
        const data = await send('POST', path, body);
        return data ? data.booking : null;
      } finally {
        busy.delete(id);
        refresh();
      }
    };
    const cancel = (id) => act(String(id), '/api/booking/cancel', { id: String(id) });
    const decide = (id, status) => act(String(id), '/api/booking/decide', { id: String(id), status }, asOwner);

    // ---- one widget in the page ----
    const contactLink = (contact) => {
      if (/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(contact)) {
        const a = kit.el('a', '', contact);
        a.href = `mailto:${contact}`;
        return a;
      }
      const digits = contact.replace(/[^\d+]/g, '');
      if (/^\+?\d{5,}$/.test(digits) && /^[+\d\s().-]+$/.test(contact)) {
        const a = kit.el('a', '', contact);
        a.href = `tel:${digits}`;
        return a;
      }
      return kit.el('span', '', contact);
    };
    const row = (b, owner) => {
      const li = kit.el('li');
      const about = kit.el('div');
      about.append(kit.el('p', '', when(b)), kit.el('small', '', `${b.serviceName} · ${b.minutes} min`));
      if (owner) {
        const person = kit.el('p');
        person.append(kit.el('strong', '', b.name), document.createTextNode(' · '), contactLink(b.contact));
        about.appendChild(person);
        if (b.note) about.appendChild(kit.el('p', 'vk-booking-msg', b.note));
      }
      li.append(about, pill(b.status));
      const acts = kit.el('div', 'vk-booking-acts');
      const wait = busy.has(b.id);
      const fail = (err) => kit.say(err.message, true);
      if (owner) {
        if (b.status === 'pending') acts.appendChild(button('Confirm', '', () => decide(b.id, 'confirmed').catch(fail)));
        acts.appendChild(button('Decline', 'secondary', () => decide(b.id, 'declined').catch(fail)));
      } else if (b.status !== 'pending' && b.status !== 'confirmed') {
        // Declined or cancelled: nothing left to do with it.
      } else if (asking === b.id) {
        acts.append(
          button('Yes, cancel it', '', () => { asking = ''; cancel(b.id).catch(fail); }),
          button('Keep it', 'secondary', () => { asking = ''; changed(); }),
        );
      } else {
        acts.appendChild(button('Cancel', 'secondary', () => { asking = b.id; changed(); }));
      }
      for (const a of acts.children) {
        a.disabled = wait;
        if (wait) a.setAttribute('aria-busy', 'true');
      }
      if (acts.children.length) li.appendChild(acts);
      return li;
    };

    const build = (spot) => {
      kit.css('vk-booking-css', CSS);
      const root = kit.el('div', 'vk-booking');
      const pick = kit.el('section');
      const services = kit.el('div', 'vk-booking-chips');
      services.setAttribute('role', 'group');
      services.setAttribute('aria-label', 'Service');
      const days = kit.el('div', 'vk-booking-days');
      days.setAttribute('role', 'group');
      days.setAttribute('aria-label', 'Day');
      const zone = kit.el('p', 'vk-booking-msg');
      const times = kit.el('div', 'vk-booking-times');
      times.setAttribute('role', 'group');
      times.setAttribute('aria-label', 'Time');
      const status = kit.el('p', 'vk-booking-msg');
      status.setAttribute('role', 'status');

      const form = kit.el('form');
      form.noValidate = true; // the server's words, in the error line, rather than the browser's bubble
      const field = (label, input) => {
        const wrap = kit.el('label', '', label);
        wrap.appendChild(input);
        return wrap;
      };
      const name = kit.el('input');
      Object.assign(name, { type: 'text', autocomplete: 'name', maxLength: 80, required: true });
      const contact = kit.el('input');
      Object.assign(contact, { type: 'text', autocomplete: 'email', maxLength: 120, required: true });
      const note = kit.el('textarea');
      Object.assign(note, { rows: 2, maxLength: 500 });
      const send = kit.el('button');
      send.type = 'submit';
      const error = kit.el('p', 'vk-booking-error');
      error.setAttribute('role', 'alert');
      form.append(field('Your name', name), field('Email or phone', contact), field('Note (optional)', note), error, send);

      const done = kit.el('div', 'vk-booking-done');
      pick.append(services, days, zone, times, status, form, done);

      const mineBox = kit.el('section');
      const ownerBox = kit.el('section');
      root.append(pick, mineBox, ownerBox);
      spot.appendChild(root);

      const state = { setup: null, service: '', date: '', times: [], time: '', loading: true, failed: '', sending: false, made: null };
      let asks = 0;
      const load = async (service, date) => {
        const n = ++asks;
        state.loading = true;
        state.failed = '';
        draw();
        try {
          const data = await open({ service, date });
          if (n !== asks) return;
          state.setup = data;
          state.service = data.service;
          state.date = data.date || '';
          state.times = Array.isArray(data.times) ? data.times : [];
          if (!state.times.includes(state.time)) state.time = '';
        } catch (err) {
          if (n !== asks) return;
          state.failed = err.message;
        }
        state.loading = false;
        draw();
      };
      const choose = (service, date) => {
        state.time = '';
        error.textContent = '';
        load(service, date);
      };

      const draw = () => {
        const s = state.setup;
        const made = state.made;
        for (const node of [services, days, zone, times, status, form]) node.hidden = !!made;
        done.hidden = !made;
        if (made) {
          done.textContent = '';
          done.append(
            kit.el('p', '', `Asked for ${made.serviceName}, ${when(made)}.`),
            kit.el('p', 'vk-booking-msg', 'It shows as waiting until it is confirmed, under Your bookings.'),
            button('Book another time', 'secondary', () => { state.made = null; choose(state.service, state.date); }),
          );
          return;
        }
        services.textContent = '';
        services.hidden = !s || s.services.length < 2;
        if (s) {
          for (const sv of s.services) services.appendChild(chip(sv.name, sv.id === state.service, () => { if (sv.id !== state.service) choose(sv.id, state.date); }, `${sv.minutes} min`));
        }
        days.textContent = '';
        days.hidden = !s || !s.days.length;
        if (s) {
          for (const d of s.days) {
            const top = d === s.today ? 'Today' : d === nextDay(s.today) ? 'Tomorrow' : WEEKDAY.format(asDate(d));
            days.appendChild(chip(top, d === state.date, () => { if (d !== state.date) choose(state.service, d); }, SHORT.format(asDate(d)), 'vk-booking-day'));
          }
        }
        zone.textContent = s ? zoneNote(s.timezone) : '';
        zone.hidden = !zone.textContent;
        times.textContent = '';
        for (const t of state.loading ? [] : state.times) {
          times.appendChild(chip(timeLabel(state.date, t), t === state.time, () => {
            state.time = t;
            error.textContent = '';
            draw();
            form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }));
        }
        times.hidden = !times.children.length;
        status.textContent = '';
        if (state.failed) {
          status.appendChild(kit.el('span', 'vk-booking-error', `${state.failed} `));
          status.appendChild(button('Try again', 'secondary', () => load(state.service, state.date)));
        } else if (state.loading) {
          status.textContent = 'Finding free times…';
        } else if (s && !s.days.length) {
          status.textContent = 'No times can be booked right now.';
        } else if (!state.times.length) {
          status.textContent = `No free times on ${dayLabel(state.date)}. Pick another day.`;
        }
        status.hidden = !status.textContent;
        form.hidden = !state.time;
        send.textContent = state.time ? `Book ${dayLabel(state.date)}, ${timeLabel(state.date, state.time)}` : 'Book';
        send.disabled = state.sending;
        if (state.sending) send.setAttribute('aria-busy', 'true'); else send.removeAttribute('aria-busy');
      };

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (state.sending || !state.time) return;
        error.textContent = '';
        state.sending = true;
        draw();
        try {
          state.made = await book({ service: state.service, date: state.date, time: state.time, name: name.value, contact: contact.value, note: note.value });
          note.value = '';
          state.time = '';
        } catch (err) {
          error.textContent = err.message;
          // Taken or too soon now: the free times are read again (the person's words stay).
          if (err.status === 409) load(state.service, state.date);
        }
        state.sending = false;
        draw();
      });

      const lists = () => {
        mineBox.textContent = '';
        mineBox.hidden = !mineList.length;
        if (mineList.length) {
          const ul = kit.el('ul');
          for (const b of mineList) ul.appendChild(row(b, false));
          mineBox.append(kit.el('h3', '', 'Your bookings'), ul);
        }
        ownerBox.textContent = '';
        ownerBox.hidden = !isOwner;
        if (isOwner) {
          const ul = kit.el('ul');
          for (const b of allList) ul.appendChild(row(b, true));
          ownerBox.append(kit.el('h3', '', 'Bookings to answer'), kit.el('p', 'vk-booking-msg', allList.length ? 'Only you see this list. Each new one is also emailed to you.' : 'None yet. Each new one shows here and is emailed to you.'));
          if (allList.length) ownerBox.appendChild(ul);
        }
      };
      widgets.add({ root, lists });
      draw();
      lists();
      load();
    };

    const mount = (root) => {
      const el = root || document;
      const found = [...el.querySelectorAll('[data-vk="booking"]')];
      if (el.matches && el.matches('[data-vk="booking"]')) found.unshift(el);
      const fresh = found.filter((spot) => !spot.querySelector('.vk-booking'));
      if (!fresh.length) return;
      fresh.forEach(build);
      // Only in a page that shows the widget: the person's own list, and the owner's.
      mine().catch(() => {});
      checkOwner(kit.owner());
    };

    window.vkBooking = { open, book, mine, cancel, all, decide, mount };

    // A sign-in or sign-out changes whose bookings these are, and maybe who the owner is.
    // ('vk-reset' is the mobile starter's "the session just ended", the owner's sign-out
    // included: the owner's list goes at once.) Nothing is asked in a page with no widget.
    for (const eventName of ['vk-session', 'vk-sign-in', 'vk-reset']) {
      document.addEventListener(eventName, () => {
        asking = '';
        if (eventName === 'vk-reset') {
          // Both lists go before anything is drawn or told, and the reads still on their way with them.
          dropAll();
          ownerAsks += 1; // an owner check still on its way is dropped too
          shown = who();
          mineList = [];
          applied = reads;
          changed();
        }
        if (widgets.size) {
          mine().catch(() => {});
          checkOwner(kit.send('GET', '/api/owner/me').then((me) => !!(me && me.owner), () => false));
        } else if (who() !== shown) {
          shown = who();
          mineList = [];
          applied = reads;
          changed();
        }
      });
    }
    kit.ready(() => { mount(document); });
    kit.done();
  } catch (err) {
    console.error('[vk-features] booking:', err);
  }
})();
