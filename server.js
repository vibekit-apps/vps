// Zero-dependency server: static files from public/, JSON API from the
// `routes` table below. No npm install needed, so the first build is fast.
// Add express later if you actually need it.
const http = require('http');
const fs = require('fs');
const path = require('path');

const owner = require('./lib/owner');
const store = require('./lib/store');
// blank-only: begin (mobile's server.js has none of this; check:tplserver strips it to compare the rest)
const guard = require('./lib/guard');
const inbox = require('./lib/inbox');
const gallery = require('./lib/gallery');
const PRIVATE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
// blank-only: end

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

// ── API routes ────────────────────────────────────────────────────────
// Key is "METHOD /path". Handlers get (req, res) and may be async.
// Anything not matched here falls through to the static files in public/.
//
//   'GET /api/items':  (req, res) => json(res, store.read('items')),
//   'POST /api/items': async (req, res) => {
//     const item = await readBody(req);
//     json(res, store.write('items', [...store.read('items'), item]), 201);
//   },
//
// What visitors leave for the owner (bookings, orders, messages, their names,
// phones and emails) is for the owner's eyes only, even in an app with no
// sign-in: wrap the route that lists it in ownerOnly.
//   'GET /api/bookings': ownerOnly((req, res) => json(res, store.read('bookings'))),
// The page asks GET /api/owner/me; { owner: false } shows a "Sign in as owner"
// link to /api/owner/start instead of the list (target="_blank" when
// window.top !== window: in the VibeKit preview frame the browser drops this
// app's cookies). VibeKit confirms the owner, so
// there is no password to invent.
const routes = {
  ...require('./features/loader').routes({ json, readBody, ownerOnly, store, owner }),
  'GET /health': (req, res) => json(res, { status: 'ok', uptime: process.uptime() }),

  // The owner signs in through VibeKit (lib/owner.js). Only on the app's own
  // VibeKit address, never a custom domain.
  'GET /api/owner/start': (req, res) => {
    const started = owner.start(req);
    if (!started) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Owner sign-in works on this app\'s own VibeKit address (the one ending in .vibekit.page). Open the app there and try again.');
    }
    res.writeHead(302, { Location: started.location, 'Set-Cookie': started.setCookie });
    res.end();
  },
  // The platform returns the owner to exactly this path, code in the hash.
  'GET /vk-owner': (req, res) => {
    const file = path.join(PUBLIC, 'vk-owner.html');
    sendFile(res, file, fs.readFileSync(file));
  },
  'POST /api/owner/redeem': async (req, res) => {
    if (!owner.sameOrigin(req)) return json(res, { error: 'Open the owner link again' }, 403);
    const { code } = await readBody(req);
    json(res, { ok: true }, 200, { 'Set-Cookie': await owner.redeem(req, code) });
  },
  'GET /api/owner/me': (req, res) => json(res, { owner: owner.isOwner(req), look: owner.isLook(req) }),
  'POST /api/owner/signout': ownerOnly((req, res) => json(res, { ok: true }, 200, { 'Set-Cookie': owner.signOut(req) })),
  // blank-only: begin

  // The contact / booking form on the starter page (lib/inbox.js). ANYONE may send
  // a message; only the owner may read or clear them, even in an app with no sign-in.
  // A flood is bounded (a few a visitor, 1000 in all, lib/guard.js), so keep both
  // limits if you reuse this for another form. Answers differ by who asks: no caching.
  'POST /api/contact': async (req, res) => {
    try { json(res, inbox.submit(req, await inbox.readBody(req)), 201, PRIVATE); }
    catch (e) {
      if (!e.status) throw e;
      json(res, { error: e.message }, e.status, e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
    }
  },
  'GET /api/messages': ownerOnly((req, res) => json(res, inbox.list(), 200, PRIVATE)),
  'DELETE /api/messages': ownerOnly((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
    return inbox.remove(id) ? json(res, { ok: true }, 200, PRIVATE) : json(res, { error: 'Not found' }, 404, PRIVATE);
  }),

  // The photo gallery (lib/gallery.js): everyone sees the photos, only the owner adds or
  // removes one. The list may change, so it is checked each time; a photo never does.
  'GET /api/photos': (req, res) => json(res, gallery.list(), 200, { 'Cache-Control': 'no-cache' }),
  'GET /api/photo': (req, res) => gallery.send(req, res, new URL(req.url, 'http://x').searchParams.get('id')),
  'POST /api/photos': ownerOnly(async (req, res) => json(res, gallery.add(await readBody(req)), 201, PRIVATE)),
  'DELETE /api/photos': ownerOnly((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
    return gallery.remove(id) ? json(res, { ok: true }, 200, PRIVATE) : json(res, { error: 'Not found' }, 404, PRIVATE);
  }),

  // An AI tool (a writer, a summarizer, a chat): the ready-made "ai" feature in features/ai/, turned on in features/flags.json.
  // blank-only: end
};

/** Only the app's owner, as VibeKit confirmed them; anyone else gets a 403. */
function ownerOnly(handler) {
  return (req, res) => {
    if (!owner.isOwner(req) || !owner.sameOrigin(req)) return json(res, { error: 'Only the owner can see this' }, 403);
    return handler(req, res);
  };
}

function json(res, data, status = 200, headers = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

// Big enough for a phone photo sent as base64 JSON (a 5 MB photo is ~7 MB
// encoded); still a cap, so one bad request can't exhaust memory. Shrink
// photos in the browser before upload (public/shrink-photo.js) rather than
// raising this.
const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** Parse a JSON request body: `const data = await readBody(req)`. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let tooLarge = false;
    // Decode as a stream: per-chunk decoding splits a multi-byte character
    // (any non-English text) that straddles two chunks into garbage.
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (tooLarge) return;
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        // Reject with a status instead of destroying the socket: a dropped
        // connection reaches the person as a vague "could not post", a 413
        // lets the page say the file is too big.
        tooLarge = true;
        raw = '';
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON body'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function sendFile(res, file, data) {
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(data);
}

/**
 * Decode a URL path, or null when the client sent broken percent-encoding.
 *
 * decodeURIComponent THROWS on a malformed escape ('/%E0%A4%A'), and any
 * crawler or fuzzer sends those eventually. Unhandled, it took the whole app
 * down: one bad URL, process exits, the user's site is dead until something
 * restarts it. A truncated escape is a bad request, not a server fault, so it
 * gets a 400 and the server stays up.
 */
function safeDecode(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function serveStatic(req, res, pathname) {
  const decoded = pathname === '/' ? 'index.html' : safeDecode(pathname);
  if (decoded === null) return json(res, { error: 'Bad request' }, 400);
  const rel = decoded.replace(/^\/+/, '');
  const file = path.join(PUBLIC, rel);
  // Keep resolved paths inside public/ so `..` can't escape the web root.
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return json(res, { error: 'Not found' }, 404);

  fs.readFile(file, (err, data) => {
    if (!err) return sendFile(res, file, data);
    // Extensionless miss = a client-side route; hand back the entry page.
    if (path.extname(rel)) return json(res, { error: 'Not found' }, 404);
    const entry = path.join(PUBLIC, 'index.html');
    fs.readFile(entry, (e, html) => (e ? json(res, { error: 'Not found' }, 404) : sendFile(res, entry, html)));
  });
}

// A look (the agent's read-only view as the owner, lib/owner.js) never writes: every
// request that is not a GET or HEAD is refused, and store.write throws inside the rest,
// so even a page that saves something as it loads changes nothing. Data kept outside
// lib/store.js (another database, an outside API, a file written directly) is yours to
// guard: check owner.isLook(req) before writing to it.
http.createServer((req, res) => {
  if (owner.isLook(req)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, { error: 'Look only: this request was refused while the agent is looking as the owner' }, 403);
    return store.runReadOnly(() => handle(req, res));
  }
  return handle(req, res);
}).listen(PORT, () => console.log(`Listening on port ${PORT}`));

async function handle(req, res) {
  // EVERY path is inside the try, including static files. It used to early-
  // return into serveStatic before the boundary, so anything that threw there
  // was an uncaught exception and killed the process instead of failing one
  // request.
  let pathname = req.url || '/';
  try {
    ({ pathname } = new URL(req.url, `http://${req.headers.host || 'localhost'}`));
    const handler = routes[`${req.method} ${pathname}`];
    if (handler) await handler(req, res);
    else serveStatic(req, res, pathname);
  } catch (err) {
    console.error(`${req.method} ${pathname} failed:`, err.message);
    if (res.headersSent) return;
    if (err.status === 413) json(res, { error: 'Too large: the limit is 10 MB. Try a smaller photo.' }, 413);
    // A thrown error with a status (bad JSON, a failed owner sign-in) is meant
    // for the person; anything else stays a plain "Server error".
    else if (err.status) json(res, { error: err.message }, err.status);
    else json(res, { error: 'Server error' }, 500);
  }
}
