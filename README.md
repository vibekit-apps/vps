# Blank Starter

A zero-dependency Node starter: static site, JSON API, and durable storage.
No framework, no build step, no `npm install`.

## What's inside

```
blank/
  server.js          # static files from public/ + JSON API + /health
  lib/store.js       # atomic JSON storage (temp file + rename)
  lib/inbox.js       # contact/booking inbox: anyone sends, only the owner reads
  lib/guard.js       # rate limit + small-body reader for open routes
  public/index.html  # sample page: nav, hero, cards, pricing, contact form
  public/app.js      # the page's script (form post, owner's message list)
  public/styles.css  # design tokens (:root) mapped onto Pico CSS + sections
  public/fonts/      # Manrope, the page font, self-hosted (OFL licence beside it)
  public/vendor/     # Pico CSS 2.1.1 (MIT) and its license
```

## Start it locally

```bash
npm start
```

Open http://localhost:3000.

## Add an API route

Handlers live in the `routes` table in `server.js`, keyed by `"METHOD /path"`:

```js
// store (lib/store.js) is already required at the top of server.js

const routes = {
  'GET /health': (req, res) => json(res, { status: 'ok', uptime: process.uptime() }),

  'GET /api/items': (req, res) => json(res, store.read('items')),

  'POST /api/items': async (req, res) => {
    const item = await readBody(req);
    const items = [...store.read('items'), item];
    json(res, store.write('items', items), 201);
  },
};
```

Anything not matched falls through to the static files in `public/`.

The starter page's contact form posts to `POST /api/contact`. Visitors send;
only the owner reads (`GET /api/messages`, signed in through VibeKit). `server.js`
also holds a commented AI-tool route to uncomment when the app is one.

## Storage

`store.read(name, fallback)` and `store.write(name, data)` keep JSON under
`lib/data/`. Writes go to a temp file and get renamed into place, so an
interrupted write can't corrupt the file. A file that is unreadable gets
quarantined and the app keeps serving.

Good for up to a few thousand records. Past that, use a real database.
