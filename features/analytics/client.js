// analytics, the page side: counts visits, and shows the owner a small chart.
// (What is counted and kept: features/analytics/server.js. No cookie is set.)
//
// With the flag on, every page load is counted, and so is each tap on an element
// that has data-screen="name" or data-go="name" (the tab bar, for one).
//
//   vkAnalytics.hit('checkout')    count a visit to a screen the app names itself
//   vkAnalytics.summary(30)        owner only: Promise of { days, totals, top, today }
//   vkAnalytics.mount(el)          draw the owner's chart inside el
//
// The chart shows by itself, to the owner only, in <div data-vk="analytics"></div>
// when the page has one, else under the starter's own owner section.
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

    const hit = (screen) => {
      const name = String(screen || location.pathname || '/').slice(0, 60);
      // Counting is never worth an error on screen: a refused or failed hit is dropped.
      return kit.send('POST', '/api/analytics/hit', { screen: name }).then(() => true, () => false);
    };
    const summary = (days) => kit.send('GET', `/api/analytics/summary?days=${Number(days) > 0 ? Math.floor(Number(days)) : 14}`);

    const CSS = '.vk-stats-nums{display:flex;gap:1.5rem;margin-block:.75rem}.vk-stats-num{display:flex;flex-direction:column}.vk-stats-num strong{font-size:1.75rem;font-weight:800;line-height:1.1;color:var(--fg,inherit)}.vk-stats-num span,.vk-stats-ends,.vk-stats-top span{font-size:var(--text-xs,.75rem);color:var(--mute,#767676)}.vk-stats-bars{display:flex;align-items:flex-end;gap:3px;block-size:4.5rem}.vk-stats-bars i{flex:1;min-block-size:2px;border-radius:3px;background:var(--accent,#4f46e5);opacity:.85}.vk-stats-ends{display:flex;justify-content:space-between;margin-block:.375rem .75rem}.vk-stats-top{display:flex;justify-content:space-between;gap:1rem;padding-block:.375rem;border-block-start:1px solid var(--border,#ddd);font-size:var(--text-sm,.875rem)}.vk-stats-top b{font-weight:600;overflow-wrap:anywhere}';

    const number = (label, value) => {
      const box = kit.el('div', 'vk-stats-num');
      box.append(kit.el('strong', '', value), kit.el('span', '', label));
      return box;
    };
    const draw = (box, data) => {
      const days = Array.isArray(data.days) ? data.days : [];
      const totals = data.totals || {};
      box.replaceChildren(kit.el('h2', '', 'Visits'));
      box.append(kit.el('p', '', `The last ${days.length} days. Counted without cookies.`));
      const nums = kit.el('div', 'vk-stats-nums');
      nums.append(number('Visits', totals.visits || 0), number('Visitors', totals.visitors || 0));
      box.append(nums);
      const most = Math.max(1, ...days.map((d) => d.visits || 0));
      const bars = kit.el('div', 'vk-stats-bars');
      bars.setAttribute('role', 'img');
      bars.setAttribute('aria-label', `Visits a day, most ${most}`);
      for (const d of days) {
        const bar = kit.el('i');
        bar.style.blockSize = `${Math.round(((d.visits || 0) / most) * 100)}%`;
        bar.title = `${d.day}: ${d.visits || 0}`;
        bars.append(bar);
      }
      box.append(bars);
      const ends = kit.el('div', 'vk-stats-ends');
      ends.append(kit.el('span', '', days.length ? days[0].day : ''), kit.el('span', '', 'Today'));
      box.append(ends);
      for (const row of Array.isArray(data.top) ? data.top : []) {
        const line = kit.el('div', 'vk-stats-top');
        line.append(kit.el('b', '', row.screen), kit.el('span', '', row.visits));
        box.append(line);
      }
    };
    /** Draw the owner's chart inside el. Resolves to true when it is drawn, false for anyone but the owner. */
    const mount = async (el) => {
      if (!el) return false;
      kit.css('vk-analytics-css', CSS);
      let box = el.querySelector(':scope > .vk-stats');
      try {
        const data = await summary(14);
        if (!box) {
          box = kit.el('article', 'card vk-stats');
          el.append(box);
        }
        draw(box, data);
        return true;
      } catch {
        if (box) box.remove(); // not the owner (any more), or nothing to show
        return false;
      }
    };

    window.vkAnalytics = { hit, summary, mount };

    // Each tap on a tab or a "go to" button is a visit to that screen.
    document.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-screen],[data-go]') : null;
      if (target) hit(target.dataset.screen || target.dataset.go);
    });

    kit.ready(() => {
      const active = document.querySelector('.tab.active[data-screen]');
      hit(active ? active.dataset.screen : location.pathname);
      kit.owner().then((isOwner) => {
        if (!isOwner) return;
        let spot = document.querySelector('[data-vk="analytics"]');
        if (!spot) {
          // The starter's own owner section, when the page still has it: the chart goes right under.
          const after = document.getElementById('manage') || document.getElementById('inbox-section');
          if (!after || !after.parentNode) return;
          spot = kit.el('div');
          spot.dataset.vk = 'analytics';
          after.after(spot);
        }
        mount(spot);
      });
    });
    kit.done();
  } catch (err) {
    console.error('[vk-features] analytics:', err);
  }
})();
