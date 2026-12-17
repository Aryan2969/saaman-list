# Saaman List

Ghar ki grocery list — one shared shopping list for the whole family.

Every phone opens the same link and sees the same list. Add an item on one phone and it shows up on the others by itself. No login, no app install, no sign-up. Works offline too.

**Live app:** https://saaman-list-slxaby.freebuff.site

---

## Why this app

Families usually share grocery needs on chat: messages get lost, items get bought twice, and nobody knows what is still pending. Saaman List keeps one simple list that every family member can see and edit from their own phone.

## Features

- **One shared list** — all phones see the same list, stored in a shared database.
- **Live sync** — a change on one phone appears on the others within about 3 seconds. Opening the app syncs it at once.
- **Offline first** — the app shell is cached on the phone. Without internet you can still open the list, add items, tick items, and delete items. Pending changes are saved on the phone and sent when internet returns.
- **Add items with quantity** — for example `Doodh` with `1 litre`, or `Atta` with `5 kg`.
- **Duplicate check** — the same item name cannot be added twice (checked on the server too, so two phones cannot both add `Doodh`).
- **Mark as bought** — tick an item when it is bought. Bought items move below pending ones.
- **Remove bought items** — one tap clears all bought items.
- **Delete an item** — remove a single item from the list.
- **Share link** — the "Share karo" button copies the app link (or opens the phone share sheet) so family can join the same list.
- **Old share links still work** — links in the old `#list=...` snapshot format still import their items into the shared list.
- **Installable PWA** — can be added to the phone home screen, with its own icon and splash screen.
- **Hinglish UI** — the whole interface is in simple Hinglish.

## How it works

```
Phone browser (PWA)
  ├── index.html, styles.css, app.js   app shell, cached by sw.js
  ├── localStorage                      last list + pending offline changes (outbox)
  └── fetch /api/*                      sync with the server
                   │
Cloudflare Worker (worker.js)
  ├── /api/*                            small JSON API, same-origin writes only
  └── everything else                   static files (env.ASSETS)
                   │
Cloudflare D1 database (env.DB)
  └── items table                       the one shared list
```

- **Sync:** every visible app tab asks `GET /api/items` every 3 seconds. When the app becomes visible again (`visibilitychange`), it syncs at once. Changes are sent as small commands (add, done, delete, clear done) and then the fresh list is fetched.
- **Offline queue:** each local action is shown at once and saved in an outbox in `localStorage`. When the network is back, the outbox is sent in order. If the server says the item already exists (added from another phone), the local copy is dropped on the next sync.
- **Legacy migration:** a phone that used the older snapshot-only version of the app pushes its pending local items to the shared list once, on first load.
- **No login:** the site is a single family list. Anyone who has the link can edit it. Writes from another website origin are rejected with `403`.

## Tech stack

- Vanilla HTML, CSS, and JavaScript — no framework, no build step.
- Service worker + web app manifest for offline use and PWA install.
- Cloudflare Worker (ES module) for the API and static assets.
- Cloudflare D1 (SQLite) for shared storage.
- Hosted on Cloudflare via Freebuff Sites.

## Project structure

```
.
├── index.html            App markup and Hinglish labels
├── styles.css            Mobile-first styles (green card theme)
├── app.js                All client logic: sync, outbox, render, share
├── sw.js                 Service worker, cache-first app shell (skips /api)
├── manifest.json         PWA manifest (standalone, icons)
├── icon.svg              App icon
├── icon-maskable.svg     Maskable app icon
├── worker.js             Cloudflare Worker: /api routes + static assets
├── wrangler.jsonc        Wrangler config (assets + local D1 binding)
├── deploy-manifest.json  Deploy manifest for Sites
├── package.json          Dev dependency: wrangler
└── .gitignore            Ignores dist, node_modules, .wrangler, .freebuff, site.json
```

`dist/` is only an upload folder. It is not in the repo: copy the static site files into it before deploy (see below).

## API

All responses are JSON with `Cache-Control: no-store`. Writes must come from the same origin (`Origin` header check).

| Method | Path | Body | What it does |
| --- | --- | --- | --- |
| `GET` | `/api/items` | — | Returns `{ "items": [ ... ] }` sorted by add time. |
| `POST` | `/api/items` | `{ "name", "qty"?, "id"?, "at"? }` | Adds an item. `409` if the name already exists. |
| `PATCH` | `/api/items/:id` | `{ "done": true \| false }` | Marks an item bought or pending. |
| `DELETE` | `/api/items/:id` | — | Deletes an item. |
| `POST` | `/api/clear-done` | `{ "ids"?: [...] }` | Deletes the given ids, or all bought items if `ids` is missing. |

Item shape:

```json
{ "id": "uuid", "name": "Doodh", "qty": "1 litre", "done": false, "at": 1797521009898 }
```

The `items` table is created by the Worker on first API call:

```sql
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  qty TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
```

## Run locally

Needs Node.js and npm.

```bash
npm install
mkdir -p dist
cp index.html styles.css app.js sw.js manifest.json icon.svg icon-maskable.svg dist/
npx wrangler dev --ip 127.0.0.1 --port 8787
```

Open http://127.0.0.1:8787. Local D1 data is stored under `.wrangler/` and the `items` table is created on the first API call.

To test live sync, open the app in two browser windows (for example one normal and one incognito), add an item in one, and watch the other.

## Deploy

The app runs as a Cloudflare Worker with a D1 database bound as `DB` and static assets served from `dist/`:

1. Create a D1 database named `DB` for the site and bind it to the Worker.
2. Copy the static files into `dist/`.
3. Deploy `worker.js` with `deploy-manifest.json` (or `wrangler deploy` with the D1 binding filled in `wrangler.jsonc`).

The API creates the table on its own, so no manual migration step is needed.

## Known limits

- Live sync is polling (about 3 seconds), not a push connection. Background tabs and closed apps do not poll; they sync when opened.
- There is one shared list per site. There are no separate lists per occasion.
- Anyone with the link can edit the list. There is no family code or PIN yet.
- Items cannot be edited; delete and add again to change a name or quantity.

## Ideas for next steps

- A "start a new shopping round" button that clears the whole list in one tap.
- Edit item name or quantity.
- Quick-add buttons for common items (Doodh, Atta, Chini).
- Show which family member added or bought an item.
- Home screen install hint.
- Group items by category (sabzi, dairy, kirana).
- Optional family code or PIN to make the link private.
