// upload: people add photos, videos, sound and PDFs, and the app shows and plays them.
//
//   POST   /api/upload/file            the file itself is the body (never JSON or base64),
//                                      its Content-Type says what it is  -> 201 { id, url, type, size, name, at, mine }
//   GET    /api/upload/file?id=<id>    the file (HEAD too), with Range so video starts fast and seeks;
//                                      a browser asks again each time (an ETag, 304), so a deleted file is gone everywhere
//   DELETE /api/upload/file?id=<id>    by the person who added it, or the owner  -> { ok: true }
//   GET    /api/upload/list            -> { files }  newest first: a person's own, every file for the owner
//
// Save the `url` an upload gives back on your own record (a post, a listing, a
// profile) to show the file to everyone: <img src>, <video src> and <a href> open
// it with no sign-in, since its id cannot be guessed. The page side, and a
// ready-made widget, are features/upload/client.js.
//
// Who may add, list and delete: anyone while the app has no accounts; once the
// sign-in feature is on, signed-in people and the owner only (401 for the rest).
// Reading a file by its url stays open to everyone. Whose file it is: the account,
// else a random device key the page sends as `X-VK-Device` (only a hash is saved).
//
// The limits, since a stranger could otherwise fill the disk: MAX_BYTES a file,
// MAX_FILES and MAX_TOTAL for the whole folder, ADDS files per visitor in
// ADDS_MINUTES (the owner is not slowed). Change the numbers here.
//
// Saved in lib/data/upload/: files/<id> is the bytes; meta/<id without its ending>.json
// is { id, type, size, name, by, at }. An upload still arriving is files/.part-<bytes held>-<id>,
// renamed when whole: that file is also its hold on the room, seen by every copy of
// the app (a deploy runs two for a moment on the same disk).
//
// How the folder never goes over its limits with no lock: an upload makes its part
// first and counts the room second. Of two uploads at the same moment, on one copy
// or two, whichever counts second sees the other's part, so both can never get in
// past a limit. At the very last of the room both may be refused (each saw the
// other); the person tries again and gets in. Never over, sometimes a refusal at
// the edge: that is the trade.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const guard = require('./guard');

const MB = 1024 * 1024;
const MAX_BYTES = 45 * MB;     // one file: under the platform's 50 MB request limit, with room for headers
const MAX_TOTAL = 1024 * MB;   // every file together
const MAX_FILES = 1000;        // files kept
const ADDS = 20;               // files one visitor may add ...
const ADDS_MINUTES = 10;       // ... in this many minutes
const MAX_NAME = 120;          // characters kept of a file's own name
const PART_MINUTES = 10;       // a half-written file nothing was added to for this long was left by a copy that stopped

// What is accepted, and the ending each is saved with. A file is only ever sent
// back as one of these types (and `nosniff`), so nothing uploaded runs as a page.
// (Maps, so a type named "constructor" is looked up as a type and found to be none.)
const TYPES = new Map([
  ['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp'], ['image/gif', '.gif'],
  ['video/mp4', '.mp4'], ['video/quicktime', '.mov'], ['video/x-m4v', '.m4v'],
  ['audio/mpeg', '.mp3'], ['audio/mp4', '.m4a'], ['audio/x-m4a', '.m4a'], ['audio/aac', '.aac'],
  ['audio/wav', '.wav'], ['audio/x-wav', '.wav'], ['audio/ogg', '.ogg'], ['audio/webm', '.weba'],
  ['application/pdf', '.pdf'],
]);
const SENT_AS = new Map(); // ending -> the type it is sent back as (the first one listed for it)
for (const [type, ext] of TYPES) if (!SENT_AS.has(ext)) SENT_AS.set(ext, type);

const DIR = path.join(__dirname, '..', '..', 'lib', 'data', 'upload', 'files'); // beside lib/store.js's data, on the disk the copies share
const PART = /^\.part-(\d+)-/; // an upload still arriving, and the bytes held for it
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{3,4})$/;
const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;

const SIGN_IN = 'Sign in to add a file.';
const WRONG_TYPE = 'Add a photo, a video, a sound file or a PDF.';
const TOO_LARGE = `Too large: the limit is ${MAX_BYTES / MB} MB. Try a shorter video or a smaller file.`;
const FULL = 'There is no room for more files here. The owner can delete some to make room.';
const TOO_FAST = 'That is a lot of files at once. Wait a few minutes, then add more.';
const CUT_OFF = 'The upload was cut off. Try again.';
const NOT_SAVED = 'Could not save the file. Try again.';
const GONE = 'That file is not here. It may have been deleted.';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const metaName = (id) => id.slice(0, 36);
const urlOf = (id) => `/api/upload/file?id=${id}`;

/** The id a request names, or '' when it is not one of ours (so it is never a path). */
function idOf(req) {
  const id = new URL(req.url, 'http://localhost').searchParams.get('id') || '';
  const m = ID.exec(id);
  return m && SENT_AS.has(m[1]) ? id : '';
}

/** The owner, as VibeKit confirmed them, calling from this app's own pages. */
const isOwner = (ctx, req) => ctx.owner.isOwner(req) && ctx.owner.sameOrigin(req);

/** Who a request comes from, as saved beside their files: `account-<hash>`, else `device-<hash>`, else null. */
function person(ctx, req) {
  const user = typeof ctx.userFor === 'function' ? ctx.userFor(req) : null;
  if (user && user.id) return `account-${sha(String(user.id))}`;
  const device = String(req.headers['x-vk-device'] || '');
  return DEVICE_KEY.test(device) ? `device-${sha(device)}` : null;
}

/** With accounts on, files are for signed-in people and the owner: anyone else is asked to sign in. */
function signedIn(ctx, req, me) {
  if (typeof ctx.userFor !== 'function') return; // no sign-in feature: a device is a person
  if (!isOwner(ctx, req) && !(me && me.startsWith('account-'))) throw guard.fail(401, SIGN_IN);
}

/** A file's own name as the page sent it (URI-encoded in `X-VK-Name`): one line, no folders. */
function nameOf(req) {
  let name = '';
  try { name = decodeURIComponent(String(req.headers['x-vk-name'] || '')); } catch { /* not a name: none is kept */ }
  return name.replace(/[\x00-\x1f\x7f]/g, '').replace(/^.*[\\/]/, '').trim().slice(0, MAX_NAME);
}

// Every kept file's record. A record never changes once written, so each look
// reads only the ones this copy has not seen yet, and drops the ones that are gone
// (another copy of the app may have added or deleted some: a deploy runs two for
// a moment on the same disk).
const seen = new Map(); // meta name -> record, or null for one that could not be read
function kept(ctx) {
  const meta = guard.records(ctx.store, 'upload', 'meta');
  const names = new Set(meta.names());
  for (const name of seen.keys()) if (!names.has(name)) seen.delete(name);
  for (const name of names) {
    if (seen.has(name)) continue;
    let record = null;
    try { record = meta.read(name); } catch { /* unreadable: logged by records(), left in place, not listed */ }
    seen.set(name, record && ID.test(record.id) && record.size > 0 ? record : null);
  }
  return [...seen.values()].filter(Boolean);
}

/** A record as the page gets it: never who added it, only whether that is the asker. */
const shown = (record, me) => ({
  id: record.id, url: urlOf(record.id), type: record.type, size: record.size,
  name: record.name || '', at: record.at, mine: !!me && record.by === me,
});

/**
 * The room taken right now: every upload still arriving on any copy of the app,
 * and every kept file. The parts are read first, the records second: an upload
 * that finishes in between (its record is written before its part is renamed) is
 * then counted twice for a moment, never missed.
 */
function taken(ctx) {
  const now = { files: 0, bytes: 0 };
  const silent = Date.now() - PART_MINUTES * 60 * 1000;
  for (const name of fs.readdirSync(DIR)) {
    const m = PART.exec(name);
    if (!m) continue;
    const part = path.join(DIR, name);
    try {
      // Its copy of the app stopped mid-upload: the part goes, and it holds nothing.
      if (fs.statSync(part).mtimeMs < silent) { fs.rmSync(part, { force: true }); continue; }
    } catch { continue; } // finished or removed meanwhile
    now.files += 1;
    now.bytes += Number(m[1]);
  }
  for (const record of kept(ctx)) {
    now.files += 1;
    now.bytes += record.size;
  }
  return now;
}

/**
 * Hold `room` bytes and one file's place for an upload, or refuse it when the
 * folder is full. The hold is the empty part file this makes, so every copy of the
 * app counts it; it ends when that file is renamed (saved) or removed (failed).
 * The part is made first and the room counted second, this upload's own part
 * included (why that needs no lock is at the top of this file). Nothing here waits.
 */
function hold(ctx, id, room) {
  fs.mkdirSync(DIR, { recursive: true });
  const part = path.join(DIR, `.part-${room}-${id}`);
  fs.closeSync(fs.openSync(part, 'wx'));
  try {
    const now = taken(ctx);
    if (now.files > MAX_FILES || now.bytes > MAX_TOTAL) throw guard.fail(413, FULL);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
  return part;
}

/**
 * Stream the request body into its part file. It goes to disk as it arrives and
 * never sits in memory, so a 40 MB video costs 40 MB of disk and nothing else.
 * Resolves to its size in bytes; on any failure the part is removed first.
 */
function receive(req, part) {
  return new Promise((resolve, reject) => {
    // Closed before this route ran: its 'close' has come and gone, so nothing below would ever end it.
    if (req.destroyed) return fs.rm(part, { force: true }, () => reject(guard.fail(400, CUT_OFF)));
    const out = fs.createWriteStream(part);
    let size = 0;
    let done = false;
    const stop = (err) => {
      if (done) return;
      done = true;
      req.unpipe(out);
      // Removed once the stream has let go of it (before that, a write still on its
      // way would leave the part behind), and only then is the person answered.
      const drop = () => fs.rm(part, { force: true }, () => reject(err));
      if (out.closed) drop(); else out.once('close', drop);
      out.destroy();
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) stop(guard.fail(413, TOO_LARGE));
    });
    req.on('close', () => { if (!req.complete) stop(guard.fail(400, CUT_OFF)); });
    req.on('error', () => stop(guard.fail(400, CUT_OFF)));
    out.on('error', () => stop(guard.fail(500, NOT_SAVED)));
    out.on('finish', () => {
      if (done) return;
      if (size === 0) return stop(guard.fail(400, 'The file was empty.'));
      done = true;
      resolve(size);
    });
    req.pipe(out);
  });
}

/** Check a POST against every limit, then save its body and its record. Resolves to what the page gets. */
async function add(ctx, req) {
  const me = person(ctx, req);
  signedIn(ctx, req, me);
  if (!isOwner(ctx, req)) {
    try {
      guard.limit(`upload|${guard.clientKey(req)}`, ADDS, ADDS_MINUTES * 60 * 1000);
    } catch (err) {
      err.message = TOO_FAST;
      throw err;
    }
  }
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = TYPES.get(type);
  if (!ext) throw guard.fail(415, WRONG_TYPE);
  const declared = Number(req.headers['content-length']) || 0;
  if (declared > MAX_BYTES) throw guard.fail(413, TOO_LARGE);

  const id = crypto.randomUUID() + ext;
  // The size the request states is held until it ends; one that states none holds a whole file's worth.
  const part = hold(ctx, id, declared || MAX_BYTES);
  const size = await receive(req, part);
  const record = { id, type: SENT_AS.get(ext), size, name: nameOf(req), by: me, at: new Date().toISOString() };
  const meta = guard.records(ctx.store, 'upload', 'meta');
  try {
    // The record, then the rename: the file is counted as kept before its hold ends, never by neither.
    meta.write(metaName(id), record);
    fs.renameSync(part, path.join(DIR, id));
  } catch (err) {
    // No record, no file: nothing is kept that is not counted.
    try { meta.remove(metaName(id)); } finally { fs.rmSync(part, { force: true }); }
    throw err;
  }
  return shown(record, me);
}

/** Send a saved file, whole or the one range asked for. Ends the response itself. */
async function serve(req, res) {
  const id = idOf(req);
  const file = path.join(DIR, id);
  const st = id ? await fs.promises.stat(file).catch(() => null) : null;
  if (!st || !st.isFile()) throw guard.fail(404, GONE);
  // A browser keeps its copy but asks before each use ("no-cache"), so a deleted file
  // is gone for everyone at once. A saved file never changes: its id is its tag.
  const cache = { 'Cache-Control': 'no-cache', ETag: `"${id}"` };
  const has = String(req.headers['if-none-match'] || '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
  if (has.includes(cache.ETag)) {
    res.writeHead(304, cache);
    return res.end();
  }
  const headers = {
    ...cache,
    'Content-Type': SENT_AS.get(path.extname(id)),
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  };
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  // One range ("bytes=0-1", "bytes=100-", "bytes=-500"). Anything else is
  // ignored and the whole file is sent, which every player accepts.
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1; }
    else { start = Math.max(0, st.size - Number(m[2])); }
    if (start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = st.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || st.size === 0) return res.end();
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

/** Delete a file and its record, for the person who added it or the owner. */
function remove(ctx, req) {
  guard.limit(`upload-delete|${guard.clientKey(req)}`, 60, 60 * 1000);
  const me = person(ctx, req);
  signedIn(ctx, req, me);
  const id = idOf(req);
  const meta = guard.records(ctx.store, 'upload', 'meta');
  const record = id ? meta.read(metaName(id)) : null;
  if (!record || record.id !== id) throw guard.fail(404, GONE); // the whole id, ending too: never a record whose file would stay behind
  if (!isOwner(ctx, req) && !(me && record.by === me)) throw guard.fail(403, 'Only the person who added this file, or the owner, can delete it.');
  // The bytes, then the record: if either cannot go (the error is the server's to
  // answer and log), the record is still there, so the file stays counted and
  // listed, and the same delete tried again finishes it.
  fs.rmSync(path.join(DIR, id), { force: true });
  meta.remove(metaName(id));
}

function routes(ctx) {
  const { json } = ctx;
  const send = guard.answer(json, serve);
  return {
    'POST /api/upload/file': guard.answer(json, async (req, res) => {
      try {
        json(res, await add(ctx, req), 201, guard.PRIVATE);
      } catch (err) {
        req.resume(); // the rest of the body is read and dropped, so the page gets this answer and not a broken connection
        throw err;
      }
    }),
    'GET /api/upload/file': send,
    'HEAD /api/upload/file': send,
    'DELETE /api/upload/file': guard.answer(json, (req, res) => {
      remove(ctx, req);
      json(res, { ok: true }, 200, guard.PRIVATE);
    }),
    'GET /api/upload/list': guard.answer(json, (req, res) => {
      const me = person(ctx, req);
      signedIn(ctx, req, me);
      const all = isOwner(ctx, req);
      const files = kept(ctx).filter((record) => all || (me && record.by === me));
      files.sort((a, b) => (a.at < b.at ? 1 : -1));
      json(res, { files: files.map((record) => shown(record, me)) }, 200, guard.PRIVATE);
    }),
  };
}

module.exports = { routes };
