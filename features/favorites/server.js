// favorites: each person saves any id (an item, a post, a product) and gets their
// own list back.
//
//   GET  /api/favorites/list                 -> { ids }
//   POST /api/favorites/toggle  { id, on? }  -> { id, on, ids }   (no `on` = flip it)
//
// Whose list: the signed-in account when the app has accounts and the request
// carries its session; otherwise a random device key the page made and sends as
// `X-VK-Device` (public side: features/favorites/client.js). Only a hash of that
// key is saved, so the data files do not hold anything that opens a list.
//
// Saved one file per list (guard.records), each [ids, newest last]:
//   lib/data/favorites/accounts/<hash of the account id>.json
//   lib/data/favorites/devices/<hash of the device key>.json
// so one person's save never rewrites another's, whichever copy of the app took it
// (a deploy runs two for a moment on the same disk).
'use strict';

const crypto = require('crypto');
const guard = require('./guard');

const MAX_ID = 200;        // characters in one saved id
const MAX_EACH = 500;      // ids one person keeps; the oldest goes when a new one is added
const MAX_DEVICES = 5000;  // device lists kept (anyone can make one). An account's list is never dropped.
const SWEEP = 500;         // past the limit, this many of the longest-untouched device lists go at once,
                           // so the folder is gone through once in 500 new lists, not for every one
const MAX_BODY = 1024;
const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;

// The starter's own accounts, if it still has them (the mobile starter's lib/auth.js).
// Resolved once, here. Gone or rewritten is fine: lists then go by device key.
let libAuth = null;
try {
  libAuth = require('../../lib/auth');
} catch (err) {
  if (!err || err.code !== 'MODULE_NOT_FOUND') console.error('[features] favorites: lib/auth.js did not load, lists go by device key:', err && err.message);
}

/** The signed-in user for a request, or null: the sign-in feature's accounts (ctx.userFor), else the starter's. */
function userFor(ctx, req) {
  if (typeof ctx.userFor === 'function') return ctx.userFor(req);
  if (libAuth && typeof libAuth.userFor === 'function') return libAuth.userFor(req);
  return null;
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Where this request's list is saved: { lists, name, device }, or null when it names nobody. */
function who(ctx, req) {
  const user = userFor(ctx, req);
  if (user && user.id) return { lists: guard.records(ctx.store, 'favorites', 'accounts'), name: sha(String(user.id)), device: false };
  const device = String(req.headers['x-vk-device'] || '');
  if (!DEVICE_KEY.test(device)) return null;
  return { lists: guard.records(ctx.store, 'favorites', 'devices'), name: sha(device), device: true };
}

function listOf(mine) {
  const ids = mine.lists.read(mine.name);
  return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
}

function toggle(mine, id, want) {
  const ids = listOf(mine);
  const has = ids.includes(id);
  const on = typeof want === 'boolean' ? want : !has;
  if (on === has) return { id, on, ids };
  const next = on ? [...ids, id].slice(-MAX_EACH) : ids.filter((x) => x !== id);
  if (!next.length) {
    mine.lists.remove(mine.name); // an empty list is no file, so it takes no room
    return { id, on, ids: next };
  }
  mine.lists.write(mine.name, next);
  if (mine.device && !ids.length && mine.lists.names().length > MAX_DEVICES) {
    for (const old of mine.lists.oldest(SWEEP)) if (old !== mine.name) mine.lists.remove(old);
  }
  return { id, on, ids: next };
}

function routes(ctx) {
  const { json } = ctx;
  return {
    'GET /api/favorites/list': guard.answer(json, (req, res) => {
      const mine = who(ctx, req);
      json(res, { ids: mine ? listOf(mine) : [] }, 200, guard.PRIVATE);
    }),
    'POST /api/favorites/toggle': guard.answer(json, async (req, res) => {
      guard.limit(`toggle|${guard.clientKey(req)}`, 60, 60 * 1000);
      const body = await guard.readSmall(req, MAX_BODY);
      const mine = who(ctx, req);
      if (!mine) throw guard.fail(400, 'This device could not be recognised. Reload the page and try again.');
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id || id.length > MAX_ID) throw guard.fail(400, 'Nothing to save');
      json(res, toggle(mine, id, body.on), 200, guard.PRIVATE);
    }),
  };
}

module.exports = { routes };
