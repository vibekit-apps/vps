// plans: paid plans or a one-time unlock, by card, for people with an account.
// The plans and their prices are in features/plans/list.js: edit that file, not this one.
//
//   GET  /api/plans/me                         -> { plans, currency, accounts, open, signedIn,
//                                                   plan, owned, subscription, pending }
//   POST /api/plans/checkout  { plan, back? }  -> { url }   send the browser there to pay;
//                                                 `back` is the page path to return to
//   POST /api/plans/confirm   { sessionId? }   -> { paid, wait, ...the same as /me }
//   POST /api/plans/cancel                     -> the same as /me
//
// Gate paid content on the server, from any route of the app (the page only shows):
//
//   const plans = require('./features/plans/server');
//   if (!plans.paidPlan(req)) return json(res, { error: 'This is for paid plans' }, 402);
//   plans.has(req, 'pro')     // true when this person holds that exact plan
//
// paidPlan(req) is the id of the plan this person has paid for (their running
// subscription, else the unlock they bought last), or null. It is not a promise:
// it answers at once from what is saved and, when that is getting old (15
// minutes for a paid subscription, 1 minute for anything pending), asks payments
// again in the background. A cancelled plan stops at the end time saved for it,
// whether or not payments has said so yet. Null too while this flag is off.
//
// Needs the sign-in flag: a plan belongs to an account. With sign-in off, /me
// says accounts: false and the other routes refuse in plain words. The money goes
// to the Stripe account the owner connects from the chat ("Connect Stripe"),
// through VibeKit payments: the platform gives every app VIBEKIT_PAYMENTS_URL and
// VIBEKIT_AI_TOKEN, so there is no Stripe key to set, no Price ID to make and no
// webhook to point anywhere. Never ask the owner for a key. Until Stripe is
// connected /me says open: false (asked of payments on every read, never a
// switch in code) and a checkout answers "not open yet".
//
// The rules, the same as the saas starter's lib/billing.js:
// - Nobody pays twice. A person has at most one checkout that can still be paid,
//   and none while a subscription of theirs has not ended (active, a payment on
//   its way, or one Stripe is still retrying). Starting a checkout first closes
//   the earlier one at Stripe; one that was paid in the meantime is settled
//   instead and no new checkout opens. A plan change is therefore cancel, then
//   buy again once it has ended. A one-time plan is bought once.
// - A checkout or a subscription payments cannot find any more has not ended: the
//   owner may have connected another Stripe account since, and the first one can
//   still take this person's money. It keeps its hold at any age and is marked
//   lost. The log says so once, with the files to look at: the owner checks it in
//   the old Stripe account, then deletes that checkout's files to release it.
// - A plan is granted only for a checkout this person started that payments says
//   is theirs, finished, at the price it was opened at, and paid; for a
//   subscription, one that is active with the money arrived (the checkout is
//   paid, or the subscription's latest invoice is). A bank debit can finish days
//   before the money lands, so until then the person is linked to it (no second
//   plan on top) and the plan is granted once it is paid.
// - The return page confirms right away (/confirm), and /me and paidPlan confirm
//   again for a checkout still pending, so a payer who never reaches the return
//   page still gets the plan.
// - Cancel ends the subscription at the end of the period already paid for.
// A refund the owner makes in Stripe does not take back a one-time plan: delete
// that record's file to do so.
//
// Saved one file per checkout a person started (guard.records), never one shared
// file, so two copies of the app (a deploy runs two for a moment) cannot undo
// each other's save:
//   lib/data/plans/checkouts/<hash of the account id>/c<n><save>.json
//   { plan, price, currency, every, at, state, id, subscriptionId, status, granted, renewsAt, endsAt, lost, claim }
// <n> is the checkout's number and <save> counts its saves, as 9 digits:
// c1000000000.json is checkout 1 as first saved, c1000000003.json after its third
// change. Every save is a new file, made with a create that only one copy can win,
// and the save before it is deleted after. So of two copies changing the same
// checkout from the same save, one wins and the other saves nothing; and a new
// checkout takes the next number the same way, which keeps it to one at a time.
// The highest save is the record, and the file itself is the grant.
// state: opening (being made) > open (can be paid) > owned (a one-time plan, paid)
// or linked (a subscription that has not ended; granted says whether it is paid)
// or waiting (finished, the money still on its way) or void (came to nothing).
// lost: payments could not find it when last asked. claim: a random word its
// opener put in the first save, to know the checkout as its own later.
'use strict';

const crypto = require('crypto');
const guard = require('./guard');
const list = require('./list');

const MAX_BODY = 1024;
const OPENING_MS = 2 * 60 * 1000;             // a checkout still "being made" after this was abandoned
const WAITING_MS = 14 * 24 * 60 * 60 * 1000;  // a one-time payment payments still reports as not arrived by then never will
const RECHECK_PENDING_MS = 60 * 1000;         // how often a read asks payments about something unsettled
const RECHECK_PAID_MS = 15 * 60 * 1000;       // and about a paid subscription (it may have ended)
const KEEP_VOID = 10;                         // dead checkouts kept per account; older ones are deleted
const PLAN_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const CHECKOUT_ID = /^cs_[A-Za-z0-9_]{1,250}$/;
const BACK = /^\/[A-Za-z0-9\-._~/]{0,199}$/;
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i; // no port: checkout returns to the app's own https address
const EVERY = new Set(['month', 'year', 'once']);
// Stripe states a subscription never comes back from. Every other state,
// including unpaid, paused and any new one, can still take money, so the person
// stays linked to it and cannot buy a second plan on top.
const ENDED = new Set(['canceled', 'incomplete_expired']);

const NO_ACCOUNTS = 'Paid plans need accounts, and this app has none yet.';
const NOT_OPEN = 'Paid plans are not open yet. Please check back soon.';
const ALREADY = 'You already have a plan. To change it, cancel it first: you can pick another once it has ended.';
const PROCESSING = 'Your first payment is still being processed. Check back in a moment.';
const NOT_ARRIVED = 'A payment for your plan has not arrived yet. Check back soon.';
const ENDING = 'Your plan is just ending. Try again in a moment.';
const ON_ITS_WAY = 'Your payment is on its way. This unlocks as soon as it arrives.';
const EARLIER = 'An earlier checkout of yours is not finished yet. Try again in a moment.';
const LOST = 'An earlier checkout of yours cannot be checked. Ask the app\'s owner to look.';
const NOT_SAVED = 'That could not be saved just now. Try again.';
const unreached = () => guard.fail(502, 'Checkout could not be reached. Try again in a moment.');

// ---- the plans (features/plans/list.js). A plan that cannot be sold is left out, with a line in the log. ----
const currency = /^[a-z]{3}$/i.test(String(list && list.currency)) ? String(list.currency).toLowerCase() : 'usd';
const plans = [];
for (const p of Array.isArray(list && list.plans) ? list.plans : []) {
  const ok = p && typeof p.id === 'string' && PLAN_ID.test(p.id) && !plans.some((x) => x.id === p.id)
    && typeof p.name === 'string' && p.name.trim() && p.name.trim().length <= 80
    && Number.isInteger(p.price) && p.price >= 50 && p.price <= 99999999 && EVERY.has(p.every);
  if (!ok) {
    console.error('[features] plans: a plan in features/plans/list.js was left out (it needs its own id, a name, a price in cents of at least 50, and every: month, year or once):', p && p.id);
    continue;
  }
  plans.push({
    id: p.id,
    name: p.name.trim(),
    price: p.price,
    every: p.every,
    about: typeof p.about === 'string' ? p.about.trim().slice(0, 200) : '',
    perks: Array.isArray(p.perks) ? p.perks.filter((x) => typeof x === 'string' && x.trim()).slice(0, 12).map((x) => x.trim().slice(0, 120)) : [],
  });
}

let kept = null; // the loader's ctx, kept by routes(). Null while this flag is off.

const accounts = () => !!kept && typeof kept.userFor === 'function'; // the sign-in flag sets ctx.userFor
const who = (req) => (accounts() ? kept.userFor(req) : null);
/** True while the agent is looking as the owner: nothing is saved then, and nothing is changed at Stripe. */
const look = () => !!(kept && kept.store && typeof kept.store.isReadOnly === 'function' && kept.store.isReadOnly());

function signedIn(req) {
  if (!accounts()) throw guard.fail(409, NO_ACCOUNTS);
  const user = kept.userFor(req);
  if (!user || !user.id) throw guard.fail(401, 'Sign in first.');
  return user;
}

// ---- VibeKit payments ----

/** One call: { status, data }. status 0 = not on VibeKit, -1 = no answer in time. Never throws. */
async function payments(path, { body, timeoutMs = 10000 } = {}) {
  const base = process.env.VIBEKIT_PAYMENTS_URL;
  const token = process.env.VIBEKIT_AI_TOKEN;
  if (!base || !token) return { status: 0, data: null };
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return { status: -1, data: null };
  }
}

/** Has the owner connected Stripe? Asked now, every time. */
async function checkoutOpen() {
  const { status, data } = await payments('/status', { timeoutMs: 3000 });
  return status === 200 && !!data && data.connected === true;
}

const subscriptionView = (data) => ({
  active: data.active === true,
  status: String(data.status || ''),
  invoicePaid: data.latestInvoicePaid === true, // the money for its latest invoice has arrived
  renewsAt: data.cancelAtPeriodEnd ? null : data.currentPeriodEnd || null,
  endsAt: data.cancelAtPeriodEnd ? data.currentPeriodEnd || null : null, // when a cancelled plan stops
});

/**
 * The subscription as payments reports it. Null when payments cannot find it:
 * that is not an end (the owner may have connected another Stripe account since,
 * and the first one can still bill this person), so what is saved stands. Throws
 * when payments gave no answer.
 */
async function subscription(id, timeoutMs) {
  const { status, data } = await payments(`/subscription/${encodeURIComponent(id)}`, { timeoutMs });
  if (status === 404) return null;
  if (status !== 200 || !data) throw unreached();
  return subscriptionView(data);
}

// ---- what is saved ----

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const book = (user) => guard.records(kept.store, 'plans', 'checkouts', sha(String(user.id)));
// A record's name: "c", the checkout's number, then the number of this save of it as 9 digits.
const SAVES = 1e9;
const SAVED = /^c([1-9]\d{0,14})(\d{9})$/;
const nameOf = (n, rev) => `c${n}${String(rev).padStart(9, '0')}`;

const VOID = { state: 'void', granted: false };
const isLinked = (r) => r.state === 'linked';
const unsettled = (r) => r.state === 'opening' || r.state === 'open' || r.state === 'waiting';

/** The saves on the disk: checkout number -> the numbers of its saves, lowest first. */
function saves(recs) {
  const out = new Map();
  for (const name of recs.names()) {
    const m = SAVED.exec(name);
    if (!m) continue;
    const n = Number(m[1]);
    out.set(n, [...(out.get(n) || []), Number(m[2])]);
  }
  for (const revs of out.values()) revs.sort((a, b) => a - b);
  return out;
}

/** Every checkout this account started, oldest first: of each, its highest save. */
function rows(user) {
  const recs = book(user);
  for (let tries = 0; tries < 20; tries += 1) {
    const out = [];
    let moved = false;
    for (const [n, revs] of saves(recs)) {
      const rev = revs[revs.length - 1];
      const rec = recs.read(nameOf(n, rev));
      // Saved again, or deleted, since the names were listed: list them again.
      if (rec === null) { moved = true; break; }
      if (typeof rec === 'object') out.push(Object.assign(rec, { n, rev }));
    }
    if (moved) continue;
    out.sort((a, b) => a.n - b.n);
    // Only the newest checkout can still come to something: a new one starts only
    // once every earlier one is owned or void, and under a newer one those two
    // never change. An earlier one that says otherwise was saved by a copy that
    // had fallen far behind: it counts as the void it was.
    for (const rec of out.slice(0, -1)) if (rec.state !== 'owned' && rec.state !== 'void') Object.assign(rec, VOID);
    return out;
  }
  throw guard.fail(503, 'Unavailable for a moment: try again shortly');
}

/**
 * Save a change to one checkout, unless it was saved by someone else since `rec`
 * was read (the other copy of the app, settling the same checkout): theirs
 * stands then. Answers the record as it is now.
 *
 * The check and the save are one step. The change is saved as the save after the
 * one `rec` was read from, under that save's own name, with a create that only one
 * caller can win: whoever read the same save and comes second finds the name taken
 * and saves nothing. Nothing is locked and no file is ever half written, so a copy
 * that stops midway leaves at most the save before behind, which is still whole
 * and which the next change deletes.
 */
function change(user, rec, patch) {
  const recs = book(user);
  const next = rec.rev + 1;
  if (next < SAVES) recs.create(nameOf(rec.n, next), { ...rec, ...patch, rev: next, checkedAt: Date.now() });
  // Read it again, won or not: the highest save is the record. Every save below it
  // is deleted, and never the highest, so the highest only ever goes up. (A copy
  // far behind can still be given a name below it, one whose save was deleted
  // since. That file is never read as the record, and it is deleted here too.)
  const now = rows(user).find((r) => r.n === rec.n) || null;
  if (now) for (const rev of saves(recs).get(rec.n) || []) if (rev < now.rev) recs.remove(nameOf(rec.n, rev));
  return now;
}

/** A cancelled plan's paid time is up. Payments may say so a little later, or not answer at all. */
const over = (r, now) => typeof r.endsAt === 'string' && Date.parse(r.endsAt) <= now;
/** A subscription that is paid for now. */
const running = (r, now) => r.granted === true && !over(r, now);

/** What this account holds now, from its saved checkouts. */
function holds(all, now = Date.now()) {
  const sub = all.filter(isLinked).pop() || null;
  const owned = [...new Set(all.filter((r) => r.state === 'owned').map((r) => r.plan))];
  const paid = !!sub && running(sub, now);
  return {
    plan: paid ? sub.plan : owned.length ? owned[owned.length - 1] : null,
    owned,
    // Listed until payments says it ended, also past its end time: it still holds the place.
    // ended: its paid time is up, by this server's clock (the page never judges the time itself).
    subscription: sub ? { plan: sub.plan, active: paid, ended: over(sub, now), status: sub.status || '', renewsAt: sub.renewsAt || null, endsAt: sub.endsAt || null } : null,
    // Money on its way: a finished one-time checkout, or a subscription, not paid yet.
    pending: all.some((r) => r.state === 'waiting') || (!!sub && sub.granted !== true),
  };
}

// ---- settling a checkout against payments ----

/**
 * The change to save when payments cannot find a checkout (`what` is 'checkout')
 * or its subscription. That is no answer, not an end, at any age: the owner may
 * have connected another Stripe account since, and the first one may have been
 * paid, or can still bill this person. So the record stands, keeps its hold and
 * is marked lost, until payments answers again or the owner deletes its files.
 * The owner is told in the log, the first time only (`told`: the log has it already).
 */
function lost(user, rec, what, id, told = rec.lost === true) {
  if (!told) {
    console.error(`[features] plans: payments cannot find ${what} ${id} any more (checkout number ${rec.n} of its account). It keeps its hold, so that person cannot start another checkout. `
      + 'If another Stripe account was connected since, check it in the old Stripe account, then delete '
      + `lib/data/plans/checkouts/${sha(String(user.id))}/c${rec.n}?????????.json (c${rec.n}, then 9 digits) to release it.`);
  }
  return { lost: true };
}
/** Payments answered: a record marked lost is not lost any more. */
const FOUND = { lost: false };

/**
 * What a checkout that has an id comes to now, as the change to save: {} while it
 * can still be paid, VOID when it never grants anything, else its new state. One
 * payments cannot find, or whose subscription it cannot find: see lost().
 * Throws when payments gave no answer, so it is kept and asked about again.
 */
async function outcome(user, rec, timeoutMs) {
  const { status, data: c } = await payments(`/checkout/${encodeURIComponent(rec.id)}`, { timeoutMs });
  if (status === 404) return lost(user, rec, 'checkout', rec.id);
  if (status !== 200 || !c) throw unreached();
  const meta = c.metadata || {};
  const mode = rec.every === 'once' ? 'payment' : 'subscription';
  if (meta.userId !== String(user.id) || meta.plan !== rec.plan || c.mode !== mode) return VOID;
  if (c.status === 'open') return {};
  if (c.status !== 'complete' || c.amountTotal !== rec.price || String(c.currency || '').toLowerCase() !== rec.currency) return VOID;
  if (mode === 'payment') {
    if (c.paid === true) return { state: 'owned' };
    return Date.now() - rec.at > WAITING_MS ? VOID : { state: 'waiting' };
  }
  if (!c.subscriptionId) return VOID;
  // Granted only when the money arrived and the subscription is active. Until
  // then it is linked: it can still charge them, so no second plan on top.
  const sub = await subscription(c.subscriptionId, timeoutMs);
  // Payments cannot find it. The checkout did finish, so the person is linked to
  // that subscription, not granted, and its id is kept to ask about again.
  // (Logged even if the checkout was lost before: it was found, this was not.)
  if (!sub) return { state: 'linked', subscriptionId: c.subscriptionId, status: '', granted: false, ...lost(user, rec, 'subscription', c.subscriptionId, false) };
  if (ENDED.has(sub.status)) return VOID;
  return {
    state: 'linked',
    subscriptionId: c.subscriptionId,
    status: sub.status,
    granted: sub.active && (c.paid === true || sub.invoicePaid),
    renewsAt: sub.renewsAt,
    endsAt: sub.endsAt,
  };
}

/** Is it time to ask payments about this checkout again? */
function due(rec, now) {
  const age = now - (rec.checkedAt || 0);
  if (rec.state === 'opening') return now - (rec.at || 0) > OPENING_MS;
  if (rec.state === 'open' || rec.state === 'waiting') return age > RECHECK_PENDING_MS;
  if (rec.state === 'linked') {
    if (rec.granted !== true) return age > RECHECK_PENDING_MS;
    // Its paid time is up: asked at once, then every minute until payments says it ended.
    if (over(rec, now)) return (rec.checkedAt || 0) < Date.parse(rec.endsAt) || age > RECHECK_PENDING_MS;
    return age > RECHECK_PAID_MS;
  }
  return false; // owned and void are never asked about
}

/**
 * Bring one saved checkout up to date. `force` asks payments whatever its age;
 * `close` first closes a checkout that can still be paid (one paid in the
 * meantime is settled instead).
 */
async function settle(user, rec, { force = false, close = false, timeoutMs = 3000 } = {}) {
  if (rec.state === 'opening') {
    if (due(rec, Date.now())) change(user, rec, VOID);
    return;
  }
  if (!unsettled(rec) && !isLinked(rec)) return;
  if (!force && !due(rec, Date.now())) return;
  if (isLinked(rec)) {
    // A plan already granted stays while a renewal is still settling; one whose
    // payment is on its way or being retried stays linked, not granted.
    // One payments cannot find stands as it is, marked lost.
    const sub = await subscription(rec.subscriptionId, timeoutMs);
    change(user, rec, !sub ? lost(user, rec, 'subscription', rec.subscriptionId) : ENDED.has(sub.status) ? { ...VOID, ...FOUND, status: sub.status }
      : { ...FOUND, status: sub.status, granted: sub.active && (rec.granted === true || sub.invoicePaid), renewsAt: sub.renewsAt, endsAt: sub.endsAt });
    return;
  }
  if (close && rec.state === 'open') {
    const { status, data } = await payments(`/checkout/${encodeURIComponent(rec.id)}/expire`, { body: {}, timeoutMs });
    if (status === 404) {
      // Payments cannot find it, so it was not closed: it keeps its hold.
      change(user, rec, lost(user, rec, 'checkout', rec.id));
      return;
    }
    if (status !== 200 || !data) throw unreached();
    if (data.status === 'expired') {
      change(user, rec, { ...VOID, ...FOUND });
      return;
    }
  }
  change(user, rec, { ...FOUND, ...(await outcome(user, rec, timeoutMs)) });
}

/** Bring all of an account's checkouts up to date. False when payments could not be reached for one of them (it is kept as it was). */
async function settleAll(user, options) {
  if (look()) return true;
  let reached = true;
  for (const rec of rows(user)) {
    try {
      await settle(user, rec, options);
    } catch (err) {
      if (!err || err.status !== 502) throw err;
      reached = false;
    }
  }
  return reached;
}

// One piece of work per account at a time in this process. Across two copies of
// the app the creates are what hold: of a checkout's number, and of each save.
const turns = new Map();
function inTurn(user, work) {
  const key = String(user.id);
  const run = (turns.get(key) || Promise.resolve()).then(work);
  const tail = run.catch(() => { /* the caller has the error */ });
  turns.set(key, tail);
  tail.then(() => { if (turns.get(key) === tail) turns.delete(key); });
  return run;
}

/**
 * Close at Stripe a checkout that was made but is saved nowhere. Nobody was given
 * its address. Asked a few times; if payments never says it is closed, the log
 * names it for the owner.
 */
async function closeSpare(id) {
  for (let tries = 0; tries < 3; tries += 1) {
    const { status, data } = await payments(`/checkout/${encodeURIComponent(id)}/expire`, { body: {} });
    if (status === 200 && data && data.status === 'expired') return;
  }
  console.error(`[features] plans: checkout ${id} was made, is saved nowhere and could not be closed. Nobody was sent to it. Close it in the Stripe dashboard, or leave it: Stripe closes it by itself within a day.`);
}

/** Start a checkout for `plan` so that only one can ever be paid. Answers the address to pay at. */
async function openCheckout(user, plan, returnTo) {
  // Close the earlier checkout first, and learn whether a plan has ended since the last look.
  if (!(await settleAll(user, { force: true, close: true, timeoutMs: 10000 }))) throw unreached();
  const all = rows(user);
  const stands = all.find(unsettled);
  if (stands) throw guard.fail(409, stands.lost === true ? LOST : stands.state === 'waiting' ? ON_ITS_WAY : EARLIER);
  const sub = all.find(isLinked);
  if (sub) throw guard.fail(409, sub.lost === true ? LOST : over(sub, Date.now()) ? ENDING : sub.granted === true ? ALREADY : sub.status === 'incomplete' ? PROCESSING : NOT_ARRIVED);
  if (plan.every === 'once' && all.some((r) => r.state === 'owned' && r.plan === plan.id)) throw guard.fail(409, 'You already have this.');

  // The next number, taken with a create only one caller can win: of two copies
  // of the app starting a checkout for this person at once, one stops here.
  const now = Date.now();
  const recs = book(user);
  const last = all.length ? all[all.length - 1] : null;
  const rec = {
    n: (last ? last.n : 0) + 1,
    userId: String(user.id), plan: plan.id, price: plan.price, currency, every: plan.every,
    at: now, state: 'opening', id: null, rev: 0, checkedAt: now, claim: crypto.randomBytes(8).toString('hex'),
  };
  if (!recs.create(nameOf(rec.n, 0), rec)) throw guard.fail(409, EARLIER);
  // Winning the name is not enough: it is free again once another copy took this
  // number and saved it on (the first save is deleted then). So everything is
  // read again, and this goes on only if the newest checkout is this first save,
  // with this claim. Nothing has been asked of payments yet.
  const again = rows(user);
  const mine = again[again.length - 1];
  const claimed = !!mine && mine.n === rec.n && mine.rev === 0 && mine.claim === rec.claim;
  if (!claimed) {
    // The first save just made comes off again: it is ours while it carries this
    // claim, and under a later save of that number it is never read.
    const top = again.find((r) => r.n === rec.n);
    if (top && (top.rev > 0 || top.claim === rec.claim)) recs.remove(nameOf(rec.n, 0));
    throw guard.fail(409, EARLIER);
  }

  const { status, data } = await payments('/checkout', {
    body: {
      mode: plan.every === 'once' ? 'payment' : 'subscription',
      items: [{ name: plan.name, amount: plan.price, currency, quantity: 1, ...(plan.every === 'once' ? {} : { interval: plan.every }) }],
      // The platform adds session_id to the return address itself.
      successUrl: `${returnTo}?vk-plans=paid`,
      cancelUrl: `${returnTo}?vk-plans=back`,
      customerEmail: user.email,
      metadata: { userId: String(user.id), plan: plan.id },
    },
  });
  if (status !== 200 || !data || !CHECKOUT_ID.test(String(data.id || '')) || typeof data.url !== 'string') {
    change(user, rec, VOID);
    // 0: not on VibeKit. 409: the owner has not connected Stripe, or it is not ready to charge.
    if (status === 0 || status === 409) throw guard.fail(409, NOT_OPEN);
    console.error(`[features] plans: payments checkout answered ${status}: ${(data && data.error) || 'no checkout'}`);
    throw unreached();
  }
  const tracked = (r) => !!r && r.n === rec.n && r.state === 'open' && r.id === data.id;
  if (!tracked(change(user, rec, { state: 'open', id: data.id }))) {
    // It took over OPENING_MS, so a look at it meanwhile gave it up as abandoned.
    // Void is final (the next checkout may be under way already), so the one
    // payments just made is closed unpaid and never handed out. The log line in
    // closeSpare needs a stall of over two minutes mid-checkout and payments
    // failing the close.
    await closeSpare(data.id);
    throw guard.fail(409, EARLIER);
  }
  // Dead checkouts pile up one per try: keep the newest few. The highest number is never deleted (the next one counts from it).
  const dead = all.filter((r) => r.state === 'void');
  const extra = dead.slice(0, Math.max(0, dead.length - KEEP_VOID));
  if (extra.length) {
    const onDisk = saves(recs);
    for (const old of extra) for (const rev of onDisk.get(old.n) || []) recs.remove(nameOf(old.n, rev));
  }
  return data.url;
}

/** Cancel the account's subscription at the end of the period it paid for. */
async function cancelPlan(user) {
  if (!(await settleAll(user, { force: true, timeoutMs: 10000 }))) throw unreached();
  const sub = rows(user).filter(isLinked).pop();
  if (!sub) throw guard.fail(409, 'You have no plan to cancel.');
  // Stripe cannot cancel that at the period end, and it ends by itself (charging nothing) if that payment fails.
  if (sub.status === 'incomplete') throw guard.fail(409, PROCESSING);
  const { status, data } = await payments(`/subscription/${encodeURIComponent(sub.subscriptionId)}/cancel`, { body: {} });
  if (status !== 200 || !data) throw unreached();
  const s = subscriptionView(data);
  const result = { ...FOUND, status: s.status, renewsAt: s.renewsAt, endsAt: s.endsAt };
  // The other copy of the app can save its own, older look at this subscription
  // first, and this save is lost then. So the result is put onto whatever save
  // won, until the record carries it: a plan that was cancelled is never left
  // saved without its end time.
  let now = sub;
  for (let tries = 0; tries < 5; tries += 1) {
    now = change(user, now, result);
    // Ended, or released by the owner, meanwhile: there is no plan left to end.
    if (!now || !isLinked(now) || now.subscriptionId !== sub.subscriptionId) return;
    if (now.status === result.status && now.renewsAt === result.renewsAt && now.endsAt === result.endsAt) return;
  }
  // Never answered as done while it is not saved. Asking again is safe: Stripe cancels the same subscription once.
  throw guard.fail(503, NOT_SAVED);
}

// ---- for the app's own routes ----

function held(req) {
  if (!kept) return null;
  try {
    const user = who(req);
    if (!user || !user.id) return null;
    const all = rows(user);
    const now = Date.now();
    // Getting old: ask payments again, without making this request wait for it.
    if (!look() && !turns.has(String(user.id)) && all.some((r) => due(r, now))) {
      inTurn(user, () => settleAll(user)).catch((err) => console.error('[features] plans: a plan could not be checked:', err && err.message));
    }
    return holds(all);
  } catch (err) {
    // Never guessed: a plan that cannot be read is not handed out.
    console.error('[features] plans: a plan could not be read:', err && err.message);
    return null;
  }
}

/** The id of the plan this request's person has paid for, or null. Not a promise. */
function paidPlan(req) {
  const mine = held(req);
  return mine ? mine.plan : null;
}

/** True when this request's person holds exactly that plan. Not a promise. */
function has(req, id) {
  const mine = held(req);
  return !!mine && (mine.plan === id || mine.owned.includes(id));
}

// ---- the routes ----

function routes(ctx) {
  kept = ctx;
  const { json } = ctx;
  const state = (user, open) => ({ plans, currency, accounts: accounts(), open, signedIn: !!user, ...holds(user ? rows(user) : []) });
  return {
    'GET /api/plans/me': guard.answer(json, async (req, res) => {
      guard.limit(`plans-me|${guard.clientKey(req)}`, 120, 60 * 1000);
      const user = who(req);
      const [open] = await Promise.all([checkoutOpen(), user && user.id ? inTurn(user, () => settleAll(user)) : null]);
      json(res, state(user, open), 200, guard.PRIVATE);
    }),
    'POST /api/plans/checkout': guard.answer(json, async (req, res) => {
      guard.limit(`plans-buy|${guard.clientKey(req)}`, 10, 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      const user = signedIn(req);
      const plan = plans.find((p) => p.id === body.plan);
      if (!plan) throw guard.fail(400, 'No such plan.');
      const host = String(req.headers.host || '');
      if (!HOST.test(host)) throw guard.fail(400, 'Checkout opens only on the app\'s own address.');
      const back = typeof body.back === 'string' && BACK.test(body.back) && !body.back.includes('//') ? body.back : '/';
      const url = await inTurn(user, () => openCheckout(user, plan, `https://${host}${back}`));
      json(res, { url }, 200, guard.PRIVATE);
    }),
    'POST /api/plans/confirm': guard.answer(json, async (req, res) => {
      guard.limit(`plans-confirm|${guard.clientKey(req)}`, 30, 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      const user = signedIn(req);
      // Only a checkout this account started is ever looked at: the id is a name for it, not a key.
      const id = body.sessionId === undefined || body.sessionId === null ? null : String(body.sessionId);
      if (id !== null && !rows(user).some((r) => r.id === id)) throw guard.fail(400, 'That checkout is not this account\'s.');
      const [open, reached] = await Promise.all([checkoutOpen(), inTurn(user, () => settleAll(user, { force: true, timeoutMs: 10000 }))]);
      const now = state(user, open);
      const rec = id === null ? null : rows(user).find((r) => r.id === id);
      const paid = rec ? rec.state === 'owned' || (isLinked(rec) && running(rec, Date.now())) : !!now.plan;
      // wait: not known yet (the money is on its way, or payments gave no answer). Ask again shortly.
      const wait = !paid && (!reached || (rec ? unsettled(rec) || isLinked(rec) : now.pending));
      json(res, { ...now, paid, wait }, 200, guard.PRIVATE);
    }),
    'POST /api/plans/cancel': guard.answer(json, async (req, res) => {
      guard.limit(`plans-cancel|${guard.clientKey(req)}`, 10, 60 * 1000);
      await guard.readSmall(req, MAX_BODY);
      const user = signedIn(req);
      await inTurn(user, () => cancelPlan(user));
      json(res, state(user, await checkoutOpen()), 200, guard.PRIVATE);
    }),
  };
}

module.exports = { routes, paidPlan, has };
