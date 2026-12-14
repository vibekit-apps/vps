// The photo gallery: the owner adds and removes photos, everyone sees them (a
// restaurant's dishes, a salon's work, a portfolio, a venue). server.js wraps add
// and remove in ownerOnly. Blank-only: delete it, its routes in server.js and the
// gallery section in public/ when the app shows no photos (TEMPLATE.md).
//
// The photo itself is a file in lib/data/photos (kept across deploys, like the
// store); its caption and type are a row in the store's "photos" collection.
// The page shrinks every photo first (public/shrink-photo.js) and sends it as a
// data URL. Bounded even for the owner: 5 MB a photo, 200 photos in all.
//
// Visitors adding photos (a guest book, a community wall) is a different job:
// keep these limits, add lib/guard.js's rateLimit, and hold new photos for the
// owner to approve before GET /api/photos lists them.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const COLLECTION = 'photos';
const DIR = path.join(__dirname, 'data', 'photos');
const MAX_PHOTOS = 200;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_CAPTION = 140;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// What each type's file starts with: a photo is checked against its own type, never trusted by name.
const TYPES = {
  'image/jpeg': { ext: '.jpg', is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: '.png', is: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: '.webp', is: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  'image/gif': { ext: '.gif', is: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)) },
};
const DATA_URL = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/;

const fail = (status, message) => Object.assign(new Error(message), { status });
const fileFor = (row) => path.join(DIR, row.id + TYPES[row.type].ext);
const shown = (row) => ({ id: row.id, caption: row.caption, url: `/api/photo?id=${row.id}`, createdAt: row.createdAt });

/** Every photo for the page, newest first. Anyone may see them. */
const list = () => store.read(COLLECTION).slice().reverse().map(shown);

/** Save one photo: { image: data URL, caption? }. Returns the new photo; throws with a status the page can show. */
function add(body) {
  if (store.isReadOnly()) throw fail(403, 'Look only: nothing is saved while the agent is looking as the owner');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Choose a photo first');
  const m = typeof body.image === 'string' ? DATA_URL.exec(body.image) : null;
  const kind = m && TYPES[m[1]];
  if (!kind) throw fail(400, 'Choose a photo (JPEG, PNG, WebP or GIF)');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length < 12 || !kind.is(bytes)) throw fail(400, 'That file is not the photo it says it is. Try another one.');
  if (bytes.length > MAX_PHOTO_BYTES) throw fail(400, 'That photo is too large (5 MB at most)'); // not 413: server.js words every 413 as its 10 MB body limit
  const caption = body.caption == null ? '' : body.caption;
  if (typeof caption !== 'string') throw fail(400, 'Please check the caption');
  if (caption.trim().length > MAX_CAPTION) throw fail(400, `The caption is too long (${MAX_CAPTION} characters at most)`);
  const rows = store.read(COLLECTION);
  if (rows.length >= MAX_PHOTOS) throw fail(409, `The gallery is full (${MAX_PHOTOS} photos). Remove one first.`);

  const row = { id: crypto.randomUUID(), caption: caption.trim(), type: m[1], createdAt: new Date().toISOString() };
  // The file first, then its row: a crash in between leaves an unlisted file, never a row with no photo.
  fs.mkdirSync(DIR, { recursive: true });
  const part = `${fileFor(row)}.part`;
  fs.writeFileSync(part, bytes);
  fs.renameSync(part, fileFor(row));
  try { store.write(COLLECTION, [...rows, row]); }
  catch (e) { fs.rmSync(fileFor(row), { force: true }); throw e; }
  return shown(row);
}

/** Remove one photo and its file. False when there is none with that id. */
function remove(id) {
  const rows = store.read(COLLECTION);
  const row = rows.find((r) => r.id === id);
  if (!row) return false;
  store.write(COLLECTION, rows.filter((r) => r !== row));
  fs.rmSync(fileFor(row), { force: true });
  return true;
}

/**
 * Send one photo's bytes. A removed photo must stop showing soon, so browsers keep
 * it but ask again each time (no-cache): the id is the ETag, and an unchanged photo
 * is a 304 with no bytes, but only once its file is checked, so a photo whose file
 * is gone is a 404 to every browser. The file is opened without following a link
 * and without waiting on a pipe, and only a plain file is sent.
 */
function send(req, res, id) {
  const row = ID.test(id || '') && store.read(COLLECTION).find((r) => r.id === id);
  const missing = () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"Not found"}');
  };
  if (!row) return missing();
  const headers = { 'Cache-Control': 'public, no-cache', ETag: `"${row.id}"`, 'X-Content-Type-Options': 'nosniff' };
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  fs.open(fileFor(row), O_RDONLY | O_NOFOLLOW | O_NONBLOCK, (err, fd) => {
    if (err) return missing();
    const done = () => fs.close(fd, () => {});
    fs.fstat(fd, (e, st) => {
      if (e || !st.isFile() || st.size > MAX_PHOTO_BYTES) { done(); return missing(); }
      if (req.headers['if-none-match'] === headers.ETag) {
        done();
        res.writeHead(304, headers);
        return res.end();
      }
      const data = Buffer.alloc(st.size);
      fs.read(fd, data, 0, st.size, 0, (e2, n) => {
        done();
        if (e2 || n !== st.size) return missing();
        res.writeHead(200, { ...headers, 'Content-Type': row.type, 'Content-Length': n });
        res.end(data);
      });
    });
  });
}

module.exports = { list, add, remove, send };
