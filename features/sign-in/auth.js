// Accounts for the sign-in feature (Node only; no npm packages). The same design
// as the mobile starter's accounts: a signed-in person holds a random token the
// page keeps and sends as `Authorization: Bearer <token>`. Only a SHA-256 of each
// token is saved, so a leaked data file does not hand out sessions. Passwords use
// scrypt with a per-account salt.
//
// server.js (next to this file) gives it the store once: auth.use(ctx.store).
//
// Saved one file per record (guard.records), so a save never rewrites anyone else's:
//   lib/data/sign-in/accounts/<hash of the email>.json    one account
//   lib/data/sign-in/sessions/<that hash>/<hash of the token>.json   one session
// During a deploy two copies of the app share the disk. A new account is made only
// if no file has that email's name yet, which the disk decides in one step, so the
// same email cannot become two accounts and two different emails never touch each
// other. A sign-out deletes its one file, so a sign-in elsewhere cannot bring it back.
'use strict';

const crypto = require('crypto');
const guard = require('./guard');

const SESSION_DAYS = 180;
const MAX_ACCOUNTS = 5000;      // past it, a new account is refused. Two signups in the same instant can pass it by one.
const MAX_PER_ACCOUNT = 5;      // sessions per account (about one per device): past it, the oldest is signed out. Two sign-ins in the same instant can pass it by one, until the next.
const MAX_PASSWORD = 200;

let store = null;
let accounts = null;
/** Set the store this module saves through (the loader's ctx.store). */
function use(s) {
  store = s;
  accounts = guard.records(s, 'sign-in', 'accounts');
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name || null, createdAt: u.createdAt });
/** The account saved for a normalized email, or null. Its file is named by the email's hash: `key`. */
const accountOf = (key) => { const u = accounts.read(key); return u && typeof u === 'object' && u.id ? u : null; };
/** One account's sessions: a folder of its own, so its limit never looks at anyone else's. */
const sessionsOf = (key) => guard.records(store, 'sign-in', 'sessions', key);

/**
 * A new session for the account whose file is `key`. The token starts with that
 * key, so a request's session is one file read in the account's own folder, and
 * ends with 32 random bytes, which is the secret: only a hash of the whole token is
 * saved, as the session's file name. When the account already has its limit, the
 * oldest session ends rather than the new sign-in being refused: refusing would
 * lock the person out until a session ran out, up to 180 days later. One account
 * signing in again and again only ever replaces its own sessions, and accounts are
 * limited, so sessions in all are too.
 */
function issue(key, user) {
  const token = key + crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const mine = sessionsOf(key);
  // The sessions already there are read before the new one is saved. One that cannot
  // be read stops the sign-in here (read() throws a 503) with nothing written yet, so
  // trying again never adds a file, and the unreadable one stays where it is.
  const live = [];
  const ended = [];
  for (const name of mine.names()) {
    const s = mine.read(name);
    if (s && s.expiresAt > now) live.push({ name, createdAt: Number(s.createdAt) || 0 }); else if (s) ended.push(name);
  }
  live.sort((a, b) => a.createdAt - b.createdAt);
  for (const old of live.slice(0, Math.max(0, live.length - (MAX_PER_ACCOUNT - 1)))) ended.push(old.name);
  mine.write(sha(token), { userId: user.id, createdAt: now, expiresAt: now + SESSION_DAYS * 864e5 });
  for (const name of ended) mine.remove(name);
  return { token, user: publicUser(user) };
}

/** Create an account and sign it in. Rejects with an error that has a status and a message that is safe to show. */
async function signup({ email, password, name }) {
  const e = String(email || '').trim().toLowerCase();
  if (e.length > 200 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw guard.fail(400, 'Enter a valid email address');
  const p = typeof password === 'string' ? password : '';
  if (p.length < 8) throw guard.fail(400, 'Use a password of at least 8 characters');
  if (p.length > MAX_PASSWORD) throw guard.fail(400, `Use a password of at most ${MAX_PASSWORD} characters`);
  const key = sha(e);
  const taken = () => guard.fail(409, 'An account with that email already exists');
  // Asked first because it is cheap; create() below is what decides.
  if (accountOf(key)) throw taken();
  if (accounts.names().length >= MAX_ACCOUNTS) throw guard.fail(409, 'New accounts are closed for now');
  const salt = crypto.randomBytes(16).toString('hex');
  const user = { id: crypto.randomUUID(), email: e, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : null, salt, passwordHash: hashPassword(p, salt), createdAt: new Date().toISOString() };
  if (!accounts.create(key, user)) throw taken();
  return issue(key, user);
}

/** Sign in. Rejects with an error that has a status and a message that is safe to show. */
async function login({ email, password }) {
  const e = String(email || '').trim().toLowerCase();
  const p = typeof password === 'string' ? password.slice(0, MAX_PASSWORD + 1) : '';
  const key = sha(e);
  const user = accountOf(key);
  // The same work whether or not the account exists, so timing does not tell which.
  const given = Buffer.from(hashPassword(p, user ? String(user.salt) : 'no-such-user'), 'hex');
  const kept = user ? Buffer.from(String(user.passwordHash), 'hex') : given;
  if (!user || kept.length !== given.length || !crypto.timingSafeEqual(given, kept)) throw guard.fail(401, 'Wrong email or password');
  return issue(key, user);
}

/** The request's token as { key: its account's file, name: its session's file }, or null. */
function sessionOf(req) {
  const m = /^Bearer\s+([0-9a-f]{128})$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const token = m[1].toLowerCase();
  return { key: token.slice(0, 64), name: sha(token) };
}

/** The signed-in user for a request, or null. */
function userFor(req) {
  const held = sessionOf(req);
  if (!held || !store) return null;
  const s = sessionsOf(held.key).read(held.name);
  if (!s || !(s.expiresAt > Date.now())) return null;
  // The id too: an account made later with the same email is not this session's.
  const u = accountOf(held.key);
  return u && u.id === s.userId ? publicUser(u) : null;
}

/** End the request's session (no-op if there is none). */
async function logout(req) {
  const held = sessionOf(req);
  if (!held || !store) return;
  const mine = sessionsOf(held.key);
  // A token that is no session has nothing to end (and is not refused during a look).
  if (mine.read(held.name)) mine.remove(held.name);
}

module.exports = { use, signup, login, logout, userFor };
