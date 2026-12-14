// Guards for a route ANYONE can call (a contact form, an AI box): a small body
// and a per-visitor rate limit. Blank-only; delete it with the routes that use it.
//
//   const wait = guard.rateLimit(req, 'contact', 5, 10 * 60 * 1000);  // 0, or seconds to wait
//   const body = await guard.readSmall(req, 16 * 1024);               // throws 413/400
//
// The limit is kept in memory, so a restart forgets it: it slows a flood, it is
// not the cap. The cap is the row limit in the route's own store (lib/inbox.js).
// The memory is bounded too: at most MAX_KEYS visitors are remembered, oldest first out.

const MAX_KEYS = 5000;
const hits = new Map(); // "bucket|client" -> { times: [ms], expires: ms }; oldest-touched first
let lastSweep = 0;

/**
 * The visitor's address. On VibeKit the app is reached only through the platform's proxy, which
 * sets `x-vk-visitor-ip` itself from the address it verified (a visitor's own copy of the header
 * is overwritten), and the platform sets VIBEKIT_APP_URL on every app it hosts. Anywhere else
 * (run by hand, or on another host) a header is only the caller's word, and a caller who changes
 * it on each try would never meet the limit: there the address is the socket's.
 */
function clientKey(req) {
  if (process.env.VIBEKIT_APP_URL) {
    const given = String(req.headers['x-vk-visitor-ip'] || '').trim();
    if (given) return given.slice(0, 64);
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function remember(key, times, windowMs, now) {
  hits.delete(key);
  hits.set(key, { times, expires: now + windowMs });
  if (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value); // full: the longest-quiet visitor goes
  if (now - lastSweep > 60000) { // once a minute, drop whoever's window has passed
    lastSweep = now;
    for (const [k, v] of hits) if (v.expires <= now) hits.delete(k);
  }
}

/** 0 when this call is allowed (and counted), else the seconds until it would be. */
function rateLimit(req, bucket, max, windowMs) {
  const now = Date.now();
  const key = `${bucket}|${clientKey(req)}`;
  const entry = hits.get(key);
  const recent = entry ? entry.times.filter((t) => now - t < windowMs) : [];
  if (recent.length >= max) return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
  recent.push(now);
  remember(key, recent, windowMs, now);
  return 0;
}

/** Parse a small JSON body. A body over `max` BYTES is refused (413) instead of read to the end. */
function readSmall(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (status, message) => { if (done) return; done = true; chunks.length = 0; req.resume(); reject(Object.assign(new Error(message), { status })); };
    if (Number(req.headers['content-length']) > max) return fail(413, 'That is too long to send');
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > max) return fail(413, 'That is too long to send');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(Object.assign(new Error('Invalid JSON body'), { status: 400 })); }
    });
    req.on('error', (e) => fail(400, e.message));
  });
}

module.exports = { rateLimit, readSmall, clientKey };
