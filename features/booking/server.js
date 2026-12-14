// booking: people pick a service, a day and a free time and ask to book it. The
// owner gets an email for each one, then confirms or declines it.
// (The page side: features/booking/client.js.)
//
//   GET  /api/booking/open?service=<id>&date=<YYYY-MM-DD>
//        -> { timezone, today, services, days, service, date, times }
//           (both optional: the first service, and the first day with a free time)
//   POST /api/booking/book    { service, date, time, name, contact, note? }  -> { booking }
//   GET  /api/booking/mine                    -> { bookings }   this person's, soonest first
//   POST /api/booking/cancel  { id }          -> { booking }    one of this person's own
// The owner only:
//   GET  /api/booking/all                     -> { bookings }   every upcoming one, soonest first
//   POST /api/booking/decide  { id, status }  -> { booking }    status "confirmed" or "declined"
//
// A booking's status is "pending" until the owner decides, then "confirmed" or
// "declined"; "cancelled" when its person cancels it. Declined and cancelled
// times are free again. Whose bookings: the signed-in account when the app has
// accounts, else a random device key the page sends as `X-VK-Device`, as in
// favorites. Times are the business's own clock in TIMEZONE, which the page shows.
//
// Saved under lib/data/booking/, each file made once and never rewritten, so two
// people (or two copies of the app) acting at once can never undo each other:
//   bookings/<id>.json             one per booking; { void: true } for one that never finished
//   taken/<date>/<HHMM>-<n>.json   one per five minutes of a booked time, made only if it is
//                                  not there yet, so a change to STEP or a service's length
//                                  never lets two bookings overlap. A part whose booking was
//                                  cancelled, declined or never finished is free again, at the next n.
//   ends/<id>.json                 a booking cancelled or declined
//   confirmed/<id>.json            a booking the owner confirmed
//   mine/<who>-<id>.json           whose it is (a hash, never the account or the key)
// Every one of them belongs to a booking file, so MAX_BOOKINGS bounds them all: past
// it, new bookings are refused until old ones are over and cleared.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const guard = require('./guard');

// ── EDIT THESE to fit the business ──────────────────────────────────────────
const TIMEZONE = 'America/New_York';   // where the business is: an IANA name, like 'Europe/London'
const SERVICES = [                     // what can be booked: id (a-z, 0-9, -), name, minutes long
  { id: 'appointment', name: 'Appointment', minutes: 30 },
];
const HOURS = {                        // open hours per weekday, 24-hour clock; a day left out is closed.
  mon: [['09:00', '17:00']],           // Two ranges make a break: [['09:00', '12:00'], ['13:00', '17:00']]
  tue: [['09:00', '17:00']],
  wed: [['09:00', '17:00']],
  thu: [['09:00', '17:00']],
  fri: [['09:00', '17:00']],
};
const STEP = 30;                       // minutes between the times offered: 5, 10, 15, 20, 30, 60...
const DAYS_AHEAD = 30;                 // how many days can be booked, today included
const NOTICE = 60;                     // minutes ahead a booking must start, at least
// ─────────────────────────────────────────────────────────────────────────────

const MAX_OPEN = 3;        // pending or confirmed upcoming bookings one person may hold
const MAX_KEPT = 3000;     // booking files kept before past ones are cleared
const MAX_BOOKINGS = 5000; // booking files at most, upcoming ones and those cancelled or never finished included
const MAX_BODY = 2048;
const GRACE = 2 * 60 * 1000; // a part claimed this recently, for a booking not saved yet, is still being booked
const CELL = 5;             // minutes in one part of a booked time; STEP is a whole number of them
const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const ID = /^[A-Za-z0-9_-]{16}$/;
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/; // what the platform takes as a reply-to address
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayNumber = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86400000;
const addDays = (date, n) => new Date((dayNumber(date) + n) * 86400000).toISOString().slice(0, 10);
const weekday = (date) => DAY_NAMES[new Date(dayNumber(date) * 86400000).getUTCDay()];

// A mistake above stops the app at boot with a sentence that names it, instead of
// offering wrong times.
const wrong = (what) => { throw new Error(`features/booking/server.js: ${what}`); };
let clock;
try {
  clock = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
} catch {
  wrong(`TIMEZONE "${TIMEZONE}" is not a time zone name, like "Europe/London"`);
}
if (!Array.isArray(SERVICES) || SERVICES.length === 0) wrong('SERVICES needs at least one service');
for (const s of SERVICES) {
  if (!s || typeof s.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(s.id)) wrong(`a service id must be a-z, 0-9 and "-": ${s && s.id}`);
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 80) wrong(`service "${s.id}" needs a name of up to 80 characters`);
  if (!Number.isInteger(s.minutes) || s.minutes < 5 || s.minutes > 720) wrong(`service "${s.id}" needs minutes, a whole number from 5 to 720`);
  if (SERVICES.filter((o) => o.id === s.id).length > 1) wrong(`two services have the id "${s.id}"`);
}
for (const [day, ranges] of Object.entries(HOURS)) {
  if (!DAY_NAMES.includes(day)) wrong(`HOURS has "${day}": use ${DAY_NAMES.join(', ')}`);
  if (!Array.isArray(ranges) || ranges.some((r) => !Array.isArray(r) || r.length !== 2 || !HHMM.test(r[0]) || !HHMM.test(r[1]) || toMin(r[0]) >= toMin(r[1]))) {
    wrong(`HOURS.${day} must be a list of ['HH:MM', 'HH:MM'] ranges, each starting before it ends`);
  }
}
if (!Number.isInteger(STEP) || STEP < 5 || STEP > 240 || STEP % CELL) wrong(`STEP must be a whole number of minutes from 5 to 240 that ${CELL} divides, like 15 or 30`);
// One grid for the whole day: every time offered is a whole number of STEPs after
// midnight, so two ranges that overlap offer the same times and share their parts.
for (const [day, ranges] of Object.entries(HOURS)) {
  for (const [from] of ranges) {
    const m = toMin(from);
    if (m % STEP) {
      const lo = m - (m % STEP);
      const hi = lo + STEP;
      wrong(`HOURS.${day} has a range starting at ${from}, off the STEP-minute grid: with STEP ${STEP}, start it at ${toTime(lo)}${hi < 1440 ? ` or ${toTime(hi)}` : ''}`);
    }
  }
}
if (!Number.isInteger(DAYS_AHEAD) || DAYS_AHEAD < 1 || DAYS_AHEAD > 365) wrong('DAYS_AHEAD must be a whole number from 1 to 365');
if (!Number.isInteger(NOTICE) || NOTICE < 0) wrong('NOTICE must be a whole number of minutes, 0 or more');

// ── The business's clock ────────────────────────────────────────────────────
/** The business's date and minute of the day at `ms`. */
function wall(ms) {
  const p = {};
  for (const { type, value } of clock.formatToParts(new Date(ms))) p[type] = value;
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** How far the business's clock is ahead of UTC at `ms`, in ms. */
function offsetAt(ms) {
  const w = wall(ms);
  return (dayNumber(w.date) * 1440 + w.min) * 60000 - Math.floor(ms / 60000) * 60000;
}

/** Now: { ms, date } with the business's date. */
function now() {
  const ms = Date.now();
  return { ms, date: wall(ms).date };
}

const serviceOf = (id) => SERVICES.find((s) => s.id === id) || null;
const cellsOf = (min, minutes) => Array.from({ length: Math.ceil(minutes / CELL) }, (_, k) => toTime(min + k * CELL).replace(':', ''));
const folder = (ctx, name) => guard.records(ctx.store, 'booking', name);
const dayOf = (ctx, date) => guard.records(ctx.store, 'booking', 'taken', date);
const TAKEN_DIR = path.join(__dirname, '..', '..', 'lib', 'data', 'booking', 'taken'); // where guard.records keeps taken/

/** Is `date` a real day in the window that can be booked, from `n` (now())? */
function inWindow(date, n) {
  return typeof date === 'string' && DATE.test(date) && addDays(date, 0) === date && date >= n.date && date <= addDays(n.date, DAYS_AHEAD - 1);
}

/** Every start time (minute of the day) the hours allow for this service on this day, taken or not. */
function starts(service, date) {
  const out = new Set();
  for (const [from, to] of HOURS[weekday(date)] || []) {
    for (let t = toMin(from); t + service.minutes <= toMin(to); t += STEP) out.add(t);
  }
  return [...out].sort((a, b) => a - b);
}

/** The start times this service can have on this day, each as { min, ms } (the real
 *  moment). On a clock change, a time the clock skips is left out, a time it shows
 *  twice is its first one, and a booking the change would cut short or stretch is
 *  left out too. */
function slots(service, date) {
  const day = dayNumber(date) * 86400000;
  const before = offsetAt(day - 15 * 3600000); // before this day starts anywhere on earth
  const after = offsetAt(day + 39 * 3600000);  // and after it ends
  const out = [];
  for (const min of starts(service, date)) {
    const local = day + min * 60000;
    if (before === after) {
      out.push({ min, ms: local - before });
      continue;
    }
    const ms = [local - before, local - after].sort((a, b) => a - b).find((x) => offsetAt(x) === local - x);
    if (ms === undefined || offsetAt(ms + service.minutes * 60000 - 1) !== local - ms) continue;
    out.push({ min, ms });
  }
  return out;
}

// ── Whose bookings ──────────────────────────────────────────────────────────
// The starter's own accounts, if it still has them (the mobile starter's lib/auth.js).
// Resolved once, here. Gone or rewritten is fine: bookings then go by device key.
let libAuth = null;
try {
  libAuth = require('../../lib/auth');
} catch (err) {
  if (!err || err.code !== 'MODULE_NOT_FOUND') console.error('[features] booking: lib/auth.js did not load, bookings go by device key:', err && err.message);
}

/** The signed-in user for a request, or null: the sign-in feature's accounts (ctx.userFor), else the starter's. */
function userFor(ctx, req) {
  if (typeof ctx.userFor === 'function') return ctx.userFor(req);
  if (libAuth && typeof libAuth.userFor === 'function') return libAuth.userFor(req);
  return null;
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Who this request is, as a hash: of the account, else of the device key; null when it names nobody. */
function whoOf(ctx, req) {
  const user = userFor(ctx, req);
  if (user && user.id) return sha(`u:${user.id}`);
  const device = String(req.headers['x-vk-device'] || '');
  return DEVICE_KEY.test(device) ? sha(`d:${device}`) : null;
}

/** This person's bookings that are saved, theirs and not over yet. */
function minesOf(ctx, hash, n) {
  const out = [];
  for (const name of folder(ctx, 'mine').names()) {
    if (!name.startsWith(`${hash}-`)) continue;
    const b = bookingOf(ctx, name.slice(33));
    if (b && !b.void && b.who === hash && b.end > n.ms) out.push(b);
  }
  return out;
}

// ── Bookings ────────────────────────────────────────────────────────────────
/** What the page sees of a booking. */
const view = (b, status) => ({ id: b.id, service: b.service, serviceName: b.serviceName, minutes: b.minutes, date: b.date, time: b.time, status, name: b.name, contact: b.contact, note: b.note });
const bySoonest = (a, b) => a.start - b.start;

function bookingOf(ctx, id) {
  const b = typeof id === 'string' && ID.test(id) ? folder(ctx, 'bookings').read(id) : null;
  return b && typeof b === 'object' && b.id === id ? b : null;
}

/** 'cancelled' or 'declined' once it has ended, else null. */
function endOf(ctx, id) {
  const e = folder(ctx, 'ends').read(id);
  if (!e) return null;
  return e.status === 'declined' ? 'declined' : 'cancelled';
}

const statusOf = (ctx, b) => endOf(ctx, b.id) || (folder(ctx, 'confirmed').read(b.id) ? 'confirmed' : 'pending');

/**
 * Does this part of a day (`lock`, from taken/) still hold its time? Not when its
 * booking ended or never finished. A booking not saved yet is still being made for
 * GRACE; after that, to `write` (claim the part) first marks it void, which ends it
 * for good: its booker, if it is still going, then fails to save it and answers
 * "taken". A part that ends never holds again, so only the newest part of a time can.
 */
function holder(ctx, lock, date, write) {
  const id = lock && lock.id;
  if (typeof id !== 'string' || !ID.test(id)) return false;
  let b = bookingOf(ctx, id);
  if (!b) {
    if (Number(lock.at) > Date.now() - GRACE) return true;
    if (!write) return false;
    if (folder(ctx, 'bookings').create(id, { id, void: true, date })) return false;
    b = bookingOf(ctx, id);
    if (!b) return true;
  }
  if (b.void) return false;
  return !endOf(ctx, id);
}

/** The newest n of each part of one day, from taken/<date>/: HHMM -> n. */
function topLocks(ctx, date) {
  const tops = new Map();
  for (const name of dayOf(ctx, date).names()) {
    const m = /^(\d{4})-(\d{1,6})$/.exec(name);
    if (m && !(tops.get(m[1]) >= Number(m[2]))) tops.set(m[1], Number(m[2]));
  }
  return tops;
}

/** Is a part of a day held, for one request: each day's list, part and booking read once. */
function looker(ctx) {
  const days = new Map();
  const held = new Map();
  const alive = new Map();
  return (date, cell) => {
    const key = `${date}-${cell}`;
    if (held.has(key)) return held.get(key);
    if (!days.has(date)) days.set(date, topLocks(ctx, date));
    const top = days.get(date).get(cell);
    let busy = false;
    if (top !== undefined) {
      const lock = dayOf(ctx, date).read(`${cell}-${top}`);
      if (lock) {
        const id = String(lock.id);
        if (!alive.has(id)) alive.set(id, holder(ctx, lock, date, false));
        busy = alive.get(id);
      }
    }
    held.set(key, busy);
    return busy;
  };
}

/** Claim one part of a day for booking `id`: the first n from the newest that is free. */
function claim(ctx, date, cell, id, top) {
  const taken = dayOf(ctx, date);
  for (let n = top || 0; ; n++) {
    if (taken.create(`${cell}-${n}`, { id, at: Date.now() })) return true;
    const lock = taken.read(`${cell}-${n}`);
    if (!lock || holder(ctx, lock, date, true)) return false;
  }
}

/** The free start times, as 'HH:MM', for this service on this day. */
function freeTimes(busy, service, date, n) {
  if (!inWindow(date, n)) return [];
  return slots(service, date)
    .filter((s) => s.ms >= n.ms + NOTICE * 60000 && cellsOf(s.min, service.minutes).every((c) => !busy(date, c)))
    .map((s) => toTime(s.min));
}

/**
 * After a booking, at most once an hour (once a minute when MAX_BOOKINGS is reached):
 * the days gone by in taken/, then (past MAX_KEPT) the bookings that are over and the
 * ones never finished on a day gone by, each with whose it was, then what points at
 * a booking that is gone. An upcoming booking never goes, and neither does one
 * cancelled or declined before its time is over: its parts are kept until then, so
 * it still counts toward MAX_BOOKINGS. Each file is tried on its own; the first that
 * could not be cleared is the one error. Nothing is cleared during a look.
 */
let swept = 0;
function sweep(ctx, n, every) {
  if (ctx.store && typeof ctx.store.isReadOnly === 'function' && ctx.store.isReadOnly()) return;
  if (Date.now() - swept < every) return;
  swept = Date.now();
  let first = null;
  const each = (list, fn) => {
    for (const x of list) {
      try { fn(x); } catch (err) { first = first || err; }
    }
  };
  const all = folder(ctx, 'bookings');
  const mine = folder(ctx, 'mine');
  let days = [];
  try { days = fs.readdirSync(TAKEN_DIR); } catch (err) { if (!err || err.code !== 'ENOENT') first = err; }
  each(days.filter((d) => DATE.test(d) && d < n.date), (d) => fs.rmSync(path.join(TAKEN_DIR, d), { recursive: true, force: true }));
  let names = all.names();
  if (names.length > MAX_KEPT) {
    each(names, (id) => {
      const b = bookingOf(ctx, id);
      if (!b || (b.void ? b.date >= n.date : !(b.end <= n.ms))) return;
      all.remove(id);
      if (!b.void) mine.remove(`${b.who}-${id}`);
    });
    names = all.names();
  }
  const have = new Set(names);
  for (const list of [folder(ctx, 'ends'), folder(ctx, 'confirmed')]) {
    each(list.names().filter((id) => !have.has(id)), (id) => { if (!ID.test(id) || !all.read(id)) list.remove(id); });
  }
  // Whose-is-it entries with no booking saved. One still young may have its booking
  // saving now. An older one gets a void booking in its place first, so its booking
  // can never be saved after the entry is gone; if its booking was saved meanwhile,
  // the entry stays.
  each(mine.names().filter((name) => !have.has(name.slice(33))), (name) => {
    if (!/^[0-9a-f]{32}-[A-Za-z0-9_-]{16}$/.test(name)) return mine.remove(name);
    const id = name.slice(33);
    let entry = null;
    try { entry = mine.read(name); } catch { /* unreadable: as an old one */ }
    if (entry && Number(entry.at) > Date.now() - GRACE) return;
    const date = entry && typeof entry.date === 'string' && DATE.test(entry.date) ? entry.date : n.date;
    if (!all.create(id, { id, void: true, date })) {
      const b = bookingOf(ctx, id);
      if (b && !b.void) return;
    }
    mine.remove(name);
  });
  if (first) throw first;
}

let fullSaid = 0;

const line = (text, max) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '').slice(0, max + 1);
const dayLabel = (date) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(dayNumber(date) * 86400000));
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Email the owner. Never holds up or undoes the booking: a refusal (the app's daily
 *  email limit, say) is one log line, and the booking is still in the owner's list. */
async function tell(subject, b, replyTo) {
  const url = process.env.VIBEKIT_EMAIL_URL;
  const token = process.env.VIBEKIT_AI_TOKEN;
  if (!url || !token) return; // not on VibeKit: no email, the list still has it
  const rows = [`${b.serviceName}, ${dayLabel(b.date)} at ${b.time} (${TIMEZONE})`, `Name: ${b.name}`, `Contact: ${b.contact}`];
  if (b.note) rows.push(`Note: ${b.note}`);
  const app = process.env.VIBEKIT_APP_URL;
  const html = rows.map((r) => `<p>${esc(r)}</p>`).join('') + (app ? `<p><a href="${esc(app)}">Open the app to see your bookings</a></p>` : '');
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'owner', subject, html, ...(replyTo ? { replyTo } : {}) }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) console.error(`[features] booking: the owner's email was not sent (${res.status === 429 ? 'the app\'s email limit is reached' : `answered ${res.status}`}); the booking is saved`);
  } catch (err) {
    // Never the error's own text: it can carry the address.
    console.error(`[features] booking: the owner's email was not sent (${(err && err.cause && err.cause.code) || (err && err.name) || 'error'}); the booking is saved`);
  }
}

function routes(ctx) {
  const { json, ownerOnly } = ctx;
  return {
    'GET /api/booking/open': guard.answer(json, (req, res) => {
      guard.limit(`open|${guard.clientKey(req)}`, 120, 60 * 1000);
      const q = new URL(req.url, 'http://x').searchParams;
      const service = q.has('service') ? serviceOf(q.get('service')) : SERVICES[0];
      if (!service) throw guard.fail(400, 'Pick a service from the list');
      const n = now();
      const days = [];
      for (let i = 0; i < DAYS_AHEAD; i++) {
        const day = addDays(n.date, i);
        if (slots(service, day).some((s) => s.ms >= n.ms + NOTICE * 60000)) days.push(day);
      }
      const busy = looker(ctx);
      let date = q.get('date');
      let times;
      if (date !== null) {
        if (!inWindow(date, n)) throw guard.fail(400, 'Pick a day from the list');
        times = freeTimes(busy, service, date, n);
      } else {
        // The first day that still has a free time; else the first open day, shown as full.
        date = days[0] || null;
        times = [];
        for (const day of days) {
          const free = freeTimes(busy, service, day, n);
          if (free.length) { date = day; times = free; break; }
        }
      }
      json(res, { timezone: TIMEZONE, today: n.date, services: SERVICES.map((s) => ({ id: s.id, name: s.name, minutes: s.minutes })), days, service: service.id, date, times }, 200, guard.PRIVATE);
    }),

    'POST /api/booking/book': guard.answer(json, async (req, res) => {
      guard.limit(`book|${guard.clientKey(req)}`, 5, 10 * 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      const hash = whoOf(ctx, req);
      if (!hash) throw guard.fail(400, 'This device could not be recognised. Reload the page and try again.');
      const service = serviceOf(body.service);
      if (!service) throw guard.fail(400, 'Pick a service from the list');
      const n = now();
      const { date, time } = body;
      const slot = inWindow(date, n) && typeof time === 'string' && HHMM.test(time) ? slots(service, date).find((s) => s.min === toMin(time)) : null;
      if (!slot) throw guard.fail(400, 'Pick a time from the list');
      if (slot.ms < n.ms + NOTICE * 60000) throw guard.fail(409, 'That time is too soon now. Pick a later one.');
      const name = line(body.name, 80);
      const contact = line(body.contact, 120);
      const note = line(body.note, 500);
      if (!name) throw guard.fail(400, 'Add your name');
      if (name.length > 80) throw guard.fail(400, 'Your name is too long');
      if (contact.length < 5) throw guard.fail(400, 'Add an email or phone number, so you can be reached');
      if (contact.length > 120) throw guard.fail(400, 'That email or phone number is too long');
      if (note.length > 500) throw guard.fail(400, 'The note is too long. Keep it under 500 characters.');
      // A soft cap: two asks at the same moment can both pass it. A new device key
      // or account starts at 0 anyway, so the per-address rate limit above is the
      // real bound, and an exact count would need a lock the disk cannot give.
      const open = minesOf(ctx, hash, n).filter((b) => !endOf(ctx, b.id));
      if (open.length >= MAX_OPEN) throw guard.fail(409, `You already have ${MAX_OPEN} bookings coming up. Cancel one to book another.`);

      // The hard cap. Two asks at the last free place can both pass it: a few over,
      // never without bound.
      const all = folder(ctx, 'bookings');
      if (all.names().length >= MAX_BOOKINGS) {
        try {
          sweep(ctx, n, 60 * 1000);
        } catch (err) {
          console.error('[features] booking: old bookings were not cleared this time:', err && err.message);
        }
        if (all.names().length >= MAX_BOOKINGS) {
          if (Date.now() - fullSaid > 60 * 60 * 1000) {
            fullSaid = Date.now();
            console.error(`[features] booking: ${MAX_BOOKINGS} bookings are kept, the most there can be: new ones are refused until some are over`);
          }
          throw guard.fail(503, 'This app is taking no more bookings for now. Try again later.');
        }
      }

      const id = crypto.randomBytes(12).toString('base64url');
      const taken = () => guard.fail(409, 'That time was just taken. Pick another.');
      // Its time first, part by part, then the booking. If a part is someone's, the
      // parts already claimed are given back by marking this booking void.
      const tops = topLocks(ctx, date);
      let holding = false;
      for (const cell of cellsOf(slot.min, service.minutes)) {
        if (!claim(ctx, date, cell, id, tops.get(cell))) {
          if (holding) all.create(id, { id, void: true, date });
          throw taken();
        }
        holding = true;
      }
      const b = {
        id, who: hash,
        service: service.id, serviceName: service.name, minutes: service.minutes,
        date, time, start: slot.ms, end: slot.ms + service.minutes * 60000,
        name, contact, note, made: new Date().toISOString(),
      };
      const mineName = `${hash}-${id}`;
      folder(ctx, 'mine').create(mineName, { at: Date.now(), date });
      // False only when this took so long its parts or its entry were found unfinished and voided.
      if (!all.create(id, b)) {
        folder(ctx, 'mine').remove(mineName);
        throw taken();
      }
      try {
        sweep(ctx, n, 60 * 60 * 1000);
      } catch (err) {
        console.error('[features] booking: old bookings were not cleared this time:', err && err.message);
      }
      tell(`New booking: ${service.name}, ${dayLabel(date)} at ${time}`, b, EMAIL.test(contact) ? contact : null);
      json(res, { booking: view(b, 'pending') }, 201, guard.PRIVATE);
    }),

    'GET /api/booking/mine': guard.answer(json, (req, res) => {
      const hash = whoOf(ctx, req);
      const list = hash ? minesOf(ctx, hash, now()) : [];
      json(res, { bookings: list.sort(bySoonest).map((b) => view(b, statusOf(ctx, b))) }, 200, guard.PRIVATE);
    }),

    'POST /api/booking/cancel': guard.answer(json, async (req, res) => {
      guard.limit(`cancel|${guard.clientKey(req)}`, 20, 10 * 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      const hash = whoOf(ctx, req);
      const b = hash ? bookingOf(ctx, body.id) : null;
      if (!b || b.void || b.who !== hash) throw guard.fail(404, 'That booking was not found');
      const gone = () => guard.fail(409, 'That booking can no longer be cancelled');
      if (b.start <= Date.now() || endOf(ctx, b.id)) throw gone();
      if (!folder(ctx, 'ends').create(b.id, { status: 'cancelled', at: Date.now() })) throw gone();
      if (folder(ctx, 'confirmed').read(b.id)) tell(`Cancelled: ${b.serviceName}, ${dayLabel(b.date)} at ${b.time}`, b, null);
      json(res, { booking: view(b, 'cancelled') }, 200, guard.PRIVATE);
    }),

    'GET /api/booking/all': ownerOnly(guard.answer(json, (req, res) => {
      const n = now();
      const ended = new Set(folder(ctx, 'ends').names());
      const confirmed = new Set(folder(ctx, 'confirmed').names());
      const list = folder(ctx, 'bookings').names().filter((id) => !ended.has(id)).map((id) => bookingOf(ctx, id))
        .filter((b) => b && !b.void && b.end > n.ms);
      json(res, { timezone: TIMEZONE, bookings: list.sort(bySoonest).map((b) => view(b, confirmed.has(b.id) ? 'confirmed' : 'pending')) }, 200, guard.PRIVATE);
    })),

    'POST /api/booking/decide': ownerOnly(guard.answer(json, async (req, res) => {
      const body = await guard.readSmall(req, MAX_BODY);
      if (body.status !== 'confirmed' && body.status !== 'declined') throw guard.fail(400, 'Confirm or decline it');
      const b = bookingOf(ctx, body.id);
      if (!b || b.void) throw guard.fail(404, 'That booking was not found');
      const answer = (s) => json(res, { booking: view(b, s) }, 200, guard.PRIVATE);
      const settle = (s) => {
        if (s === body.status) return answer(s);
        throw guard.fail(409, `That booking was already ${s}`);
      };
      const ended = endOf(ctx, b.id);
      if (ended) return settle(ended);
      if (body.status === 'declined') {
        if (folder(ctx, 'ends').create(b.id, { status: 'declined', at: Date.now() })) return answer('declined');
        return settle(endOf(ctx, b.id) || 'declined');
      }
      folder(ctx, 'confirmed').create(b.id, { at: Date.now() }); // already there is fine
      // A cancel that landed meanwhile wins: its person was told it is cancelled.
      const late = endOf(ctx, b.id);
      if (late) return settle(late);
      return answer('confirmed');
    })),
  };
}

module.exports = { routes };
