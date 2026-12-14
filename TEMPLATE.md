# Template: Blank

A zero-dependency Node starter. It already boots, serves, and persists — it
is a foundation to build ON, not a placeholder to delete.

## What's already built and wired (do NOT rebuild it)

```
server.js          zero-dep HTTP server: static files + JSON API + /health
lib/store.js       durable JSON storage, atomic writes (temp file + rename)
lib/owner.js       the app's owner signs in through VibeKit; ownerOnly() in server.js uses it
lib/inbox.js       the contact/booking inbox: anyone sends, only the owner reads; capped
lib/gallery.js     the photo gallery: the owner adds and removes photos, everyone sees them; capped
lib/guard.js       rateLimit(req, bucket, max, windowMs) + readSmall(req, maxBytes) for any route a visitor can reach
public/index.html  sample page: nav, hero, feature cards, gallery, pricing, contact/booking form, owner's message list
public/app.js      the page's script: the form post, the gallery, and the owner's list (textContent only)
public/styles.css  design tokens (dark + light) mapped onto Pico, the sections' own rules, the font: edit the tokens, don't re-invent
public/vendor/pico.min.css  Pico CSS 2.1.1 (MIT, LICENSE-pico.md): styles plain HTML (nav, article cards, forms, buttons); don't edit, don't swap
public/shrink-photo.js  shrinkPhoto(file): a photo small enough to upload; use it on every photo
```

## The starter page: keep what the app needs, delete the rest first

`public/index.html` is sample copy, not the app. Rewrite it for what the user asked for and
delete every section they did not:

- **Turn 1 makes it theirs:** the real name in `<title>` (the platform names the app from
  it), the nav and the `<h1>`; every word in their language (`<html lang>` too); dark or light
  (`data-theme` on `<html>`, which Pico's tokens need) and a palette for the idea, or exactly
  the colors they named. Every button and link left works, or is deleted.
- **Nav, hero, feature cards, pricing, contact/booking form.** A business site keeps most of
  them with the real words; a game, tool or tracker usually keeps none and builds its own screen,
  still styled by Pico + the tokens (`<article>` is a card, `role="button"` makes a link a button).
- **The form posts `POST /api/contact`** (`{ name, email, when?, message }`; anyone may send).
  The owner reads them with `GET /api/messages` (owner-only, newest first) and clears one with
  `DELETE /api/messages?id=…`; the page shows that list to the signed-in owner. Limits are in
  `lib/inbox.js`: 5 per visitor per 10 minutes, 1000 messages in all, a full inbox refuses
  (never deletes) new ones. For a different form (an order, a booking with more fields) copy
  `lib/inbox.js`, change its fields and collection name, and keep both limits and `ownerOnly`.
  No contact form at all: delete the form section in `index.html`, `lib/inbox.js`, and in
  `server.js` the `inbox` require and the `/api/contact` and `/api/messages` routes. Delete
  `lib/guard.js` and its `guard` require too, unless another open route uses it. `app.js` works
  without the form and the list.
- **The gallery** (a restaurant's dishes, a salon's work, a portfolio, a venue): everyone sees it
  with `GET /api/photos` (newest first, each photo at `GET /api/photo?id=…`); the signed-in owner
  gets the add form and a Remove button (`POST /api/photos` with `{ image: data URL, caption? }`
  from `shrinkPhoto`, `DELETE /api/photos?id=…`, both owner-only). Photos are files in
  `lib/data/photos`, kept across deploys; limits are in `lib/gallery.js`: 5 MB a photo, 200 in
  all, a 140-character caption. Visitors never see it while it is empty. No photos in the app:
  delete the gallery section and its nav link in `index.html`, `lib/gallery.js`, and in
  `server.js` the `gallery` require and the `/api/photos` and `/api/photo` routes. Visitors adding
  photos (a guest book, a community wall) is a different job: keep the limits, add `rateLimit`,
  and hold each new photo for the owner to approve before the list shows it.
- **Pricing is sample numbers.** Put in the real plans, or delete the section. To take payment,
  use the platform's payments (Stripe through VibeKit), never a card field of your own.
- **An AI tool** (writer, summarizer, recommender, chat): turn on the ready-made `ai` feature
  your prompt lists instead of writing the model call. Change its one system line to what the
  tool does, and keep its rate limit and size caps: every ask spends the owner's VibeKit
  credits, whoever makes it. Never name a model, never put the token in the page.

- **No dependencies, no `npm install`.** `npm start` runs it as-is. Keep it
  that way unless the app needs a package (each costs an install every build).
- **Add API routes to the `routes` table in `server.js`** (`'GET /api/items'`).
  A worked example is in the comment above it. Anything else
  falls through to `public/`.
- **What visitors leave for the owner is owner-only, even with no sign-in.**
  Bookings, orders, messages and people's names, phones and emails: wrap the
  route that lists them in `ownerOnly(...)` (example in `server.js`), never an
  open page or API. The owner's screen asks `GET /api/owner/me` and shows the
  list, or a "Sign in as owner" link to `/api/owner/start`. VibeKit confirms
  the owner and brings them back signed in: no password, no setup.
  Visitors can still send theirs (an open `POST`).
- **Persist with `lib/store.js`**, don't hand-roll `fs.writeFileSync`:
  a non-atomic write corrupts data when a container restarts
  mid-write.
- **Color lives only in the `public/styles.css` tokens** (`:root` dark,
  `:root[data-theme="light"]` light): `--bg`, `--fg`, `--card`, `--border`,
  `--accent`, `--accent-2` (`--grad` blends the two). Pico reads them as
  `--pico-*`: change a token, never Pico or a hex in the markup.
- **Keep `<header>`, `<main>` and `<footer>` as `class="container"`.** Pico
  centers a `.container` on a wide screen. Your own wrapper with a
  `max-width` needs `margin-inline: auto` too, or the page fills a phone and
  sits against the left edge of a laptop; check
  `"viewport":"desktop"` too.
- `/health` is the platform's: keep it. A non-English app
  also translates `public/vk-owner.html` and the owner messages in `server.js`.

## Where things go

| Adding | Put it in |
|---|---|
| A page | `public/*.html` |
| An API endpoint | the `routes` table in `server.js` |
| Saved data | `lib/store.js` via `store.read` / `store.write` |
| Styling | `public/styles.css` (tokens first); plain HTML gets Pico's look |
| Shared logic | a new file in `lib/` |
