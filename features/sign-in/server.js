// sign-in: visitors make an account with an email and a password, and stay
// signed in on that device. Nothing is emailed: there is no "forgot password"
// here until the app has a way to send mail.
//
//   POST /api/sign-in/signup  { email, password, name? } -> 201 { token, user }
//   POST /api/sign-in/login   { email, password }        -> { token, user }
//   POST /api/sign-in/logout                             -> { ok: true }
//   GET  /api/sign-in/me                                 -> { user }   (null when signed out)
//
// user is { id, email, name, createdAt }. The page keeps the token and sends it
// as `Authorization: Bearer <token>` (features/sign-in/client.js does both).
//
// In the app's own routes (server.js), to know who is asking:
//   const user = require('./features/sign-in/auth').userFor(req);   // null when signed out
//   if (!user) return json(res, { error: 'Sign in first' }, 401);
// Other features (favorites) find the same accounts through ctx.userFor, set below.
'use strict';

const auth = require('./auth');
const guard = require('./guard');

const MAX_BODY = 2 * 1024;
const TEN_MINUTES = 10 * 60 * 1000;

function routes(ctx) {
  const { json } = ctx;
  auth.use(ctx.store);
  ctx.userFor = auth.userFor; // every feature gets the same ctx: this is how they see who is signed in

  return {
    'POST /api/sign-in/signup': guard.answer(json, async (req, res) => {
      guard.limit(`signup|${guard.clientKey(req)}`, 5, TEN_MINUTES);
      const body = await guard.readSmall(req, MAX_BODY);
      json(res, await auth.signup(body), 201, guard.PRIVATE);
    }),

    'POST /api/sign-in/login': guard.answer(json, async (req, res) => {
      guard.limit(`login|${guard.clientKey(req)}`, 10, TEN_MINUTES);
      const body = await guard.readSmall(req, MAX_BODY);
      // Per email too, so one account cannot be guessed at from many addresses.
      guard.limit(`login|e|${String(body.email || '').trim().toLowerCase().slice(0, 200)}`, 10, TEN_MINUTES);
      json(res, await auth.login(body), 200, guard.PRIVATE);
    }),

    'POST /api/sign-in/logout': guard.answer(json, async (req, res) => {
      req.resume(); // no body is read
      await auth.logout(req);
      json(res, { ok: true }, 200, guard.PRIVATE);
    }),

    'GET /api/sign-in/me': guard.answer(json, (req, res) => {
      json(res, { user: auth.userFor(req) }, 200, guard.PRIVATE);
    }),
  };
}

module.exports = { routes };
