// analytics: visits for the owner, with no cookie and no stored address.
//
//   POST /api/analytics/hit      { screen }   open to every visitor, rate limited
//   GET  /api/analytics/summary  ?days=14     the owner only
//
// A visitor is told apart for one day by a hash of their address, their browser's
// name and a random salt. The salt is made in memory when the day starts and is
// never saved, so nobody (this server after a restart included) can turn a hash
// back into a person or follow one across days. What is saved is only numbers:
// per day, how many visits, how many visitors, and how many per screen
// (lib/data/analytics.json, the last KEEP_DAYS days).
//
// Because the day's hashes live in memory, a restart during the day counts a
// returning visitor once more. Days are UTC.
'use strict';

const crypto = require('crypto');
const guard = require('./guard');

const FILE = 'analytics';
const KEEP_DAYS = 90;
const MAX_SCREENS = 40;      // different screen names kept per day; the rest count as "other"
const MAX_NAME = 60;
const MAX_SEEN = 50000;      // visitors told apart per day; past it a new one still counts as a visit
const MAX_BODY = 512;
const TOP = 8;

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// The day's salt and the hashes seen under it. Memory only, by design.
let today = { day: '', salt: null, seen: new Set() };
function isNewVisitor(req, day) {
  if (today.day !== day) today = { day, salt: crypto.randomBytes(32), seen: new Set() };
  const id = crypto.createHash('sha256').update(today.salt).update(guard.clientKey(req)).update('\n')
    .update(String(req.headers['user-agent'] || '')).digest('base64');
  if (today.seen.has(id)) return false;
  if (today.seen.size >= MAX_SEEN) return false;
  today.seen.add(id);
  return true;
}

/** A screen or path name as sent by the page, made safe to keep: one short line. */
function screenName(value) {
  const s = (typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_NAME);
  return s || '/';
}

const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
/** The saved days, whatever is in the file: { 'YYYY-MM-DD': { visits, visitors, screens } }. */
function readDays(store) {
  const saved = store.read(FILE, {});
  const days = saved && typeof saved === 'object' && saved.days && typeof saved.days === 'object' ? saved.days : {};
  const out = {};
  for (const day of Object.keys(days)) {
    const d = days[day];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !d || typeof d !== 'object') continue;
    const screens = {};
    if (d.screens && typeof d.screens === 'object') for (const k of Object.keys(d.screens)) screens[k] = count(d.screens[k]);
    out[day] = { visits: count(d.visits), visitors: count(d.visitors), screens };
  }
  return out;
}

function record(store, req, screen) {
  const now = Date.now();
  const day = dayOf(now);
  const days = readDays(store);
  const d = days[day] || { visits: 0, visitors: 0, screens: {} };
  d.visits += 1;
  if (isNewVisitor(req, day)) d.visitors += 1;
  const known = Object.prototype.hasOwnProperty.call(d.screens, screen);
  const name = known || Object.keys(d.screens).length < MAX_SCREENS ? screen : 'other';
  d.screens[name] = (Object.prototype.hasOwnProperty.call(d.screens, name) ? d.screens[name] : 0) + 1;
  days[day] = d;
  const oldest = dayOf(now - (KEEP_DAYS - 1) * 864e5);
  const kept = {};
  for (const k of Object.keys(days).sort()) if (k >= oldest && k <= day) kept[k] = days[k];
  store.write(FILE, { days: kept });
}

function summary(store, wanted) {
  const n = Math.min(KEEP_DAYS, Math.max(1, Number.isInteger(wanted) ? wanted : 14));
  const days = readDays(store);
  const now = Date.now();
  const list = [];
  const totals = { visits: 0, visitors: 0 };
  const screens = new Map();
  for (let i = n - 1; i >= 0; i -= 1) {
    const day = dayOf(now - i * 864e5);
    const d = days[day] || { visits: 0, visitors: 0, screens: {} };
    list.push({ day, visits: d.visits, visitors: d.visitors });
    totals.visits += d.visits;
    totals.visitors += d.visitors;
    for (const k of Object.keys(d.screens)) screens.set(k, (screens.get(k) || 0) + d.screens[k]);
  }
  const top = [...screens].map(([screen, visits]) => ({ screen, visits }))
    .sort((a, b) => b.visits - a.visits || (a.screen < b.screen ? -1 : 1)).slice(0, TOP);
  // totals.visitors adds up each day's visitors: someone who came on two days counts twice.
  return { days: list, totals, top, today: dayOf(now) };
}

function routes(ctx) {
  const { json, ownerOnly, store } = ctx;
  return {
    'POST /api/analytics/hit': guard.answer(json, async (req, res) => {
      guard.limit(`hit|${guard.clientKey(req)}`, 40, 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      record(store, req, screenName(body.screen));
      json(res, { ok: true }, 200, guard.PRIVATE);
    }),
    'GET /api/analytics/summary': ownerOnly(guard.answer(json, (req, res) => {
      const days = Number(new URL(req.url, 'http://x').searchParams.get('days') || 14);
      json(res, summary(store, days), 200, guard.PRIVATE);
    })),
  };
}

module.exports = { routes };
