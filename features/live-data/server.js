// live-data: the server reads an outside API for the page, so an API key never
// reaches the browser and cross-site rules are not in the way.
//
//   GET /api/live-data/get?source=<name>&<param>=<value>  -> { source, at, cached, data }
//
// Only the sources listed in ./sources.js can be read. The page picks a name and
// the values that source allows; it can never name an address. Each address is
// built from the source's own https:// template, must stay on that template's
// host, is fetched without following redirects, within 8 seconds and 1 MB, and
// must answer JSON. An answer is kept in memory for the source's ttl, per
// source and address, so many visitors cost the outside API one call.
'use strict';

const guard = require('./guard');

const TIMEOUT_MS = 8000;
const MAX_BYTES = 1024 * 1024;
const DEFAULT_TTL = 60;                     // seconds
const MAX_TTL = 24 * 60 * 60;
const MAX_CACHED = 200;                     // answers kept
const MAX_CACHED_BYTES = 8 * 1024 * 1024;   // and their total size
const MAX_VALUE = 200;                      // characters in one value from the page
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const MARK = /\{([^{}]*)\}/g;

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** One listed source checked and made ready, or { broken: why }. */
function compile(s) {
  if (!s || typeof s !== 'object' || typeof s.url !== 'string') return { broken: 'it needs a url' };
  const params = {};
  for (const k of Object.keys(plain(s.params))) {
    const v = s.params[k];
    if (!NAME.test(k) || k === 'source') return { broken: `"${k}" cannot be a param name` };
    if (v !== null && typeof v !== 'string' && typeof v !== 'number') return { broken: `param "${k}" must be null or a text` };
    params[k] = v === null ? null : String(v);
  }
  const secrets = {};
  for (const k of Object.keys(plain(s.secrets))) {
    if (!NAME.test(k) || own(params, k) || typeof s.secrets[k] !== 'string' || !s.secrets[k]) return { broken: `secret "${k}" must name an environment variable, and not be a param too` };
    secrets[k] = s.secrets[k];
  }
  for (const m of s.url.matchAll(MARK)) {
    if (!own(params, m[1]) && !own(secrets, m[1])) return { broken: `{${m[1]}} is in the url but not in params or secrets` };
  }
  let base;
  try { base = new URL(s.url.replace(MARK, 'x')); } catch { return { broken: 'its url is not an address' }; }
  if (base.protocol !== 'https:') return { broken: 'its url must start with https://' };
  if (base.username || base.password) return { broken: 'its url must not carry a user name' };
  if (new URL(s.url.replace(MARK, 'y')).host !== base.host) return { broken: 'its url has a {name} in the host; the host must be fixed' };
  let header = null;
  if (s.header !== undefined) {
    const h = plain(s.header);
    if (typeof h.name !== 'string' || !/^[A-Za-z0-9-]{1,60}$/.test(h.name) || typeof h.env !== 'string' || !h.env) return { broken: 'its header needs a name and an env' };
    header = { name: h.name, env: h.env, prefix: typeof h.prefix === 'string' ? h.prefix : '' };
  }
  const ttl = Number.isFinite(s.ttl) ? Math.min(MAX_TTL, Math.max(0, s.ttl)) : DEFAULT_TTL;
  const timeoutMs = Number.isFinite(s.timeoutMs) ? Math.min(TIMEOUT_MS, Math.max(100, s.timeoutMs)) : TIMEOUT_MS;
  return { url: s.url, host: base.host, params, secrets, header, ttl, timeoutMs };
}

// The list is read once, here. A missing or broken sources.js leaves no source
// (every call answers "Unknown source"); one bad entry leaves the others working.
const sources = {};
try {
  const listed = plain(require('./sources'));
  for (const name of Object.keys(listed)) {
    if (!NAME.test(name)) { console.error(`[features] live-data: "${name}" cannot be a source name`); continue; }
    sources[name] = compile(listed[name]);
    if (sources[name].broken) console.error(`[features] live-data: source "${name}" cannot be used: ${sources[name].broken}`);
  }
} catch (err) {
  console.error('[features] live-data: sources.js did not load, so no source can be read:', err && err.message);
}

/** A value from the page that may go into an address: one short line, and not a "go up a folder". */
const usable = (v) => v.length <= MAX_VALUE && !/[\u0000-\u001f\u007f]/.test(v) && v !== '.' && v !== '..';

const notSetUp = (name, env) => {
  console.error(`[features] live-data: source "${name}" needs the environment variable ${env}`);
  return guard.fail(503, 'This source is not set up yet');
};

/** The address to fetch for this source and this request's values. Throws a 400 for anything not allowed. */
function build(name, src, query) {
  for (const key of query.keys()) {
    if (key !== 'source' && !own(src.params, key)) throw guard.fail(400, `Not allowed here: ${key.slice(0, 40)}`);
  }
  const values = {};
  for (const key of Object.keys(src.params)) {
    const given = query.get(key);
    const value = given !== null ? given : src.params[key];
    if (value === null) throw guard.fail(400, `Missing: ${key}`);
    if (value === '') continue;
    if (!usable(value)) throw guard.fail(400, `Not allowed here: ${key}`);
    values[key] = value;
  }
  for (const key of Object.keys(src.secrets)) {
    const value = process.env[src.secrets[key]];
    if (!value) throw notSetUp(name, src.secrets[key]);
    values[key] = value;
  }
  const placed = new Set();
  const text = src.url.replace(MARK, (m, key) => { placed.add(key); return own(values, key) ? encodeURIComponent(values[key]) : ''; });
  let url;
  try { url = new URL(text); } catch { throw guard.fail(400, 'That cannot be asked for'); }
  for (const key of Object.keys(values)) if (!placed.has(key)) url.searchParams.append(key, values[key]);
  // The one rule that stops this from being a way to reach other servers: https, and the listed host.
  if (url.protocol !== 'https:' || url.host !== src.host || url.username || url.password) throw guard.fail(400, 'That cannot be asked for');
  return url;
}

/** Fetch one address: JSON within the time and size limits, or a 502/504 in plain words. */
async function load(name, src, url) {
  const headers = { Accept: 'application/json', 'User-Agent': 'vibekit-app' };
  if (src.header) {
    const value = process.env[src.header.env];
    if (!value) throw notSetUp(name, src.header.env);
    headers[src.header.name] = src.header.prefix + value;
  }
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), src.timeoutMs);
  try {
    const res = await fetch(url, { headers, redirect: 'error', signal: stop.signal });
    if (!res.ok) {
      if (res.body) res.body.cancel().catch(() => {});
      throw Object.assign(guard.fail(502, 'The source answered with an error'), { upstream: res.status });
    }
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) {
          reader.cancel().catch(() => {});
          throw guard.fail(502, 'The source sent too much');
        }
        chunks.push(value);
      }
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw guard.fail(502, 'The source did not answer with JSON'); }
    return { data, size };
  } catch (err) {
    if (err && err.status) {
      if (err.upstream) console.error(`[features] live-data: source "${name}" answered ${err.upstream}`);
      throw err;
    }
    // Never the address or the error's own text: either can carry a key.
    const late = stop.signal.aborted;
    console.error(`[features] live-data: source "${name}" ${late ? 'took too long' : `could not be reached (${(err && err.cause && err.cause.code) || (err && err.name) || 'error'})`}`);
    throw guard.fail(late ? 504 : 502, late ? 'The source took too long' : 'The source could not be reached');
  } finally {
    clearTimeout(timer);
  }
}

// Both are kept per source and address: two sources may name one address and still
// differ in the header they send and in how long an answer is good for, so neither
// is ever given the other's.
const cache = new Map();    // source + address -> { data, at, expires, size }; oldest first
let cachedBytes = 0;
const pending = new Map();  // source + address -> the fetch already on its way

function keep(key, entry) {
  const drop = (k) => { cachedBytes -= cache.get(k).size; cache.delete(k); };
  if (cache.has(key)) drop(key);
  const now = Date.now();
  for (const [k, v] of cache) if (v.expires <= now) drop(k);
  cache.set(key, entry);
  cachedBytes += entry.size;
  while (cache.size > MAX_CACHED || (cachedBytes > MAX_CACHED_BYTES && cache.size > 1)) drop(cache.keys().next().value);
}

function routes(ctx) {
  const { json } = ctx;
  return {
    'GET /api/live-data/get': guard.answer(json, async (req, res) => {
      guard.limit(`get|${guard.clientKey(req)}`, 120, 60 * 1000);
      const query = new URL(req.url, 'http://x').searchParams;
      const name = query.get('source') || '';
      if (!own(sources, name)) throw guard.fail(404, 'Unknown source');
      const src = sources[name];
      if (src.broken) throw guard.fail(500, 'This source is not set up correctly');
      const url = build(name, src, query).href;
      const key = `${name} ${url}`; // a source name has no space in it, so two never make one key
      const hit = cache.get(key);
      if (hit && hit.expires > Date.now()) return json(res, { source: name, at: hit.at, cached: true, data: hit.data }, 200, guard.PRIVATE);
      let job = pending.get(key);
      if (!job) {
        job = load(name, src, url).then((got) => {
          const entry = { data: got.data, at: new Date().toISOString(), expires: Date.now() + src.ttl * 1000, size: got.size };
          if (src.ttl > 0) keep(key, entry);
          return entry;
        }).finally(() => pending.delete(key));
        pending.set(key, job);
      }
      const entry = await job;
      return json(res, { source: name, at: entry.at, cached: false, data: entry.data }, 200, guard.PRIVATE);
    }),
  };
}

module.exports = { routes };
