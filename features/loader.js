// vibekit starter-features loader
// (Keep the line above first: the platform reads it to know this app's starter
// features are wired in. Every starter's features/loader.js is a byte-for-byte
// copy of scripts/starter-features/loader.js in the VibeKit repo; check:features
// holds them equal. Plan: docs/starter-feature-flags-plan.md, VIBE-881.)
//
// What it does. At boot, and only at boot, it reads features/flags.json, loads
// the server.js of every flag that is on and reads that flag's client.js. An
// off flag's files are never loaded, and nothing under features/ is read after
// boot, so editing or deleting the folder under a running server changes
// nothing it serves until the next restart.
//
// Two server shapes:
//   - plain http route table:  const routes = { ...require('./features/loader').routes(ctx), ... };
//     (the FIRST entry, so the app's own keys win over a feature's)
//   - Express:                 require('./features/loader').mount(app, ctx);
//     (after the app's own routes, just before the static handler)
// Both serve GET /vk-features.js: `window.vkFeatures=[<on names>];` and the
// client code of on flags, sent with Cache-Control: no-store.
//
// To turn a feature on or off, set its "on" to true or false in
// features/flags.json; the next deploy restarts the app and this reads it.
'use strict';

const fs = require('fs');
const path = require('path');

// The one rule for a usable flags.json, shared with the platform
// (src/services/starter-features.ts; check:features holds the two equal).
const FLAGS_MAX_BYTES = 16384;
const FLAG_NAME = /^[a-z][a-z0-9-]{0,23}$/;
const UNUSABLE_LINE = '[features] features/flags.json is unusable (not JSON, not an object, or over 16 KB); no features loaded';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The names of the flags that are on, from flags.json's bytes, or null when the
 * file is unusable: over FLAGS_MAX_BYTES, not JSON, or not a plain object at the
 * top. In a usable file a flag is on only when its name is valid, its entry is
 * an object and its "on" is exactly true; any other entry is off.
 */
function flagsOn(buf) {
  if (buf.length > FLAGS_MAX_BYTES) return null;
  let parsed;
  try { parsed = JSON.parse(buf.toString('utf8')); } catch { return null; }
  if (!isPlainObject(parsed)) return null;
  return Object.keys(parsed).filter((name) => FLAG_NAME.test(name) && isPlainObject(parsed[name]) && parsed[name].on === true);
}

/**
 * flags.json's bytes, or null when there is no such file. Opened without
 * blocking (a FIFO or device cannot hold up boot), only a regular file is read,
 * and at most FLAGS_MAX_BYTES + 1 bytes are read whatever its size says, so a
 * file that grows while being read is still over the bound. Anything else that
 * fails (not a file, permissions, an I/O error) returns an over-bound buffer,
 * which flagsOn() calls unusable: the one warning line, and no features.
 */
function readFlagsFile(file) {
  const UNUSABLE = Buffer.alloc(FLAGS_MAX_BYTES + 1);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  } catch (e) {
    return e && e.code === 'ENOENT' ? null : UNUSABLE;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return UNUSABLE;
    const buf = Buffer.alloc(FLAGS_MAX_BYTES + 1);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } catch {
    return UNUSABLE;
  } finally {
    try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

let booted = null;

/** Everything this server serves from features/, built once. */
function boot(dir) {
  if (booted) return booted;
  const raw = readFlagsFile(path.join(dir, 'flags.json'));
  let names = raw === null ? [] : flagsOn(raw);
  if (names === null) {
    console.error(UNUSABLE_LINE);
    names = [];
  }
  const modules = [];
  const clients = [];
  for (const name of names) {
    const serverFile = path.join(dir, name, 'server.js');
    const clientFile = path.join(dir, name, 'client.js');
    // A module that throws while loading is a bug in the module (check:features
    // boots each one), so there is no try/catch here.
    if (fs.existsSync(serverFile)) modules.push(require(serverFile));
    if (fs.existsSync(clientFile)) clients.push(fs.readFileSync(clientFile, 'utf8'));
  }
  const body = [`window.vkFeatures=${JSON.stringify(names)};`, ...clients].join('\n') + '\n';
  const serveClient = (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  booted = { names, modules, serveClient };
  return booted;
}

/** Plain http starters: a route table of every on module's routes(ctx), plus GET /vk-features.js. */
function routes(ctx) {
  const b = boot(__dirname);
  const table = {};
  for (const mod of b.modules) {
    if (mod && typeof mod.routes === 'function') Object.assign(table, mod.routes(ctx));
  }
  table['GET /vk-features.js'] = b.serveClient;
  return table;
}

/** Express starters: every on module's mount(app, ctx), plus GET /vk-features.js. */
function mount(app, ctx) {
  const b = boot(__dirname);
  for (const mod of b.modules) {
    if (mod && typeof mod.mount === 'function') mod.mount(app, ctx);
  }
  app.get('/vk-features.js', b.serveClient);
  return app;
}

module.exports = { routes, mount, flagsOn, readFlagsFile, FLAGS_MAX_BYTES, FLAG_NAME, UNUSABLE_LINE };
