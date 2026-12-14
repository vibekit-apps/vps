// The contact / booking inbox. Anyone can leave a message; only the owner can
// read or clear them (server.js wraps the list and delete routes in ownerOnly).
// Blank-only: delete it, its routes in server.js and the form in public/ when the
// app has no contact form (TEMPLATE.md).
//
// Bounded, so a flood of made-up messages cannot fill the disk: at most
// 5 messages per visitor per 10 minutes (lib/guard.js), 16 KB a message and
// 1000 messages in all. A message is never deleted to make room: a full inbox
// refuses new ones (503) until the owner clears some.
const crypto = require('crypto');
const guard = require('./guard');
const store = require('./store');

const COLLECTION = 'messages';
const MAX_MESSAGES = 1000;
const MAX_BODY_BYTES = 16 * 1024;
const LIMITS = { name: 80, email: 120, when: 60, message: 2000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fail = (status, message, extra) => Object.assign(new Error(message), { status }, extra);

/** One field as trimmed text within its limit; '' when absent. Anything but a string is a 400. */
function text(body, field, required) {
  const v = body[field];
  if (v === undefined || v === null || v === '') {
    if (required) throw fail(400, `Please fill in your ${field}`);
    return '';
  }
  if (typeof v !== 'string') throw fail(400, `Please check your ${field}`);
  const t = v.trim();
  if (required && !t) throw fail(400, `Please fill in your ${field}`);
  if (t.length > LIMITS[field]) throw fail(400, `Your ${field} is too long (${LIMITS[field]} characters at most)`);
  return t;
}

/** Save what a visitor sent. Returns { ok: true }; throws with a status the page can show. */
function submit(req, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Please fill in the form');
  // A hidden field no person sees: a bot that fills every field is answered "ok" and nothing is kept.
  if (body.website) return { ok: true };
  const wait = guard.rateLimit(req, 'contact', 5, 10 * 60 * 1000);
  if (wait) throw fail(429, 'Too many messages just now. Please try again in a few minutes.', { retryAfter: wait });
  const row = {
    id: crypto.randomUUID(),
    name: text(body, 'name', true),
    email: text(body, 'email', true),
    when: text(body, 'when', false),
    message: text(body, 'message', true),
    createdAt: new Date().toISOString(),
  };
  if (!EMAIL.test(row.email)) throw fail(400, 'Please check your email address');
  const rows = store.read(COLLECTION);
  if (rows.length >= MAX_MESSAGES) throw fail(503, 'The inbox is full right now. Please try again later.');
  store.write(COLLECTION, [...rows, row]);
  return { ok: true };
}

/** Every message, newest first. Owner only: the route checks. */
const list = () => store.read(COLLECTION).slice().reverse();

/** Delete one message. False when there is none with that id. */
function remove(id) {
  const rows = store.read(COLLECTION);
  const next = rows.filter((r) => r.id !== id);
  if (next.length === rows.length) return false;
  store.write(COLLECTION, next);
  return true;
}

module.exports = { submit, list, remove, readBody: (req) => guard.readSmall(req, MAX_BODY_BYTES) };
