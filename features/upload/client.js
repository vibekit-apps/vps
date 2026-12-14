// upload, the page side: people add photos, videos, sound and PDFs from a phone or a computer.
// (Server side, the limits and what is saved: features/upload/server.js.)
//
// In the page, with no code at all:
//
//   <div data-vk="upload"></div>    an Add button, a progress bar and a grid of the person's files
//                                   (optional: data-accept="image/*"  data-label="Add a photo")
//
// From the app's own code, to put a file on a post, a listing or a profile:
//
//   const [file] = await vkUpload.pick({ accept: 'image/*' });    call it from a tap; [] when the person backs out
//   const saved = await vkUpload.upload(file, { onProgress });    -> { id, url, type, size, name, at, mine }
//   // save saved.url on your own record: <img src>, <video src controls> and <a href> open it for everyone
//
//   vkUpload.pick({ accept, many })   the phone offers its camera or its library; Promise of an array of Files
//   vkUpload.upload(file, options)    onProgress(0 to 1) as it goes; original: true sends a photo unshrunk
//   vkUpload.list()                   Promise of this person's files, newest first (every file for the owner)
//   vkUpload.remove(idOrUrl)          delete one: the person who added it, or the owner
//   vkUpload.mount(el)                fill el, and every data-vk="upload" inside it
//   document.addEventListener('vk-upload', (e) => e.detail.files)   after each change
//
// A photo over 1 MB is made smaller first by the page's own shrinkPhoto (a camera
// original is 3 to 12 MB). A failed call rejects with an Error whose message is
// fit to show. Files belong to the signed-in account, else to this device, and a
// file is sent only while the person who chose it is still the one here.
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

    const MB = 1024 * 1024;
    const MAX_BYTES = 45 * MB; // the server's limit for one file, checked here before a long send
    const TOO_LARGE = 'Too large: the limit is 45 MB. Try a shorter video or a smaller file.';
    const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif,video/mp4,video/quicktime,video/x-m4v,audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/ogg,audio/webm,application/pdf';
    // Some browsers leave a file's type empty or use a name of their own: the ending says what it is then.
    // (HEIC and HEIF are an iPhone's own photo kinds: the server keeps neither, so they are redrawn as JPEGs below.)
    const TYPES = new Map(Object.entries({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', weba: 'audio/webm', pdf: 'application/pdf' }));
    const CHANGED = 'You signed in or out before the file was sent. Add it again.';
    const SHRINKS = ['image/jpeg', 'image/png', 'image/webp'];
    const CSS = '.vk-upload{display:grid;gap:.75rem}.vk-upload>button.vk-upload-add{inline-size:100%;min-block-size:3rem;margin:0}.vk-upload-busy{display:grid;gap:.375rem}.vk-upload-busy progress{margin:0}.vk-upload-busy small,.vk-upload-empty{margin:0;color:var(--mute,#6b7280);font-size:var(--text-sm,.875rem)}.vk-upload-error{margin:0;color:var(--danger,#c62828);font-size:var(--text-sm,.875rem);font-weight:600;white-space:pre-line;overflow-wrap:anywhere}.vk-upload-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.375rem}@media (min-width:576px){.vk-upload-grid{grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.625rem}}button.vk-upload-tile.vk-upload-tile{all:unset;box-sizing:border-box;position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.25rem;aspect-ratio:1;min-inline-size:0;padding:.5rem;overflow:hidden;border:1px solid var(--border,#e5e7eb);border-radius:var(--radius,.75rem);background:var(--card,#f4f4f5);color:var(--fg,#111);text-align:center;cursor:pointer;-webkit-tap-highlight-color:transparent}button.vk-upload-tile.vk-upload-tile:focus-visible{outline:2px solid var(--accent,#4f46e5);outline-offset:2px}.vk-upload-tile img,.vk-upload-tile video{position:absolute;inset:0;inline-size:100%;block-size:100%;object-fit:cover;pointer-events:none}.vk-upload-tile b{font-size:1.5rem;line-height:1}.vk-upload-tile video+b{position:relative;display:grid;place-items:center;inline-size:2.5rem;block-size:2.5rem;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:1rem}.vk-upload-tile small{max-inline-size:100%;max-block-size:2.6em;overflow:hidden;color:var(--mute,#6b7280);font-size:var(--text-xs,.75rem);line-height:1.3;overflow-wrap:anywhere}dialog.vk-upload-view>article{inline-size:100%;max-inline-size:40rem}dialog.vk-upload-view button[rel=prev]{box-shadow:none}dialog.vk-upload-view header p{margin:0;overflow-wrap:anywhere}dialog.vk-upload-view img,dialog.vk-upload-view video{display:block;max-inline-size:100%;max-block-size:65vh;margin-inline:auto;border-radius:var(--radius,.75rem)}dialog.vk-upload-view audio{display:block;inline-size:100%}.vk-upload-acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.5rem;margin-block-start:1rem}.vk-upload-acts>*{inline-size:auto;min-block-size:2.75rem;margin:0}';

    const DEVICE = 'vk-device';
    const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
    let memory = '';
    const newKey = () => {
      const bytes = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
      else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    };
    /** This device's random key: whose a file is while nobody is signed in. */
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
    const call = (method, path) => kit.send(method, path, undefined, { 'X-VK-Device': device() });
    // Who is here: the session's token, or '' for this device.
    const who = () => kit.token() || '';

    // ---- the person's files ----
    let files = [];       // newest first: what the server last said, with this page's own adds and deletes
    let shown = who();    // whose files they are
    let read = false;     // their list has been read once: only then is "nothing yet" known
    let reads = 0;        // counts the reads, in the order they were made
    let applied = 0;      // the read whose answer `files` shows
    let edits = 0;        // counts the adds, the deletes and the changes of person
    let isOwner = false;
    const spots = new Map(); // each widget in the page -> { draw, fail }

    const keep = (next) => {
      files = next;
      for (const [spot, widget] of spots) {
        if (spot.isConnected) widget.draw(); else spots.delete(spot);
      }
      document.dispatchEvent(new CustomEvent('vk-upload', { detail: { files: [...files] } }));
    };
    const edit = (next) => {
      edits++;
      keep(next);
    };
    const list = async () => {
      const as = who();
      if (as !== shown) {
        // Someone else is here now: the last person's files go at once, before the answer.
        shown = as;
        read = false;
        edit([]);
      }
      const n = ++reads;
      const at = edits;
      // An app with accounts keeps files for signed-in people and the owner: nobody
      // else has any, so nothing is asked (and the server's 401 reads as none).
      const none = !!window.vkSignIn && !as && !(await kit.owner());
      const data = none ? null : await call('GET', '/api/upload/list').catch((err) => {
        if (err.status !== 401) throw err;
        return null;
      });
      // Someone else is here now, or a file came or went while this was read: read again.
      if (as !== who() || at !== edits) return list();
      const got = Array.isArray(data && data.files) ? data.files : [];
      if (n > applied) {
        applied = n;
        read = true;
        keep(got);
      }
      return got;
    };
    const remove = async (idOrUrl) => {
      const as = who();
      const id = String((idOrUrl && idOrUrl.id) || idOrUrl).split('id=').pop();
      await call('DELETE', `/api/upload/file?id=${encodeURIComponent(id)}`);
      if (as === who()) edit(files.filter((f) => f.id !== id));
    };

    // ---- choosing ----
    /** Open the phone's or the computer's own chooser. Call it from a tap: a browser opens it for nothing else. */
    const pick = (options) => new Promise((resolve) => {
      const opt = options || {};
      const input = kit.el('input');
      input.type = 'file';
      input.accept = opt.accept || ACCEPT;
      input.multiple = !!opt.many;
      input.hidden = true;
      const end = (picked) => {
        input.remove();
        resolve(picked);
      };
      input.addEventListener('change', () => end(Array.from(input.files || [])));
      input.addEventListener('cancel', () => end([]));
      document.body.appendChild(input); // some phones open only an input that is in the page
      input.click();
    });

    // ---- sending ----
    const typeOf = (file) => TYPES.get(String(file.name || '').split('.').pop().toLowerCase()) || file.type || '';
    /** What to send: a big photo redrawn smaller by the page's shrinkPhoto, or the file as it is. */
    const prepare = async (file, original) => {
      const type = typeOf(file);
      const known = SHRINKS.includes(type);
      // A photo of a kind the server does not keep (a HEIC from the Files app) is redrawn too: it comes back a JPEG.
      const redraw = known ? !original && file.size > MB : /^image\/(?!gif)/.test(type);
      if (!redraw || typeof window.shrinkPhoto !== 'function') return { blob: file, type };
      try {
        // shrinkPhoto goes by the file's type (a PNG keeps its clear parts), so it gets the type worked out here.
        const typed = file.type === type ? file : new File([file], file.name || '', { type, lastModified: file.lastModified });
        const small = await window.shrinkPhoto(typed);
        return { blob: small.blob, type: small.type || type };
      } catch (err) {
        if (known) return { blob: file, type }; // it could not be redrawn here: the original is still a photo the server takes
        throw err;
      }
    };
    /** One POST of the bytes as `as` (the session's token, or '' for this device), with progress. Resolves { status, data }. */
    const post = (blob, type, name, as, onProgress) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload/file');
      if (type) xhr.setRequestHeader('Content-Type', type);
      xhr.setRequestHeader('X-VK-Device', device());
      if (name) xhr.setRequestHeader('X-VK-Name', encodeURIComponent(name));
      if (as) xhr.setRequestHeader('Authorization', `Bearer ${as}`);
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && event.total) onProgress(event.loaded / event.total);
      });
      xhr.addEventListener('load', () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch { /* not JSON: the status says enough */ }
        resolve({ status: xhr.status, data });
      });
      const lost = () => reject(new Error('No connection. Check it and try again.'));
      xhr.addEventListener('error', lost);
      xhr.addEventListener('abort', lost);
      xhr.send(blob);
    });
    /** Send one file as `as`, the person who chose it. Resolves to what the server saved. */
    const sendAs = async (as, file, options) => {
      const opt = options || {};
      if (!(file instanceof Blob)) throw new TypeError('vkUpload.upload needs a File, e.g. the first one vkUpload.pick() gives');
      const progress = (part) => { try { if (typeof opt.onProgress === 'function') opt.onProgress(part); } catch { /* the app's own code */ } };
      const { blob, type } = await prepare(file, opt.original);
      if (blob.size > MAX_BYTES) throw new Error(TOO_LARGE);
      progress(0);
      const started = Date.now();
      for (;;) {
        // Making a photo smaller and waiting for the app to wake both take a while. If
        // someone else is here by now, the file is not sent: it would be saved as theirs.
        if (as !== who()) throw Object.assign(new Error(CHANGED), { status: 401 });
        const { status, data } = await post(blob, type, file.name || '', as, progress);
        // The app is waking up: the platform says so, and the send is tried again for up to a minute.
        if (status === 503 && data && data.placeholder === 'waking' && Date.now() - started < 60000) {
          await new Promise((r) => setTimeout(r, (Number(data.retryAfter) || 5) * 1000));
          continue;
        }
        if (status >= 200 && status < 300 && data && data.url) {
          progress(1);
          if (as === who()) edit([data, ...files.filter((f) => f.id !== data.id)]);
          return data;
        }
        throw Object.assign(new Error((data && data.error) || (status === 413 ? TOO_LARGE : 'Something went wrong. Try again.')), { status });
      }
    };
    /** Send one file. Resolves to what the server saved: { id, url, type, size, name, at, mine }. */
    const upload = (file, options) => sendAs(who(), file, options);

    // ---- the widget ----
    const WORDS = { image: 'Photo', video: 'Video', audio: 'Sound', application: 'PDF' };
    const kind = (file) => String(file.type).split('/')[0];
    const label = (file) => file.name || WORDS[kind(file)] || 'File';
    const media = (tag, file) => {
      const node = kit.el(tag);
      node.src = file.url;
      return node;
    };

    let dialog = null;
    const close = () => {
      if (!dialog) return;
      const gone = dialog;
      dialog = null;
      try { if (gone.open && typeof gone.close === 'function') gone.close(); } catch { /* already closed */ }
      gone.remove(); // a video or a sound stops with it
    };
    /** One file, large: a photo, a player, or a button that opens a PDF. */
    const view = (file) => {
      close();
      const made = kit.el('dialog', 'vk-upload-view');
      made.setAttribute('aria-label', label(file));
      made.addEventListener('close', () => { if (dialog === made) close(); });           // Esc
      made.addEventListener('click', (event) => { if (event.target === made) close(); }); // a tap outside it
      const article = kit.el('article');
      const head = kit.el('header');
      const x = kit.el('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.setAttribute('rel', 'prev');
      x.addEventListener('click', close);
      const title = kit.el('p');
      title.append(kit.el('strong', '', label(file)));
      head.append(x, title);
      article.append(head);

      const acts = kit.el('div', 'vk-upload-acts');
      if (kind(file) === 'image') {
        const img = media('img', file);
        img.alt = label(file);
        article.append(img);
      } else if (kind(file) === 'video' || kind(file) === 'audio') {
        const player = media(kind(file), file);
        player.controls = true;
        player.setAttribute('playsinline', '');
        article.append(player);
      } else {
        const link = kit.el('a', '', 'Open');
        link.href = file.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.setAttribute('role', 'button');
        acts.append(link);
      }
      if (file.mine || isOwner) {
        const status = kit.el('p', 'vk-upload-error');
        status.setAttribute('role', 'alert');
        status.hidden = true;
        const del = kit.el('button', 'secondary outline', 'Delete');
        del.type = 'button';
        let sure = false;
        del.addEventListener('click', async () => {
          if (!sure) {
            sure = true;
            del.textContent = 'Tap again to delete';
            return;
          }
          del.setAttribute('aria-busy', 'true');
          del.disabled = true;
          try {
            await remove(file.id);
            if (dialog === made) close();
          } catch (err) {
            status.textContent = err.message;
            status.hidden = false;
            del.removeAttribute('aria-busy');
            del.disabled = false;
          }
        });
        acts.prepend(del);
        article.append(status);
      }
      if (acts.childNodes.length) article.append(acts);
      made.append(article);
      dialog = made;
      document.body.append(made);
      if (typeof made.showModal === 'function') made.showModal(); else made.setAttribute('open', '');
    };

    const tile = (file) => {
      const button = kit.el('button', 'vk-upload-tile');
      button.type = 'button';
      button.setAttribute('aria-label', label(file));
      if (kind(file) === 'image') {
        const img = media('img', file);
        img.alt = '';
        img.loading = 'lazy';
        button.append(img);
      } else if (kind(file) === 'video') {
        const video = kit.el('video');
        video.muted = true;
        video.preload = 'metadata';
        video.setAttribute('playsinline', '');
        video.src = `${file.url}#t=0.1`; // a phone draws the first frame only when asked for a moment of it
        button.append(video, kit.el('b', '', '▶'));
      } else {
        button.append(kit.el('b', '', kind(file) === 'audio' ? '♪' : 'PDF'), kit.el('small', '', label(file)));
      }
      button.addEventListener('click', () => view(file));
      return button;
    };

    const build = (spot) => {
      kit.css('vk-upload-css', CSS);
      spot.classList.add('vk-upload');
      const add = kit.el('button', 'vk-upload-add', spot.dataset.label || 'Add photos or files');
      add.type = 'button';
      const busy = kit.el('div', 'vk-upload-busy');
      busy.hidden = true;
      const bar = kit.el('progress');
      bar.max = 1;
      bar.value = 0;
      const count = kit.el('small');
      count.setAttribute('role', 'status');
      busy.append(bar, count);
      const error = kit.el('p', 'vk-upload-error');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      const grid = kit.el('div', 'vk-upload-grid');
      const empty = kit.el('p', 'vk-upload-empty', 'Nothing added yet.');
      spot.replaceChildren(add, busy, error, grid, empty);

      const fail = (message) => {
        error.textContent = message;
        error.hidden = !message;
      };
      const draw = () => {
        grid.replaceChildren(...files.map(tile));
        grid.hidden = !files.length;
        empty.hidden = !read || files.length > 0;
      };
      add.addEventListener('click', async () => {
        // An app with accounts takes files from signed-in people: the sign-in window opens, not a refusal.
        if (window.vkSignIn && !kit.token() && !isOwner) {
          window.vkSignIn.open();
          return;
        }
        const as = who(); // who chose the files: each one is sent as them, or not at all
        const picked = await pick({ accept: spot.dataset.accept, many: true });
        if (!picked.length) return;
        fail('');
        add.disabled = true;
        busy.hidden = false;
        const problems = [];
        for (let i = 0; i < picked.length; i++) {
          count.textContent = picked.length > 1 ? `Adding ${i + 1} of ${picked.length}` : 'Adding';
          bar.value = i / picked.length;
          try {
            await sendAs(as, picked[i], { onProgress: (part) => { bar.value = (i + part) / picked.length; } });
          } catch (err) {
            problems.push(picked.length > 1 && picked[i].name ? `${picked[i].name}: ${err.message}` : err.message);
            if ([401, 413, 429].includes(err.status)) break; // signed out, full, or asked to pause: the rest would be refused the same way
          }
        }
        busy.hidden = true;
        add.disabled = false;
        fail(problems.join('\n'));
      });
      draw();
      spots.set(spot, { draw, fail });
    };
    const refresh = () => {
      list().catch((err) => {
        for (const widget of spots.values()) widget.fail(err.message);
      });
    };
    const mount = (root) => {
      const el = root || document;
      const found = [...el.querySelectorAll('[data-vk="upload"]')];
      if (el.matches && el.matches('[data-vk="upload"]')) found.unshift(el);
      const fresh = found.filter((spot) => !spots.has(spot));
      if (!fresh.length) return;
      fresh.forEach(build);
      // The owner may delete any file: asked once, and only in a page that shows the widget.
      kit.owner().then((yes) => { isOwner = yes; });
      refresh();
    };

    window.vkUpload = { pick, upload, list, remove, mount };

    // A sign-in or sign-out changes whose files these are. ('vk-reset' is the mobile
    // starter's "the session just ended".) Nothing is asked in a page with no widget.
    for (const name of ['vk-session', 'vk-sign-in', 'vk-reset']) {
      document.addEventListener(name, () => {
        if (spots.size) refresh();
        else if (who() !== shown) {
          shown = who();
          read = false;
          edit([]);
        }
      });
    }
    kit.ready(() => { mount(document); });
    kit.done();
  } catch (err) {
    console.error('[vk-features] upload:', err);
  }
})();
