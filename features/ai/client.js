// ai, the page side: a chat with an AI helper that can also read photos, and AI
// characters that talk to each other while the person watches or jumps in.
// (Server side, the limits and the lines that say what the helper is for and how
// the characters talk: features/ai/server.js. To change those, edit SYSTEM and
// TALK_SYSTEM there.)
//
// With the flag on, an "Ask AI" button floats in the bottom corner; a tap opens
// the chat, and the people button at the chat's top opens the AI characters. To
// put a button somewhere else (then nothing floats):
//
//   <span data-vk="ai"></span>               Ask AI
//   <span data-vk="ai-characters"></span>    AI characters
//
// From the app's own code:
//
//   vkAi.open()                      open the chat
//   vkAi.close()                     close it (the conversation is kept)
//   vkAi.clear()                     start a new conversation
//   vkAi.ask('Name three soups')     one question, no chat: Promise of the answer's text
//   vkAi.ask('What is this?', [dataUrl])   the same with photos (data URLs, at most 4;
//                                          shrinkPhoto(file) in shrink-photo.js makes one)
//   vkAi.characters()                open the AI characters
//   vkAi.cast([{ name, persona, emoji }])   the app's own characters: shown first, not
//                                    editable, not saved (set them on each load). Up to 24;
//                                    a name up to 40 characters, a persona up to 400
//   vkAi.talk({ names: ['Sage', 'Spark'], topic: 'Pirates' })   start a conversation
//                                    between 2 to 6 characters by name (topic optional;
//                                    otherwise the picker opens with those chosen)
//
// The chat lives in this page only: nothing is saved, and a reload, a sign-in or a
// sign-out starts a new one. Each ask sends the newest messages that fit the
// server's limits.
//
// AI characters: the person makes their own (up to 24; Sage and Spark are there to
// start), picks 2 to 6 and maybe a topic, and taps Start. They speak in turn, 4
// lines a tap; Continue gives 4 more, and a line the person types jumps in, with 4
// more after it. Talking stops on Stop, Back, closing, or the page going to the
// background: nothing talks while nobody is looking. Characters and conversations
// (the newest 20, 120 lines each) stay on this device, apart for each signed-in
// person and for visitors.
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

    const CSS = 'button.vk-ai-open{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;inline-size:auto;min-block-size:3rem;margin:0;padding:0 1.125rem;border:0;border-radius:999px;background:var(--accent,#2563eb);color:var(--on-accent,#fff);font:inherit;font-size:var(--text-sm,.875rem);font-weight:700;line-height:1;box-shadow:0 .5rem 1.5rem rgba(0,0,0,.25);cursor:pointer}button.vk-ai-fab{position:fixed;inset-block-end:calc(1.25rem + env(safe-area-inset-bottom));inset-inline-end:1.25rem;z-index:30}body:has(nav.tabbar) button.vk-ai-fab{inset-block-end:calc(var(--tabbar,4rem) + 1rem)}.vk-ai-ico{flex:none;inline-size:1.25rem;block-size:1.25rem;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}'
      + 'dialog.vk-ai{position:fixed;inset-block:var(--vk-ai-top,0px) auto;inset-inline:0;z-index:70;box-sizing:border-box;inline-size:100%;min-inline-size:0;max-inline-size:none;block-size:var(--vk-ai-h,100dvh);min-block-size:0;max-block-size:none;margin:0;padding:0;border:0;overflow:hidden;background:var(--bg,#fff);color:var(--fg,#111);font-size:1rem;-webkit-backdrop-filter:none;backdrop-filter:none;animation:none}dialog.vk-ai[open]{display:flex;align-items:stretch;justify-content:center}dialog.vk-ai::backdrop{background:rgba(0,0,0,.4)}dialog.vk-ai [hidden]{display:none!important}.vk-ai-panel{display:flex;flex-direction:column;box-sizing:border-box;inline-size:100%;min-block-size:0;background:var(--bg,#fff)}'
      + '.vk-ai-top{display:flex;align-items:center;gap:.25rem;padding-block:calc(.5rem + env(safe-area-inset-top)) .5rem;padding-inline:calc(1rem + env(safe-area-inset-left)) calc(.5rem + env(safe-area-inset-right));border-block-end:1px solid var(--border,#ddd)}dialog.vk-ai h2{flex:1;margin:0;color:inherit;font-size:var(--text-lg,1.125rem);font-weight:800;line-height:1.2}dialog.vk-ai button{display:inline-flex;align-items:center;justify-content:center;flex:none;inline-size:auto;min-inline-size:2.75rem;min-block-size:2.75rem;margin:0;padding:0 .75rem;border:0;border-radius:999px;background:none;color:inherit;font:inherit;font-size:var(--text-sm,.875rem);font-weight:700;line-height:1;box-shadow:none;cursor:pointer}dialog.vk-ai button:disabled{opacity:.4;cursor:default}dialog.vk-ai button.vk-ai-send{padding:0;background:var(--accent,#2563eb);color:var(--on-accent,#fff)}'
      + '.vk-ai-log{display:flex;flex:1;flex-direction:column;gap:.5rem;min-block-size:0;overflow-y:auto;overscroll-behavior:contain;padding-block:1rem;padding-inline:calc(1rem + env(safe-area-inset-left)) calc(1rem + env(safe-area-inset-right))}.vk-ai-list{display:flex;flex-direction:column;gap:.5rem}dialog.vk-ai .vk-ai-hint{max-inline-size:18rem;margin:auto;color:var(--mute,#666);font-size:var(--text-sm,.875rem);text-align:center}.vk-ai-msg{max-inline-size:85%;padding:.625rem .875rem;border-radius:1.125rem;line-height:1.45;overflow-wrap:anywhere}.vk-ai-me{align-self:flex-end;border-end-end-radius:.375rem;background:var(--accent,#2563eb);color:var(--on-accent,#fff)}.vk-ai-them{align-self:flex-start;border:1px solid var(--border,#ddd);border-end-start-radius:.375rem;background:var(--card,#f4f4f5)}dialog.vk-ai .vk-ai-msg p{margin:0;color:inherit;font-size:1rem;white-space:pre-wrap}'
      + '.vk-ai-pics{display:flex;flex-wrap:wrap;gap:.375rem}.vk-ai-pics:not(:last-child){margin-block-end:.5rem}.vk-ai-pics img,.vk-ai-chip img{display:block;inline-size:4.5rem;max-inline-size:none;block-size:4.5rem;border-radius:.75rem;object-fit:cover}.vk-ai-dots{display:flex;gap:.25rem;padding-block:.4375rem}.vk-ai-dots i{inline-size:.4375rem;block-size:.4375rem;border-radius:50%;background:currentColor;opacity:.3;animation:vk-ai-dot 1.2s infinite}.vk-ai-dots i:nth-child(2){animation-delay:.2s}.vk-ai-dots i:nth-child(3){animation-delay:.4s}@keyframes vk-ai-dot{30%{opacity:1;transform:translateY(-.1875rem)}60%{opacity:.3;transform:none}}@media (prefers-reduced-motion:reduce){.vk-ai-dots i{opacity:.6;animation:none}}'
      + 'dialog.vk-ai .vk-ai-status{margin:0;padding-inline:1rem;color:var(--danger,#c62828);font-size:var(--text-sm,.875rem);text-align:center}dialog.vk-ai .vk-ai-status:not(:empty){padding-block-end:.5rem}dialog.vk-ai form{margin:0;padding-block:.5rem calc(.5rem + env(safe-area-inset-bottom));padding-inline:calc(.5rem + env(safe-area-inset-left)) calc(.5rem + env(safe-area-inset-right));border-block-start:1px solid var(--border,#ddd);background:var(--card,#fff)}dialog.vk-ai.vk-ai-keys form{padding-block-end:.5rem}.vk-ai-chips{display:flex;gap:.75rem;padding:.5rem .5rem .625rem}.vk-ai-chips:empty{display:none}.vk-ai-chip{position:relative}dialog.vk-ai button.vk-ai-drop{position:absolute;inset-block-start:-.5rem;inset-inline-end:-.5rem;min-inline-size:1.75rem;min-block-size:1.75rem;padding:0;background:var(--fg,#111);color:var(--bg,#fff)}button.vk-ai-drop::before{content:"";position:absolute;inset:-.5rem}.vk-ai-drop .vk-ai-ico{inline-size:.875rem;block-size:.875rem}'
      + '.vk-ai-bar{display:flex;align-items:flex-end;gap:.375rem}dialog.vk-ai textarea{flex:1;box-sizing:border-box;inline-size:auto;min-inline-size:0;block-size:2.75rem;min-block-size:2.75rem;max-block-size:9rem;margin:0;padding:.625rem .875rem;border:1px solid var(--field-border,var(--border,#ccc));border-radius:1.375rem;background:var(--raise,var(--bg,#fff));color:inherit;font:inherit;font-size:1rem;line-height:1.4;resize:none;box-shadow:none}dialog.vk-ai textarea:focus{border-color:var(--accent,#2563eb)}'
      + 'dialog.vk-ai h2:focus{outline:none}dialog.vk-ai h3.vk-ai-head{margin:.5rem 0 0;color:var(--mute,#666);font-size:var(--text-sm,.875rem);font-weight:700}dialog.vk-ai p.vk-ai-sub{margin:0}dialog.vk-ai .vk-ai-row{display:flex;align-items:center;justify-content:flex-start;gap:.75rem;inline-size:100%;min-block-size:3.5rem;padding:.5rem .75rem;border-radius:1rem;background:var(--card,#f4f4f5);text-align:start;font-weight:400}dialog.vk-ai .vk-ai-row[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--accent,#2563eb)}.vk-ai-face{display:flex;flex:none;align-items:center;justify-content:center;min-inline-size:2rem;block-size:2rem;font-size:1.25rem;line-height:1}.vk-ai-words{display:flex;flex:1;flex-direction:column;gap:.125rem;min-inline-size:0}.vk-ai-name{font-weight:700}.vk-ai-sub{color:var(--mute,#666);font-size:var(--text-sm,.875rem)}.vk-ai-row .vk-ai-sub{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}'
      + '.vk-ai-faces{display:grid;grid-template-columns:repeat(auto-fill,minmax(2.75rem,1fr));gap:.375rem}dialog.vk-ai .vk-ai-faces button{padding:0;border-radius:.75rem;font-size:1.5rem}dialog.vk-ai .vk-ai-faces button[aria-pressed=true]{background:var(--card,#f4f4f5);box-shadow:inset 0 0 0 2px var(--accent,#2563eb)}.vk-ai-field{display:flex;flex-direction:column;gap:.375rem;font-size:var(--text-sm,.875rem);font-weight:700}dialog.vk-ai input[type=text]{box-sizing:border-box;inline-size:100%;min-block-size:2.75rem;margin:0;padding:.625rem .875rem;border:1px solid var(--field-border,var(--border,#ccc));border-radius:1.375rem;background:var(--raise,var(--bg,#fff));color:inherit;font:inherit;font-size:1rem;font-weight:400;box-shadow:none}dialog.vk-ai input[type=text]:focus{border-color:var(--accent,#2563eb)}dialog.vk-ai .vk-ai-field textarea{flex:none;inline-size:100%;block-size:auto;min-block-size:5.5rem;border-radius:1rem;font-weight:400}'
      + '.vk-ai-foot{display:flex;justify-content:flex-end;gap:.5rem;padding-block:.5rem calc(.5rem + env(safe-area-inset-bottom));padding-inline:calc(1rem + env(safe-area-inset-left)) calc(1rem + env(safe-area-inset-right));border-block-start:1px solid var(--border,#ddd);background:var(--card,#fff)}dialog.vk-ai.vk-ai-keys .vk-ai-foot{padding-block-end:.5rem}dialog.vk-ai button.vk-ai-pill{gap:.375rem;padding:0 1.125rem;background:var(--accent,#2563eb);color:var(--on-accent,#fff)}dialog.vk-ai button.vk-ai-danger{background:var(--danger,#c62828);color:#fff}.vk-ai-goes{display:flex;justify-content:center;padding-block-end:.5rem}.vk-ai-lines{display:flex;flex-direction:column;gap:.5rem}.vk-ai-line{display:flex;align-items:flex-end;gap:.5rem}.vk-ai-mine{justify-content:flex-end}.vk-ai-line .vk-ai-msg{align-self:auto;max-inline-size:80%}dialog.vk-ai .vk-ai-who{display:block;margin-block-end:.125rem;font-size:.75rem;opacity:.75}@media (min-width:40rem){.vk-ai-foot{padding:.5rem 1rem}}'
      + '@media (min-width:40rem){dialog.vk-ai{padding:1.5rem;background:none}dialog.vk-ai[open]{align-items:flex-end;justify-content:flex-end}.vk-ai-panel{max-inline-size:24rem;block-size:100%;max-block-size:38rem;border:1px solid var(--border,#ddd);border-radius:var(--radius,20px);overflow:hidden;box-shadow:0 1rem 3rem rgba(0,0,0,.35)}.vk-ai-top{padding-block:.5rem;padding-inline:1rem .5rem}.vk-ai-log{padding-inline:1rem}dialog.vk-ai form{padding:.5rem}}';

    // One ask may carry this much. The server checks the same limits (with its own
    // first line counted in), so the page stays a little under them.
    const ROOM = 20000;                        // characters
    const MAX_TURNS = 31;                      // messages
    const MAX_PHOTOS = 4;
    const MAX_PHOTO_BYTES = 12 * 1024 * 1024;  // all photos together
    const TOO_MANY = `At most ${MAX_PHOTOS} photos at a time`;
    const TOO_BIG = 'Those photos are too big together. Send fewer or smaller ones.';
    const SVG = 'http://www.w3.org/2000/svg';
    const ICONS = {
      spark: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z',
      camera: 'M4 8h3l1.5-2h7L17 8h3v11H4zM12 10.5a3 3 0 100 6 3 3 0 000-6z',
      send: 'M12 19V5M6 11l6-6 6 6',
      close: 'M6 6l12 12M18 6L6 18',
      people: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c.5-3.5 3.1-5.5 6.5-5.5s6 2 6.5 5.5M15.5 4.3a3.5 3.5 0 010 6.4M18 14.6c2 .7 3.2 2.6 3.5 5.4',
      back: 'M15 5l-7 7 7 7',
      trash: 'M4 7h16M10 3h4M6 7l1 13h10l1-13M10 11v5M14 11v5',
      plus: 'M12 5v14M5 12h14',
      play: 'M8 5l11 7-11 7z',
      stop: 'M7 7h10v10H7z',
    };

    let turns = [];        // the conversation: { role, text, photos: [data URL] }
    let picked = [];       // photos waiting to go with the next message (data URLs)
    let draft = '';        // what is typed and not sent yet; kept while the chat is closed
    let busy = false;      // an answer is on its way
    let shrinking = false; // a photo is being made small
    let status = '';       // the calm line under the chat: what went wrong, in words
    let run = 0;           // goes up with each new conversation: an answer to an older one is dropped
    let whose = kit.token(); // the session token the conversation began under
    let dialog = null;     // the open chat, if any
    let ui = null;         // its parts

    const bytesOf = (url) => Math.floor((url.length - url.indexOf(',') - 1) * 3 / 4);
    const weigh = (photos) => photos.reduce((sum, url) => sum + bytesOf(url), 0);
    /** What one message carries: its text, or a list of parts when photos go with it. */
    const content = (text, photos) => (photos.length
      ? [...(text ? [{ type: 'text', text }] : []), ...photos.map((url) => ({ type: 'image_url', image_url: { url } }))]
      : text);
    const chat = (messages) => kit.send('POST', '/api/ai/chat', { messages }).then((data) => data.text);
    /** One question, no chat window. Resolves to the answer's text; rejects with a message fit to show. */
    const ask = (text, photos) => chat([{ role: 'user', content: content(String(text), Array.isArray(photos) ? photos : []) }]);

    /**
     * The conversation as one ask. It is read from the newest message back and
     * stops where the room runs out, so the oldest turns are the ones left out.
     * Photos count the same way: the newest go as photos, an older one as a word.
     */
    const fit = () => {
      const out = [];
      let chars = 0;
      let count = 0;
      let bytes = 0;
      for (let i = turns.length - 1; i >= 0 && out.length < MAX_TURNS; i--) {
        const turn = turns[i];
        const photos = [];
        for (const url of turn.photos) {
          if (count === MAX_PHOTOS || bytes + bytesOf(url) > MAX_PHOTO_BYTES) break;
          count += 1;
          bytes += bytesOf(url);
          photos.push(url);
        }
        const text = turn.text || (photos.length ? '' : '(photo)');
        if (out.length && chars + text.length > ROOM) break;
        chars += text.length;
        out.unshift({ role: turn.role, content: content(text, photos) });
      }
      while (out[0].role !== 'user') out.shift(); // an ask opens with the person's own words
      return out;
    };

    // ---- the chat ----
    const coarse = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer:coarse)').matches;
    const icon = (d) => {
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('class', 'vk-ai-ico');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', d);
      svg.append(path);
      return svg;
    };
    /** A round button that shows an icon and is named for a screen reader. */
    const iconButton = (cls, name, d, onTap) => {
      const button = kit.el('button', cls);
      button.type = 'button';
      button.setAttribute('aria-label', name);
      button.append(icon(d));
      if (onTap) button.addEventListener('click', onTap);
      return button;
    };
    const picture = (url) => {
      const img = kit.el('img');
      img.src = url;
      img.alt = 'Photo';
      return img;
    };
    const bubble = (turn) => {
      const box = kit.el('div', `vk-ai-msg ${turn.role === 'user' ? 'vk-ai-me' : 'vk-ai-them'}`);
      if (turn.photos.length) {
        const row = kit.el('div', 'vk-ai-pics');
        row.append(...turn.photos.map(picture));
        box.append(row);
      }
      if (turn.text) box.append(kit.el('p', '', turn.text)); // text only: an answer is never read as HTML
      return box;
    };

    /** Show what changed. Only new messages are added, so a screen reader reads each one once. */
    function draw() {
      if (!dialog) return;
      if (turns.length < ui.drawn) {
        ui.list.replaceChildren();
        ui.drawn = 0;
      }
      for (; ui.drawn < turns.length; ui.drawn += 1) ui.list.append(bubble(turns[ui.drawn]));
      ui.hint.hidden = turns.length > 0;
      ui.wait.hidden = !busy;
      ui.fresh.hidden = turns.length === 0;
      ui.chips.replaceChildren(...picked.map((url) => {
        const chip = kit.el('div', 'vk-ai-chip');
        chip.append(picture(url), iconButton('vk-ai-drop', 'Remove photo', ICONS.close, () => {
          picked = picked.filter((one) => one !== url);
          draw();
        }));
        return chip;
      }));
      if (ui.text.value !== draft) ui.text.value = draft;
      // The box grows with what is typed, up to a few lines.
      ui.text.style.blockSize = 'auto';
      ui.text.style.blockSize = `${Math.min(ui.text.scrollHeight, 144)}px`;
      ui.note.textContent = status;
      ui.send.disabled = busy || shrinking || (!draft.trim() && !picked.length);
      ui.photo.disabled = busy || shrinking || picked.length >= MAX_PHOTOS;
      ui.log.scrollTop = ui.log.scrollHeight;
    }

    const send = async () => {
      renew();
      const text = draft.trim();
      if (busy || shrinking || (!text && !picked.length)) return;
      const mine = { role: 'user', text, photos: picked };
      const at = run;
      turns.push(mine);
      picked = [];
      draft = '';
      status = '';
      busy = true;
      draw();
      try {
        const answer = await chat(fit());
        if (stale(at)) return;
        turns.push({ role: 'assistant', text: answer, photos: [] });
      } catch (err) {
        if (stale(at)) return;
        // Not answered: the message goes back in the box, ready to send again.
        turns.splice(turns.indexOf(mine), 1);
        draft = [mine.text, draft].filter(Boolean).join('\n');
        picked = [...mine.photos, ...picked].slice(0, MAX_PHOTOS);
        status = err.message;
      }
      busy = false;
      draw();
    };

    /** Make each chosen photo small on this device, then show it as a chip. `at`: the conversation the picker was opened for. */
    const addPhotos = async (files, at) => {
      if (stale(at)) return; // chosen for a conversation that has ended since the picker opened
      shrinking = true;
      status = '';
      draw();
      for (const file of files) {
        if (picked.length >= MAX_PHOTOS) { status = TOO_MANY; break; }
        try {
          const { dataUrl } = await window.shrinkPhoto(file);
          if (stale(at)) return;
          if (weigh(picked) + bytesOf(dataUrl) > MAX_PHOTO_BYTES) throw new Error(TOO_BIG);
          picked.push(dataUrl);
        } catch (err) {
          if (stale(at)) return;
          status = err.message;
          break;
        }
      }
      shrinking = false;
      draw();
    };

    /** Start a new conversation. */
    const clear = () => {
      run += 1;
      whose = kit.token();
      turns = [];
      picked = [];
      draft = '';
      status = '';
      busy = false;
      shrinking = false;
      draw();
    };
    /** Start over when the session token is no longer the one the conversation began under. */
    const renew = () => { if (kit.token() !== whose) clear(); };
    /** True when an answer or a photo that began in conversation `at` no longer belongs here: a newer one began, or the token moved meanwhile. */
    const stale = (at) => {
      renew();
      return at !== run;
    };

    function build() {
      const title = kit.el('h2', '', 'Ask AI');
      title.id = 'vk-ai-title';
      const fresh = kit.el('button', 'vk-ai-fresh', 'New chat');
      fresh.type = 'button';
      fresh.addEventListener('click', clear);
      const top = kit.el('div', 'vk-ai-top');
      top.append(title, iconButton('vk-ai-people', 'AI characters', ICONS.people, () => characters()), fresh, iconButton('vk-ai-x', 'Close', ICONS.close, close));

      const canSee = typeof window.shrinkPhoto === 'function'; // the starter's own photo helper; without it there is no photo button
      const hint = kit.el('p', 'vk-ai-hint', canSee ? 'Ask a question, or add a photo and ask about it.' : 'Ask a question to get started.');
      const list = kit.el('div', 'vk-ai-list');
      list.setAttribute('role', 'log');
      list.setAttribute('aria-live', 'polite');
      const wait = kit.el('div', 'vk-ai-msg vk-ai-them');
      const dots = kit.el('div', 'vk-ai-dots');
      dots.setAttribute('role', 'img');
      dots.setAttribute('aria-label', 'Thinking');
      dots.append(kit.el('i'), kit.el('i'), kit.el('i'));
      wait.append(dots);
      const log = kit.el('div', 'vk-ai-log');
      log.append(hint, list, wait);
      const note = kit.el('p', 'vk-ai-status');
      note.setAttribute('role', 'status');

      const file = kit.el('input');
      file.type = 'file';
      file.accept = 'image/png,image/jpeg,image/webp,image/gif';
      file.multiple = true;
      file.hidden = true;
      file.addEventListener('change', () => {
        const chosen = [...file.files];
        file.value = ''; // so the same photo can be chosen again
        if (chosen.length) addPhotos(chosen, opened);
      });
      let opened = run; // the conversation the picker was last opened for: what it brings back belongs there
      const photo = iconButton('vk-ai-photo', 'Add a photo', ICONS.camera, () => {
        renew();
        opened = run;
        file.click();
      });
      photo.hidden = !canSee;
      const text = kit.el('textarea');
      text.rows = 1;
      text.maxLength = 4000;
      text.placeholder = 'Message';
      text.setAttribute('aria-label', 'Message');
      text.addEventListener('input', () => {
        draft = text.value;
        draw();
      });
      text.addEventListener('keydown', (event) => {
        // With a real keyboard Enter sends and Shift+Enter starts a new line. On a phone Enter is a new line.
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing || coarse()) return;
        event.preventDefault();
        send();
      });
      const go = iconButton('vk-ai-send', 'Send', ICONS.send);
      go.type = 'submit';
      const chips = kit.el('div', 'vk-ai-chips');
      const bar = kit.el('div', 'vk-ai-bar');
      bar.append(photo, text, go);
      const form = kit.el('form');
      form.append(chips, bar, file);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        send();
      });

      const panel = kit.el('div', 'vk-ai-panel');
      panel.append(top, log, note, form);
      ui = { log, list, hint, wait, note, chips, photo, text, send: go, fresh, drawn: 0 };
      return panel;
    }

    /**
     * Keep the chat inside the part of the screen the keyboard leaves free. A phone
     * draws its keyboard over the page without telling the layout, so the box would
     * sit under it: the visual viewport says what is really in view.
     */
    const place = () => {
      const view = window.visualViewport;
      const box = dialog || (talk && talk.dialog); // the chat or the AI characters: one is open at a time
      if (!box || !view) return;
      box.style.setProperty('--vk-ai-h', `${Math.round(view.height)}px`);
      box.style.setProperty('--vk-ai-top', `${Math.round(view.offsetTop)}px`);
      box.classList.toggle('vk-ai-keys', window.innerHeight - view.height > 120); // the keyboard covers the home bar's safe area
      const log = dialog ? ui.log : talk.view === 'room' && talk.parts.log; // a list of things stays where it was scrolled
      if (log) log.scrollTop = log.scrollHeight;
    };
    if (window.visualViewport) for (const name of ['resize', 'scroll']) window.visualViewport.addEventListener(name, place);

    function close() {
      if (!dialog) return;
      const gone = dialog;
      dialog = null;
      ui = null;
      try { if (gone.open && typeof gone.close === 'function') gone.close(); } catch { /* already closed */ }
      gone.remove();
    }
    /** Open the chat, with the conversation so far. */
    const open = () => {
      closeTalk(); // one window at a time
      if (dialog && dialog.isConnected) return dialog;
      renew();
      kit.css('vk-ai-css', CSS);
      const made = kit.el('dialog', 'vk-ai');
      made.setAttribute('aria-labelledby', 'vk-ai-title');
      made.addEventListener('close', () => { if (dialog === made) close(); });           // Esc
      made.addEventListener('click', (event) => { if (event.target === made) close(); }); // a tap outside it, on a wide screen
      dialog = made;
      made.append(build());
      document.body.append(made);
      if (typeof made.showModal === 'function') made.showModal(); else made.setAttribute('open', '');
      place();
      draw();
      if (!coarse()) ui.text.focus(); // on a phone the keyboard waits for a tap, so the chat is seen whole first
      return made;
    };

    // ---- AI characters: several AIs that talk to each other, and the person can jump in ----
    const LINES_PER_GO = 4;     // lines for each Start, Continue or line typed: then they stop and wait
    const MAX_CHARACTERS = 24;  // the person's own
    const MAX_ROOMS = 20;       // conversations kept: past this the oldest goes
    const MAX_KEPT = 120;       // lines kept in one conversation: past this the oldest go
    const SEND_LINES = 60;      // the newest lines that go with each ask (the server takes 60)
    const TALK_ROOM = 22000;    // characters one ask carries, as JSON (the server's 24000 counts its own lines too)
    const CAST_MIN = 2;
    const CAST_MAX = 6;
    const NAME_MAX = 40;
    const PERSONA_MAX = 400;
    const TOPIC_MAX = 400;
    const LINE_MAX = 2000;
    const STORE = 'vk-ai-talks:';
    const FACES = ['\u{1F989}', '\u{1F98A}', '\u{1F916}', '\u{1F431}', '\u{1F436}', '\u{1F9D9}', '\u{1F984}', '\u{1F422}',
      '\u{1F419}', '\u{1F47D}', '\u{1F981}', '\u{1F438}', '\u{1F9D1}‍\u{1F680}', '\u{1F469}‍\u{1F373}', '\u{1F9DB}', '\u{1F43B}'];
    const SEEDS = [
      { name: 'Sage', emoji: '\u{1F989}', persona: 'Calm and wise. Thinks before speaking and asks good questions.' },
      { name: 'Spark', emoji: '\u{1F98A}', persona: 'Quick, playful and full of wild ideas.' },
    ];

    let holder = null;          // whose characters these are: 'u:<user id>', 'owner', 't:<token>' or 'guest'
    let cred;                   // the session token they were read under: a new one drops whatever was on its way
    let sure = kit.token();     // the session token the page last said whose it is: a new one is no one's until it says again
    let book = null;            // theirs: { v, seeded, cast: [character], rooms: [conversation] }
    let base = null;            // the book on this device as this page last read or wrote it: { text, cast, rooms } (id -> JSON)
    const kept = new Map();     // books for a session known only by its token: this visit only, never saved
    let appCast = [];           // vkAi.cast(): the app's own characters, never saved
    let talkRun = 0;            // goes up when the person changes: a line for the one before is dropped
    const going = new Map();    // conversation id -> lines still to come in this go
    const inflight = new Map(); // conversation id -> { ask, speaker }: the line on its way
    let talk = null;            // the open AI characters window: { dialog, panel, view, room, status, draft, parts }
    let lastRoom = null;        // the conversation that was on screen when it closed: it opens there again

    const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    /** Text as one plain line: no control characters, spacing folded, cut to `max`. */
    const clean = (v, max) => (typeof v === 'string' ? v.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
    /** Names compared the way the server compares them: two that differ only in capitals are one name. */
    const fold = (name) => name.toUpperCase().toLowerCase();
    const same = (a, b) => fold(a) === fold(b);
    /** The marks a reply's "Name:" label is written with: the server refuses a name holding one. */
    const MARKS = /[*:"\u201c\u201d]/;
    /** The first of each name: two characters never share one, whatever its capitals. */
    const uniq = (list) => list.filter((c, i) => list.findIndex((d) => same(d.name, c.name)) === i);
    const character = (raw, id) => {
      if (!raw || typeof raw !== 'object') return null;
      const name = clean(raw.name, NAME_MAX);
      if (!name || same(name, 'you') || MARKS.test(name)) return null; // "You" is the person
      const face = raw.emoji;
      return {
        id: id || (typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : newId()),
        name,
        persona: clean(raw.persona, PERSONA_MAX),
        emoji: typeof face === 'string' && face.trim() && face.length <= 16 && !/\p{Cc}/u.test(face) ? face : FACES[0],
      };
    };
    /** A saved conversation as it should be, or null. Its lines point into its own cast, so a cast that lost anyone is dropped whole. */
    const roomOf = (raw) => {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.cast)) return null;
      const cast = uniq(raw.cast.map((c) => character(c)).filter(Boolean));
      if (cast.length !== raw.cast.length || cast.length < CAST_MIN || cast.length > CAST_MAX) return null;
      const lines = (Array.isArray(raw.lines) ? raw.lines : [])
        .filter((l) => l && typeof l.text === 'string' && l.text.trim() && (l.by === 'you' || (Number.isInteger(l.by) && l.by >= 0 && l.by < cast.length)))
        .map((l) => ({ by: l.by, text: l.text.slice(0, LINE_MAX) }))
        .slice(-MAX_KEPT);
      return {
        id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : newId(),
        cast,
        topic: clean(raw.topic, TOPIC_MAX),
        lines,
        next: Number.isInteger(raw.next) && raw.next >= 0 ? raw.next % cast.length : 0,
        at: Number(raw.at) || 0,
      };
    };

    /** Who is here: the signed-in person, the owner, a session not known yet, or a visitor. The person the page names
        counts only under the token it named them for: a token that changed with no word is a session not known yet,
        since the name the page still shows may be the person before (another tab's sign-in, a token set by hand). */
    const holderNow = () => {
      const token = kit.token();
      let who = null;
      try {
        const user = window.vkSignIn && typeof window.vkSignIn.user === 'function' ? window.vkSignIn.user() : null;
        if (user && user.id != null) who = `u:${user.id}`;
      } catch { /* no sign-in feature */ }
      // The mobile starter keeps its signed-in person in auth.js's `session`.
      const known = typeof session === 'object' && session ? session : null;
      if (!who && known && known.user && known.user.id != null) who = `u:${known.user.id}`;
      if (!who && known && known.owner) who = 'owner';
      if (who && token === sure) return who;
      return token ? `t:${token}` : 'guest';
    };
    /** A saved book as it should be; anything unreadable is an empty one. */
    const bookOf = (text) => {
      let raw = null;
      try { raw = JSON.parse(text || 'null'); } catch { raw = null; }
      const ok = raw && typeof raw === 'object';
      const rooms = (ok && Array.isArray(raw.rooms) ? raw.rooms : []).map(roomOf).filter(Boolean);
      return {
        v: 1,
        seeded: !!(ok && raw.seeded),
        cast: uniq((ok && Array.isArray(raw.cast) ? raw.cast : []).map((c) => character(c)).filter(Boolean)).slice(0, MAX_CHARACTERS),
        rooms: rooms.filter((r, i) => rooms.findIndex((o) => o.id === r.id) === i).slice(0, MAX_ROOMS),
      };
    };
    const snap = (text, b) => ({ text, cast: new Map(b.cast.map((c) => [c.id, JSON.stringify(c)])), rooms: new Map(b.rooms.map((r) => [r.id, JSON.stringify(r)])) });
    /** Read the book again when the person changed. True when they or their session did: whatever was on its way is dropped. */
    const switched = () => {
      const now = holderNow();
      const token = kit.token();
      if (book && now === holder && token === cred) return false;
      talkRun += 1;
      going.clear();
      inflight.clear(); // a line asked for before is no one's now: a new go does not wait for it
      lastRoom = null;
      cred = token;
      if (book && now === holder) return true; // the same person on a new session: their book stays, nothing from the old one carries on
      holder = now;
      base = null;
      if (now.startsWith('t:')) {
        book = kept.get(now) || { v: 1, seeded: false, cast: [], rooms: [] };
        kept.set(now, book);
        return true;
      }
      let text = null;
      try { text = localStorage.getItem(STORE + now); } catch { text = null; } // closed: start empty
      book = bookOf(text);
      base = snap(text, book);
      return true;
    };
    const mine = () => {
      switched();
      return book;
    };
    /** When the person or their session changed, the window goes back to the list, now theirs. */
    const recheck = () => { if (book && switched() && talk) show('home'); };
    const full = (err) => err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
    const running = (id) => going.has(id) || inflight.has(id);
    /** The oldest conversation that is neither on screen, talking nor in `skip`, or undefined. */
    const spare = (skip) => book.rooms
      .filter((r) => r.id !== (talk && talk.room) && !running(r.id) && !(skip && skip.has(r)))
      .sort((a, b) => a.at - b.at)[0];
    /** Past 20 conversations, the oldest go. */
    const trim = (skip) => {
      while (book.rooms.length > MAX_ROOMS) {
        const old = spare(skip);
        if (!old) return;
        book.rooms = book.rooms.filter((r) => r !== old);
      }
    };
    /** Their list and this page's as one: what this page added or changed since it last read or wrote wins, the rest is theirs.
        A delete there wins over a change here to something saved before: only what was never saved stays (Codex R7455). */
    const blend = (ours, theirs, was) => {
      const left = new Map(ours.map((x) => [x.id, x]));
      const changed = (x) => was.get(x.id) !== JSON.stringify(x);
      const out = [];
      for (const t of theirs) {
        const o = left.get(t.id);
        left.delete(t.id);
        if (o) out.push(changed(o) ? o : Object.assign(o, t)); // the same object, so a line on its way still finds it
        else if (!was.has(t.id)) out.push(t); // new there; one deleted here stays deleted
      }
      for (const o of left.values()) if (!was.has(o.id)) out.push(o); // new here and never saved; one saved and deleted there stays deleted
      return out;
    };
    /** Take in what another tab saved since this page last read or wrote: `text` is the book on this device now. True when anything came in. */
    const pull = (text) => {
      if (!base || text === base.text) return false;
      const theirs = bookOf(text);
      book.seeded = book.seeded || theirs.seeded;
      book.cast = uniq(blend(book.cast, theirs.cast, base.cast)).slice(0, MAX_CHARACTERS);
      book.rooms = blend(book.rooms, theirs.rooms, base.rooms);
      trim();
      base = snap(text, theirs);
      return true;
    };
    /** Take in what other tabs saved by now: their word of it (the storage event) can come later than this page needs it. */
    const fresh = () => {
      if (!book || !base) return;
      try { pull(localStorage.getItem(STORE + holder)); } catch { /* closed */ }
    };
    /** Keep the book on this device, with what other tabs saved. When storage is full the oldest conversations
        make room, dropped only once a write fits; when nothing fits or storage is closed, the book lasts for this visit. */
    const save = () => {
      if (!book || holder.startsWith('t:')) return;
      fresh();
      const drop = new Set();
      for (;;) {
        const out = drop.size ? { ...book, rooms: book.rooms.filter((r) => !drop.has(r)) } : book;
        const text = JSON.stringify(out);
        try {
          localStorage.setItem(STORE + holder, text);
          book.rooms = out.rooms;
          base = snap(text, out);
          return;
        } catch (err) {
          const old = full(err) && spare(drop);
          if (!old) return;
          drop.add(old);
        }
      }
    };
    /** Sage and Spark, once, for someone with no characters of their own and none from the app. */
    const seed = () => {
      const b = mine();
      if (b.seeded || appCast.length) return;
      b.seeded = true;
      if (!b.cast.length) b.cast = SEEDS.map((c) => character(c));
      save();
    };
    /** The characters to pick from: the app's own first, then the person's own whose names differ. */
    const everyone = () => {
      const own = mine().cast.filter((c) => !appCast.some((a) => same(a.name, c.name)));
      return [...appCast, ...own];
    };
    const findRoom = (id) => (id && book ? book.rooms.find((r) => r.id === id) : undefined);
    const roomName = (room) => room.topic || room.cast.map((c) => c.name).join(', ').replace(/, ([^,]*)$/, ' and $1');

    /** The newest lines that fit one ask, oldest first, measured as the JSON they go as. */
    const recent = (room) => {
      let left = TALK_ROOM - JSON.stringify({ characters: room.cast.map((c) => ({ name: c.name, personality: c.persona })), topic: room.topic }).length;
      const out = [];
      for (let i = room.lines.length - 1; i >= 0 && out.length < SEND_LINES; i--) {
        const line = room.lines[i];
        left -= JSON.stringify({ by: line.by === 'you' ? 'You' : room.cast[line.by].name, text: line.text }).length + 1;
        if (left < 0) break;
        out.unshift({ by: line.by, text: line.text });
      }
      return out;
    };

    /** One line, then the next, while this go has lines left and the conversation is on screen. `at`: the person it began for. */
    const step = async (id, at) => {
      recheck(); // the person or their session can change with no word about it
      const room = at === talkRun ? findRoom(id) : undefined;
      const on = room && talk && talk.room === id && document.visibilityState !== 'hidden';
      if (!on || !(going.get(id) > 0)) {
        going.delete(id);
        refresh();
        return;
      }
      if (inflight.has(id)) { // the line on its way carries the go on when it lands; a line typed meanwhile shows now
        refresh();
        return;
      }
      const speaker = room.next % room.cast.length;
      const ask = kit.send('POST', '/api/ai/talk', {
        cast: room.cast.map((c) => ({ name: c.name, persona: c.persona })),
        speaker,
        topic: room.topic,
        lines: recent(room),
      });
      const mark = { ask, speaker };
      inflight.set(id, mark);
      refresh();
      try {
        const data = await ask;
        recheck();
        if (at !== talkRun) return; // for someone else or another session now
        fresh(); // another tab may have deleted the conversation, and its word of that can come after this line
        if (!book.rooms.includes(room)) { // deleted, here or there: its line goes with it
          going.delete(id);
          if (talk && talk.room === id) show('home');
          return;
        }
        const text = data && typeof data.text === 'string' ? data.text.trim().slice(0, LINE_MAX) : '';
        if (!text) throw new Error('The AI helper could not answer. Try again.');
        room.lines.push({ by: speaker, text });
        if (room.lines.length > MAX_KEPT) room.lines.splice(0, room.lines.length - MAX_KEPT);
        room.next = (speaker + 1) % room.cast.length;
        room.at = Date.now();
        save();
        if (going.has(id)) going.set(id, going.get(id) - 1);
      } catch (err) {
        recheck();
        if (at !== talkRun) return;
        going.delete(id);
        if (talk && talk.room === id) talk.status = err.message;
      } finally {
        if (inflight.get(id) === mark) inflight.delete(id);
      }
      step(id, at);
    };
    /** Talk: a go of 4 lines. A line already on its way counts as the first. */
    const start = (id) => {
      if (talk) talk.status = '';
      going.set(id, LINES_PER_GO);
      step(id, talkRun);
    };
    const stop = () => {
      going.clear();
      refresh();
    };

    // ---- the AI characters window ----
    const pill = (cls, d, label, onTap) => {
      const button = kit.el('button', `vk-ai-pill ${cls}`);
      button.type = 'button';
      button.append(icon(d), kit.el('span', '', label));
      if (onTap) button.addEventListener('click', onTap);
      return button;
    };
    const face = (emoji) => {
      const span = kit.el('span', 'vk-ai-face', emoji);
      span.setAttribute('aria-hidden', 'true');
      return span;
    };
    /** A row in a list: a face, a name and a line under it. A button when `onTap` is given. */
    const row = (emoji, name, sub, onTap) => {
      const box = kit.el(onTap ? 'button' : 'div', 'vk-ai-row');
      if (onTap) {
        box.type = 'button';
        box.addEventListener('click', onTap);
      }
      const words = kit.el('span', 'vk-ai-words');
      words.append(kit.el('span', 'vk-ai-name', name));
      if (sub) words.append(kit.el('span', 'vk-ai-sub', sub));
      box.append(face(emoji), words);
      return box;
    };
    /** The window's top: maybe Back, the title, anything in `extra`, and Close. */
    const header = (text, back, ...extra) => {
      const top = kit.el('div', 'vk-ai-top');
      if (back) top.append(iconButton('vk-ai-back', 'Back', ICONS.back, () => show('home')));
      const title = kit.el('h2', '', text);
      title.id = 'vk-ai-talk-title';
      title.tabIndex = -1;
      top.append(title, ...extra, iconButton('vk-ai-x', 'Close', ICONS.close, closeTalk));
      return top;
    };
    const statusLine = (text) => {
      const note = kit.el('p', 'vk-ai-status', text || '');
      note.setAttribute('role', 'status');
      return note;
    };
    const foot = (...items) => {
      const box = kit.el('div', 'vk-ai-foot');
      box.append(...items);
      return box;
    };
    /** A button that asks for a second tap before it does something that cannot be undone. */
    const twice = (button, label, then) => {
      let armed = null;
      button.addEventListener('click', () => {
        if (armed) {
          clearTimeout(armed);
          then();
          return;
        }
        const was = button.getAttribute('aria-label');
        const words = button.querySelector('span');
        const before = words ? words.textContent : '';
        button.classList.add('vk-ai-danger');
        if (words) words.textContent = label; else button.setAttribute('aria-label', label);
        armed = setTimeout(() => {
          armed = null;
          button.classList.remove('vk-ai-danger');
          if (words) words.textContent = before; else button.setAttribute('aria-label', was);
        }, 4000);
      });
      return button;
    };

    const homeView = () => {
      seed(); // whoever is here now, the first time they see the list
      const pool = everyone();
      const own = book.cast.length;
      const log = kit.el('div', 'vk-ai-log');
      log.append(kit.el('h3', 'vk-ai-head', 'Characters'));
      for (const c of pool) log.append(appCast.includes(c) ? row(c.emoji, c.name, c.persona) : row(c.emoji, c.name, c.persona, () => show('edit', c.id)));
      const add = row('+', 'New character', own >= MAX_CHARACTERS ? `At most ${MAX_CHARACTERS}` : '', () => show('edit', null));
      add.classList.add('vk-ai-add');
      add.disabled = own >= MAX_CHARACTERS;
      log.append(add, kit.el('h3', 'vk-ai-head', 'Conversations'));
      const rooms = [...book.rooms].sort((a, b) => b.at - a.at);
      if (!rooms.length) log.append(kit.el('p', 'vk-ai-sub', 'None yet. Pick two or more characters and they talk.'));
      for (const room of rooms) {
        const last = room.lines[room.lines.length - 1];
        const said = last ? `${last.by === 'you' ? 'You' : room.cast[last.by].name}: ${last.text}` : 'Not started';
        log.append(row(room.cast.map((c) => c.emoji).join(''), roomName(room), said, () => show('room', room.id)));
      }
      const begin = pill('vk-ai-new', ICONS.plus, 'New conversation', () => show('new'));
      begin.disabled = pool.length < CAST_MIN;
      return [header('AI characters', false), log, statusLine(pool.length < CAST_MIN ? 'Add at least two characters to start a conversation.' : ''), foot(begin)];
    };

    const editView = (id) => {
      const was = book.cast.find((c) => c.id === id) || null;
      let chosen = was ? was.emoji : FACES[book.cast.length % FACES.length];
      const faces = kit.el('div', 'vk-ai-faces');
      faces.setAttribute('role', 'group');
      faces.setAttribute('aria-label', 'Face');
      const choices = FACES.includes(chosen) ? FACES : [chosen, ...FACES];
      const buttons = choices.map((emoji, i) => {
        const button = kit.el('button', '', emoji);
        button.type = 'button';
        button.setAttribute('aria-label', `Face ${i + 1}`);
        button.addEventListener('click', () => {
          chosen = emoji;
          for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
        });
        button.setAttribute('aria-pressed', String(emoji === chosen));
        return button;
      });
      faces.append(...buttons);
      const field = (label, input) => {
        const box = kit.el('label', 'vk-ai-field');
        box.append(kit.el('span', '', label), input);
        return box;
      };
      const name = kit.el('input');
      name.type = 'text';
      name.maxLength = NAME_MAX;
      name.autocomplete = 'off';
      name.value = was ? was.name : '';
      const persona = kit.el('textarea');
      persona.rows = 3;
      persona.maxLength = PERSONA_MAX;
      persona.placeholder = 'How they talk and what they like';
      persona.value = was ? was.persona : '';
      const note = statusLine();
      const keep = () => {
        if (switched()) return show('home');
        const n = clean(name.value, NAME_MAX);
        const problem = !n ? 'Give the character a name'
          : same(n, 'you') ? 'A character cannot be called You'
            : MARKS.test(n) ? 'A name cannot use *, : or quote marks'
            : everyone().some((c) => c.id !== id && same(c.name, n)) ? 'Another character already has that name'
              : !book.cast.some((c) => was && c.id === was.id) && book.cast.length >= MAX_CHARACTERS ? `At most ${MAX_CHARACTERS} characters` : '';
        if (problem) {
          note.textContent = problem;
          return undefined;
        }
        const made = { id: was ? was.id : newId(), name: n, persona: clean(persona.value, PERSONA_MAX), emoji: chosen };
        book.cast = book.cast.some((c) => c.id === made.id) ? book.cast.map((c) => (c.id === made.id ? made : c)) : [...book.cast, made];
        save();
        return show('home');
      };
      name.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        keep();
      });
      const log = kit.el('div', 'vk-ai-log');
      log.append(faces, field('Name', name), field('Personality', persona));
      const done = pill('vk-ai-save', ICONS.plus, 'Save', keep);
      const bottom = foot(done);
      if (was) {
        bottom.prepend(twice(pill('vk-ai-drop-char', ICONS.trash, 'Delete'), 'Tap again to delete', () => {
          if (switched()) return show('home');
          book.cast = book.cast.filter((c) => c.id !== was.id); // its conversations keep their own copy
          save();
          return show('home');
        }));
      }
      return [header(was ? 'Edit character' : 'New character', true), log, note, bottom];
    };

    const newView = (from) => {
      const pool = everyone();
      const ids = ((from && from.picked) || []).filter((id) => pool.some((c) => c.id === id)).slice(0, CAST_MAX); // in the order picked: the order they speak in
      const log = kit.el('div', 'vk-ai-log');
      log.append(kit.el('h3', 'vk-ai-head', `Who talks? Pick ${CAST_MIN} to ${CAST_MAX}`));
      const begin = pill('vk-ai-start', ICONS.play, 'Start');
      const rows = pool.map((c) => {
        const button = row(c.emoji, c.name, c.persona, () => {
          const at = ids.indexOf(c.id);
          if (at >= 0) ids.splice(at, 1); else if (ids.length < CAST_MAX) ids.push(c.id);
          mark();
        });
        button.dataset.id = c.id;
        return button;
      });
      const mark = () => {
        for (const button of rows) {
          const on = ids.includes(button.dataset.id);
          button.setAttribute('aria-pressed', String(on));
          button.disabled = !on && ids.length >= CAST_MAX;
        }
        begin.disabled = ids.length < CAST_MIN;
      };
      const topic = kit.el('input');
      topic.type = 'text';
      topic.maxLength = TOPIC_MAX;
      topic.autocomplete = 'off';
      topic.placeholder = 'Anything: they pick one';
      topic.value = (from && from.topic) || '';
      const field = kit.el('label', 'vk-ai-field');
      field.append(kit.el('span', '', 'Topic'), topic);
      log.append(...rows, field);
      begin.addEventListener('click', () => {
        if (switched()) return show('home');
        const cast = ids.map((id) => everyone().find((c) => c.id === id)).filter(Boolean);
        return cast.length >= CAST_MIN ? startRoom(cast, topic.value) : mark();
      });
      mark();
      return [header('New conversation', true), log, statusLine(), foot(begin)];
    };

    /** A new conversation between `cast`, on screen and talking. The oldest goes past 20. */
    const startRoom = (cast, topic) => {
      const room = {
        id: newId(),
        cast: cast.map((c) => ({ id: c.id, name: c.name, persona: c.persona, emoji: c.emoji })),
        topic: clean(topic, TOPIC_MAX),
        lines: [],
        next: 0,
        at: Date.now(),
      };
      book.rooms.unshift(room);
      trim(new Set([room]));
      show('room', room.id); // on screen first: saving never drops it
      save();
      start(room.id);
    };

    const lineNode = (room, line) => {
      const yours = line.by === 'you';
      const who = yours ? null : room.cast[line.by];
      const box = kit.el('div', `vk-ai-line${yours ? ' vk-ai-mine' : ''}`);
      if (!yours) box.append(face(who.emoji));
      const words = kit.el('div', `vk-ai-msg ${yours ? 'vk-ai-me' : 'vk-ai-them'}`);
      words.append(kit.el('b', 'vk-ai-who', yours ? 'You' : who.name), kit.el('p', '', line.text)); // text only, never HTML
      box.append(words);
      return box;
    };

    const roomView = (id) => {
      const room = findRoom(id);
      const trash = twice(iconButton('vk-ai-trash', 'Delete conversation', ICONS.trash), 'Tap again to delete', () => {
        if (switched()) return show('home');
        going.delete(id);
        book.rooms = book.rooms.filter((r) => r.id !== id); // a line still on its way is dropped
        save();
        return show('home');
      });
      const hint = kit.el('p', 'vk-ai-hint', 'Tap Start and they talk. Type a line to jump in.');
      const list = kit.el('div', 'vk-ai-lines');
      list.setAttribute('role', 'log');
      list.setAttribute('aria-live', 'polite');
      const wait = kit.el('div', 'vk-ai-line vk-ai-typing');
      const waitFace = face('');
      const bubbleBox = kit.el('div', 'vk-ai-msg vk-ai-them');
      const dots = kit.el('div', 'vk-ai-dots');
      dots.setAttribute('role', 'img');
      dots.append(kit.el('i'), kit.el('i'), kit.el('i'));
      bubbleBox.append(dots);
      wait.append(waitFace, bubbleBox);
      const log = kit.el('div', 'vk-ai-log');
      log.append(hint, list, wait);
      const note = statusLine();
      const go = kit.el('button', 'vk-ai-pill vk-ai-go');
      go.type = 'button';
      go.addEventListener('click', () => {
        if (switched()) return show('home');
        return going.has(id) ? stop() : start(id);
      });
      const text = kit.el('textarea');
      text.rows = 1;
      text.maxLength = LINE_MAX;
      text.placeholder = 'Jump in';
      text.setAttribute('aria-label', 'Jump in');
      text.value = talk.draft;
      const say = () => {
        if (switched()) return show('home');
        const typed = talk.draft.trim().slice(0, LINE_MAX);
        const here = findRoom(id);
        if (!typed || !here) return undefined;
        here.lines.push({ by: 'you', text: typed });
        if (here.lines.length > MAX_KEPT) here.lines.splice(0, here.lines.length - MAX_KEPT);
        here.at = Date.now();
        save();
        talk.draft = '';
        text.value = '';
        return start(id);
      };
      text.addEventListener('input', () => {
        talk.draft = text.value;
        refresh();
      });
      text.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing || coarse()) return;
        event.preventDefault();
        say();
      });
      const sendButton = iconButton('vk-ai-send', 'Send', ICONS.send);
      sendButton.type = 'submit';
      const goes = kit.el('div', 'vk-ai-goes');
      goes.append(go);
      const bar = kit.el('div', 'vk-ai-bar');
      bar.append(text, sendButton);
      const form = kit.el('form');
      form.append(goes, bar);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        say();
      });
      talk.parts = { log, list, hint, wait, waitFace, dots, note, go, text, send: sendButton, nodes: new Map() };
      return [header(roomName(room), true, trash), log, note, form];
    };

    /** Show what changed in the conversation on screen. Only new lines are added, so a screen reader reads each once. */
    function refresh() {
      if (!talk) return;
      if (switched()) { // someone else's session now: nothing of the one before is drawn again
        show('home');
        return;
      }
      if (talk.view !== 'room') return;
      const room = findRoom(talk.room);
      if (!room) {
        show('home');
        return;
      }
      const p = talk.parts;
      const live = new Set(room.lines);
      for (const [line, node] of p.nodes) {
        if (!live.has(line)) {
          node.remove();
          p.nodes.delete(line);
        }
      }
      for (const line of room.lines) {
        if (!p.nodes.has(line)) {
          const node = lineNode(room, line);
          p.nodes.set(line, node);
          p.list.append(node);
        }
      }
      const coming = inflight.get(room.id);
      const who = coming ? room.cast[coming.speaker] : null;
      p.wait.hidden = !who;
      if (who) {
        p.waitFace.textContent = who.emoji;
        p.dots.setAttribute('aria-label', `${who.name} is typing`);
      }
      p.hint.hidden = room.lines.length > 0 || !!who;
      p.note.textContent = talk.status;
      const on = going.has(room.id);
      p.go.replaceChildren(icon(on ? ICONS.stop : ICONS.play), kit.el('span', '', on ? 'Stop' : room.lines.length ? 'Continue' : 'Start'));
      p.send.disabled = !talk.draft.trim();
      p.text.style.blockSize = 'auto';
      p.text.style.blockSize = `${Math.min(p.text.scrollHeight, 144)}px`;
      p.log.scrollTop = p.log.scrollHeight;
    }

    /** Put a view on screen: 'home', 'edit' (a character's id, or null for a new one), 'new' ({ picked, topic }) or 'room' (its id). */
    function show(view, arg) {
      if (!talk) return;
      if (switched()) view = 'home'; // someone else now: their own characters
      if (view === 'room' && !findRoom(arg)) view = 'home';
      if (view !== 'room' || talk.room !== arg) {
        going.clear(); // leaving a conversation stops it
        talk.draft = '';
      }
      talk.view = view;
      talk.room = view === 'room' ? arg : null;
      talk.status = '';
      talk.parts = null;
      lastRoom = talk.room;
      const parts = view === 'room' ? roomView(arg) : view === 'edit' ? editView(arg) : view === 'new' ? newView(arg) : homeView();
      talk.panel.replaceChildren(...parts);
      refresh();
      const title = talk.panel.querySelector('#vk-ai-talk-title');
      if (title) title.focus();
    }

    function closeTalk() {
      if (!talk) return;
      const gone = talk.dialog;
      talk = null;
      going.clear(); // nothing talks while nobody is looking; a line on its way still lands
      try { if (gone.open && typeof gone.close === 'function') gone.close(); } catch { /* already closed */ }
      gone.remove();
    }
    /** Open the AI characters: on `view` when given, else where it was left. */
    const openTalk = (view, arg) => {
      close(); // one window at a time: the chat keeps its conversation
      if (!talk || !talk.dialog.isConnected) {
        kit.css('vk-ai-css', CSS);
        const made = kit.el('dialog', 'vk-ai vk-ai-talk');
        made.setAttribute('aria-labelledby', 'vk-ai-talk-title');
        // Esc steps back to the list first, then closes.
        made.addEventListener('cancel', (event) => {
          if (talk && talk.dialog === made && talk.view !== 'home') {
            event.preventDefault();
            show('home');
          }
        });
        made.addEventListener('close', () => { if (talk && talk.dialog === made) closeTalk(); });
        made.addEventListener('click', (event) => { if (event.target === made) closeTalk(); });
        const panel = kit.el('div', 'vk-ai-panel');
        made.append(panel);
        talk = { dialog: made, panel, view: null, room: null, status: '', draft: '', parts: null };
        document.body.append(made);
        if (typeof made.showModal === 'function') made.showModal(); else made.setAttribute('open', '');
      }
      if (view) show(view, arg); else show(findRoom(lastRoom) ? 'room' : 'home', lastRoom);
      place();
      return talk.dialog;
    };

    const characters = () => openTalk();
    /** The app's own characters, shown first and never saved. Returns them as kept: names cleaned, the 25th on dropped. */
    const cast = (list) => {
      appCast = uniq((Array.isArray(list) ? list : []).map((c, i) => character(c, `app-${i}`)).filter(Boolean)).slice(0, MAX_CHARACTERS);
      if (talk && talk.view !== 'room') show(talk.view === 'edit' || talk.view === 'new' ? 'home' : talk.view);
      return appCast.map((c) => ({ name: c.name, persona: c.persona, emoji: c.emoji }));
    };
    /** Start a conversation between characters by name; with fewer than 2 found, or more than 6, the picker opens with those chosen. */
    const talkWith = (options) => {
      const o = options && typeof options === 'object' ? options : {};
      openTalk('home');
      const pool = everyone();
      const found = uniq((Array.isArray(o.names) ? o.names : []).map((n) => pool.find((c) => same(c.name, clean(n, NAME_MAX)))).filter(Boolean));
      const topic = clean(o.topic, TOPIC_MAX);
      if (found.length >= CAST_MIN && found.length <= CAST_MAX) startRoom(found, topic);
      else show('new', { picked: found.map((c) => c.id), topic });
      return talk.dialog;
    };
    // Back on the page, whose it is comes first: the session can change while nobody looks.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (going.size) stop();
        return;
      }
      recheck();
    });
    window.addEventListener('focus', recheck);
    // Another tab of this app saved: if it was a sign-in, whose it is now comes first; if it was the same person's book, take it in and show it.
    window.addEventListener('storage', (event) => {
      if (!book) return;
      if (switched()) {
        if (talk) show('home');
        return;
      }
      if (!base || (event.key !== null && event.key !== STORE + holder)) return;
      let text = null;
      try { text = localStorage.getItem(STORE + holder); } catch { return; }
      if (!pull(text) || !talk) return;
      if (talk.view === 'home') show('home'); else refresh();
    });

    window.vkAi = { open, close, clear, ask, characters, cast, talk: talkWith };

    // A conversation belongs to one sign-in. Whenever the person or their session
    // changes, it starts over: the conversation, what was typed, and an answer or a
    // photo still on its way all go (clear() drops those). That is every sign-in and
    // every sign-out, so a visitor who signs in starts a fresh chat too, and nobody is
    // ever shown what the person before them asked. The sign-in feature says
    // 'vk-sign-in' for it; the mobile starter says 'vk-reset', the moment a session ends
    // or its login saves a new token.
    for (const name of ['vk-sign-in', 'vk-reset']) document.addEventListener(name, clear);
    // 'vk-session' is also said when nothing changed, so there the token decides (renew()).
    // The chat asks the same each time it opens or sends, and an answer or a photo asks it
    // when it comes back (stale()): one that began under another token is dropped.
    document.addEventListener('vk-session', renew);
    // The AI characters ask the same on each of the three: whose characters are these now? Each is the page's word
    // on whose the session is at that moment, so the person it names counts under the token it holds now.
    for (const name of ['vk-sign-in', 'vk-reset', 'vk-session']) {
      document.addEventListener(name, () => {
        sure = kit.token();
        recheck();
      });
    }
    kit.ready(() => {
      kit.css('vk-ai-css', CSS);
      const opener = (cls) => {
        const button = kit.el('button', cls);
        button.type = 'button';
        button.append(icon(ICONS.spark), kit.el('span', '', 'Ask AI'));
        button.addEventListener('click', open);
        return button;
      };
      const spots = [...document.querySelectorAll('[data-vk="ai"]')];
      for (const spot of spots) if (!spot.querySelector('button.vk-ai-open')) spot.append(opener('vk-ai-open'));
      const rooms = [...document.querySelectorAll('[data-vk="ai-characters"]')];
      for (const spot of rooms) {
        if (spot.querySelector('button.vk-ai-open')) continue;
        const button = kit.el('button', 'vk-ai-open vk-ai-chars');
        button.type = 'button';
        button.append(icon(ICONS.people), kit.el('span', '', 'AI characters'));
        button.addEventListener('click', () => characters());
        spot.append(button);
      }
      // With a spot of either kind the page placed the AI itself: nothing floats.
      if (!spots.length && !rooms.length) document.body.append(opener('vk-ai-open vk-ai-fab'));
    });
    kit.done();
  } catch (err) {
    console.error('[vk-features] ai:', err);
  }
})();
