// Shared by this feature's server.js: a per-visitor rate limit, a small JSON body,
// a file per saved record, and one place that turns a thrown error with a status
// into this feature's own answer. Every features/<flag>/guard.js is this same file (check:features holds
// them equal), so a feature folder needs nothing outside itself but the loader's ctx.
//
//   guard.limit(`hit|${guard.clientKey(req)}`, 30, 60 * 1000);   // throws 429 when over
//   const body = await guard.readSmall(req, 1024);               // throws 413 / 400
//   'POST /api/<flag>/x': guard.answer(ctx.json, async (req, res) => { ... })
//   const wallets = guard.records(ctx.store, 'coins');           // one file per record
//
// records() is for what a lost save would cost someone (an account, a session, a
// wallet, a person's list). lib/store.js keeps a whole list in one file, and during
// a deploy the old and the new copy of the app run side by side on the same disk:
// each would read that file, change its own copy and save, and the later save
// would undo the earlier one, for everybody in the file. With a file per record a
// save only ever replaces its own record, so nobody waits and nothing is locked.
//
// The limit is kept in memory, so a restart forgets it: it slows a flood, it is
// not the cap. Each feature's cap is the row limit on its own saved data. The
// memory is bounded too: at most MAX_KEYS keys are remembered, oldest first out.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PRIVATE = { 'Cache-Control': 'private, no-store' };
const MAX_KEYS = 5000;
const hits = new Map(); // key -> { times: [ms], expires: ms }; oldest-touched first
let lastSweep = 0;

/** An error whose message is safe to show, answered with `status` by answer(). */
const fail = (status, message) => Object.assign(new Error(message), { status });

/**
 * The visitor's address, for the limit below. On VibeKit the app is reached only
 * through the platform's proxy, which sets `x-vk-visitor-ip` itself from the address
 * it verified (a visitor's own copy of the header is overwritten), and the platform
 * sets VIBEKIT_APP_URL on every app it hosts. Anywhere else (run by hand, or on
 * another host) a header is only the caller's word, and a caller who changes it on
 * each try would never meet the limit: there the address is the socket's.
 */
function clientKey(req) {
  if (process.env.VIBEKIT_APP_URL) {
    const given = String(req.headers['x-vk-visitor-ip'] || '').trim();
    if (given) return given.slice(0, 64);
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

/** Count one call for `key`; throws a 429 when `max` were made in the last `windowMs`. */
function limit(key, max, windowMs) {
  const now = Date.now();
  const entry = hits.get(key);
  const recent = entry ? entry.times.filter((t) => now - t < windowMs) : [];
  if (recent.length >= max) {
    const wait = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    throw Object.assign(fail(429, 'Too many tries. Wait a moment and try again.'), { wait });
  }
  recent.push(now);
  hits.delete(key);
  hits.set(key, { times: recent, expires: now + windowMs });
  if (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value); // full: the longest-quiet key goes
  if (now - lastSweep > 60000) { // once a minute, drop every key whose window has passed
    lastSweep = now;
    for (const [k, v] of hits) if (v.expires <= now) hits.delete(k);
  }
}

/** Parse a small JSON object body. A body over `max` BYTES is refused (413) instead of read to the end. */
function readSmall(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const stop = (status, message) => { if (done) return; done = true; chunks.length = 0; req.resume(); reject(fail(status, message)); };
    if (Number(req.headers['content-length']) > max) return stop(413, 'That is too long to send');
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > max) return stop(413, 'That is too long to send');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* refused below */ }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return reject(fail(400, 'That could not be read'));
      resolve(body);
    });
    req.on('error', () => stop(400, 'That could not be read'));
  });
}

const DATA_DIR = path.join(__dirname, '..', '..', 'lib', 'data'); // where lib/store.js saves, on the disk the copies share
const NAME = /^[A-Za-z0-9_-]{1,80}$/; // a folder or a record: one plain name, never a path

/**
 * The records kept in lib/data/<folders...>/, one JSON file each:
 *
 *   const wallets = guard.records(ctx.store, 'coins');
 *   wallets.read(name)          the record, or null when there is none
 *   wallets.write(name, data)   save it (new, or in place of the old one)
 *   wallets.create(name, data)  save it only if there is none yet: true when this call made it
 *   wallets.remove(name)        delete it; fine when it is already gone
 *   wallets.names()             every record's name
 *   wallets.oldest(count)       the names of the `count` records saved longest ago
 *
 * A name is letters, digits, "_" and "-" (hash anything else first). Saving is
 * refused during a look, like lib/store.js. A save is whole or not there at all (a
 * temp file, then a rename), so a reader never sees half of one.
 */
function records(store, ...folders) {
  for (const folder of folders) if (!NAME.test(String(folder))) throw new Error(`records: not a folder name: ${folder}`);
  const dir = path.join(DATA_DIR, ...folders);
  const fileFor = (name) => {
    if (!NAME.test(String(name))) throw new Error(`records: not a record name: ${name}`);
    return path.join(dir, `${name}.json`);
  };
  const notInALook = () => {
    if (store && typeof store.isReadOnly === 'function' && store.isReadOnly()) throw fail(403, 'Look only: nothing is saved while the agent is looking as the owner');
  };
  // Its own temp name per save, so two copies saving the same record never write into one temp file.
  const temp = (file, data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    return tmp;
  };
  const names = () => {
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      throw err;
    }
  };
  return {
    read(name) {
      const file = fileFor(name);
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        // Never guessed: a record that is there but cannot be read is left in place and
        // answered as a 503, instead of read as "none" (which would hand out a second
        // account for the same email, or a fresh wallet).
        console.error(`records: ${path.relative(DATA_DIR, file)} was unreadable (left in place):`, err && err.message);
        throw fail(503, 'Unavailable for a moment: try again shortly');
      }
    },
    write(name, data) {
      notInALook();
      const file = fileFor(name);
      fs.renameSync(temp(file, data), file);
      return data;
    },
    create(name, data) {
      notInALook();
      const file = fileFor(name);
      const tmp = temp(file, data);
      try {
        // A hard link is made only if nothing has that name yet, in one step, on a
        // shared network disk too: of two copies asking at once, exactly one gets it,
        // and what it gets is the whole record, already written.
        fs.linkSync(tmp, file);
        return true;
      } catch (err) {
        // Asked of the file, not taken from the error: a network disk can report a link that worked as failed.
        if (fs.statSync(tmp).nlink > 1) return true;
        if (err && err.code === 'EEXIST') return false;
        throw err;
      } finally {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
      }
    },
    remove(name) {
      notInALook();
      try { fs.unlinkSync(fileFor(name)); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
    },
    names,
    oldest(count) {
      const aged = [];
      for (const name of names()) {
        try { aged.push({ name, at: fs.statSync(fileFor(name)).mtimeMs }); } catch { /* removed meanwhile */ }
      }
      return aged.sort((a, b) => a.at - b.at).slice(0, Math.max(0, count)).map((r) => r.name);
    },
  };
}

/**
 * Wrap a handler: an error thrown with a status (fail(), a look's refused save, the
 * starter's own 503) is answered as { error } with that status and no caching, in the
 * feature's own words. Anything else is rethrown to the server's "Server error".
 */
function answer(json, handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (!err || !err.status || res.headersSent) throw err;
      json(res, { error: err.message }, err.status, err.wait ? { ...PRIVATE, 'Retry-After': String(err.wait) } : PRIVATE);
    }
  };
}

module.exports = { PRIVATE, fail, clientKey, limit, readSmall, records, answer };
