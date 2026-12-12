<p align="center">
  <img src="desktop/src/assets/brand/mark.svg" alt="Juice Journal" width="96">
</p>

# Juice Journal

A farming journal and in-game overlay for **Path of Exile 1** and **Path of Exile 2**. Free, open source and ad-free. Your data stays on your PC.

Juice Journal follows your map runs from the game's log file, recognises the character you are playing and keeps a journal of your sessions. An optional overlay shows your current run on top of the game and asks whether to start a session when you enter a map.

Inspired by [TLI Tracker](https://github.com/Giboork/TLI-tracker-translated) from the Torchlight Infinite community.

> **Status: early version.** Windows only. Download the installer from [Releases](https://github.com/JuiceJournal/JuiceJournal/releases), or build it from source (see below). Windows shows a SmartScreen warning for it, because the installer has no code signing certificate: choose **More info**, then **Run anyway**.
>
> Site: [juicejournal.github.io/JuiceJournal](https://juicejournal.github.io/JuiceJournal/)

## Features

| Feature | Notes |
|---|---|
| Map and session tracking | Reads the game's `Client.txt` log: map entries and exits, time per map, sessions |
| Character on Play | Detects when you press Play and which of your characters you are on |
| In-game overlay | Run status, a "start session?" prompt on map entry, a character picker after Play and a result card when a session ends. Both cards take a short note for the map, kept with the run in Sessions. Off by default (Settings) |
| Local journal | Sessions, loot and map results per Path of Exile account, stored on your PC |
| Path of Exile sign-in | Official OAuth sign-in on your PC; reads your characters (in Path of Exile 1 also what your character carries, for loot) |
| Farm types and profit tiers | Tag runs by league content or your own farm types with a color and icon; results are labelled by profit tier |
| Guide | A Guide tab in the app answers what new players ask first, with a search: the first map, loot and profit, farm types and entry cost, the overlay, your data |
| Languages | English and Turkish, written by the developer. German, French, Spanish, Italian, Portuguese (Brazil), Russian, Japanese, Korean and Chinese (Simplified and Traditional) are machine translations that no native speaker has proofread yet |
| Loot from your inventory | Experimental. It counts only priced stackable items, not gear, and prices them with [poe.ninja](https://poe.ninja). **Path of Exile 2:** read from the screen, for a game window 1080 to 1440 pixels tall, checked on real screenshots at 1920x1080 and 2560x1440. Open your inventory before and after a map: the app reads it by itself, or press F9 (or Ctrl+Shift+L). While automatic reading is on (Settings → Path of Exile, on by default), it reads a small part of the screen while the game is in front and you are outside a map. Only currency exchange items have a price. The screen image is not saved or sent. **Path of Exile 1:** asked from GGG's API when you enter a map and after you leave it, no screen reading. Not yet tried against GGG in a real game |

**Profit is limited for now.** Profit is the value of the loot your inventory gained over a map, minus the map's entry cost. In Path of Exile 2 the inventory is read from the screen; in Path of Exile 1 it comes from GGG's character API, which is experimental and has not been tried in a real game yet. The stash tracker is off: it needs the `account:stashes` API scope, which the built-in sign-in does not request, and GGG offers no stash API for PoE2. Details: [How tracking works](docs/how-tracking-works.md).

## Privacy and data

Juice Journal has no accounts and no servers of its own. Your data is stored under `%APPDATA%\Juice Journal\`:

- `config.json`: settings, your signed-in profile, map results, your custom farm types, the cached character list, a short activity log (sign-ins, session starts and ends) and the GGG token (encrypted with Windows data protection)
- `profiles/<id>/journal.json`: your sessions and loot
- `icon-cache/`: downloaded item icons
- `learned-art/pictures.json`: the pictures of inventory cells you named, which the reader knows those items by
- `logs/errors.jsonl`: recent app errors and warnings (at most 128 KB), with names, paths and tokens removed where possible
- `Cache`, `GPUCache` and other folders that Electron creates for the app window

Settings → Data shows this folder and its total size. **Open folder** opens it in File Explorer. **Clear logs** deletes the activity log and the error log after you confirm; your sessions, loot, map results and settings stay. Diagnostics files you exported and reports you copied are not changed.

**Delete everything** asks you to tick a box and confirm, then removes `profiles/` (journals that cannot be read and `journal.broken-*` files included), `icon-cache/`, `learned-art/`, `ocr-cache/` (left by older versions) and `logs/` for every account, resets `config.json` to the defaults except the language (map results, the activity log, the character list and the saved sign-ins go with it), clears the cache and storage in the Electron folders (the folders stay) and restarts the app at the sign-in screen. Runs you shared and stash snapshots on an online server stay there, the GGG and server sign-ins are removed from this PC but not revoked (you can revoke the GGG one on pathofexile.com), and diagnostics files you exported and reports you copied are not touched.

If `journal.json` cannot be read (for example after it was edited by hand), the Dashboard and Sessions say so and nothing is deleted. **Start a new journal** renames it to `journal.broken-<date>-<time>.json` in the same folder after you confirm and starts an empty journal. The sessions and loot in the old file stay in it but do not show in the app; saved map results stay.

Reading your inventory keeps the item counts of the last read in memory until you close the app. The screen image is not sent anywhere. The only part of it saved is the picture of an inventory cell you name yourself (see [How tracking works](docs/how-tracking-works.md)), in `learned-art/pictures.json` on your computer; Settings can remove those.

**Report a bug** (Settings → About, or **Report a problem** under *Having trouble signing in?* on the sign-in screen) builds a short text report on your PC: app and system versions, a settings summary without paths or addresses, local data sizes, the newest 20 entries of the error log and the type and time of the newest 10 activity log entries. It never adds account or character names, file paths, tokens, the server address or anything from your journal, and it tries to remove names, paths and tokens from error messages, so check the text before you post it. Nothing is sent: you copy the report and paste it into a public GitHub issue yourself. Windows clipboard history or cloud clipboard sync may keep the copied text.

The app talks to these hosts only:

| Host | Why |
|---|---|
| `www.pathofexile.com`, `api.pathofexile.com` | Sign-in, your character list and, in Path of Exile 1, what your character carries |
| `poe.ninja` | Item prices (league and category only) |
| `juicejournal.github.io` (this project's site) | The list of price categories to ask poe.ninja for, so a new league's items are priced without a new version. Nothing is sent but the request itself |
| `web.poecdn.com`, `assets.poe.ninja` | Item icons |
| GitHub | Checking for and downloading updates, installed builds only. When you press **Copy and open GitHub issue**, your browser opens the new-issue page with only the app version and a short environment line (Windows and Electron versions, game, language, online on/off) in the address; the app itself sends nothing there |
| The server address in Settings → Online (default `http://localhost:3001`, your own PC) | Only after you turn on online features there: the Farming Hub list and the server sign-in. Once signed in to the server, also sharing runs and the server's stash snapshots when the device has no Path of Exile connection. Online features are off by default, and while they are off nothing is sent to this address |

There is no telemetry and there are no ads.

## Fair play

Juice Journal reads the game's log file and uses the official Path of Exile API. To find the game and place the overlay, it also checks the Windows process list and the game window's position. It checks which window is in front, so it can hold the inventory read hotkeys only while the game is. To count your loot in Path of Exile 2 it also reads a small part of the screen (the inventory area) while the game is in front and you are outside a map, if automatic reading is on.

- It does **not** inject into the game, hook it or read its memory.
- It does **not** send keys or mouse input to the game.
- It does **not** modify game files or settings.

The overlay is a separate always-on-top window. It takes the keyboard only while you type an entry cost or a note on one of its cards, and gives it back to the game after; otherwise clicking it leaves the game in the foreground. It shows over **Windowed** and **Windowed Fullscreen**; in our tests it also showed over Path of Exile 2 in **Fullscreen with DirectX 12**. Use Windowed Fullscreen if it does not appear.

## Getting started

Requirements: Windows 10/11 (64-bit), [Node.js](https://nodejs.org) 22.12 or newer (developed on Node 24), Git.

```bash
git clone https://github.com/JuiceJournal/JuiceJournal.git
cd JuiceJournal/desktop
npm install
npm run dev
```

`npm install` may warn that install scripts were skipped (npm 12 does this by default). You can ignore that: Electron downloads itself the first time it runs.

Good to know:

- You must sign in with your Path of Exile account (**Sign in with Path of Exile**) before you can use the app. It uses local port `34127`, which must be free.
- If the log file was not found, set the `Client.txt` path in Settings. Turn on the overlay there too.
- The inventory read hotkeys, F9 and Ctrl+Shift+L, are only held while you are signed in and the game window is in front (they are released if the app cannot read which window is in front); the game does not receive those two keys then. Change them in Settings → Hotkeys.
- Closing the window keeps the app running in the tray.
- Settings → Data shows where your local data is stored. To delete that folder by hand, quit from the tray first (right-click the tray icon, then **Quit**); deleting `%APPDATA%\Juice Journal\` removes all of your local data.

Build a Windows installer into `desktop/dist/`:

```bash
npm run build:win
```

Builds are not code-signed yet, so Windows SmartScreen will warn when someone runs an installer they downloaded.

## Optional backend and web app

`backend/` (Express + PostgreSQL) and `web/` (Next.js) are not needed to use the desktop app. If you self-host the backend, turn on online features in Settings → Online and enter its address there. It powers the Farming Hub list. To share runs, sign in to the server on the same tab; that sign-in goes through the backend's own Path of Exile OAuth setup. See [backend/README.md](backend/README.md) and [web/README.md](web/README.md).

## Development

```bash
cd desktop
npm test               # unit tests (node:test)
npm run test:e2e       # Electron end-to-end tests (Playwright)
```

Backend and web tests: `npm test` in `backend/` (after `npm install`) and in `web/`. GitHub Actions runs the unit tests for all three on every pull request.

Project layout:

```
desktop/   Electron app: main process, renderer, overlay, tests
backend/   Optional Express + PostgreSQL API
web/       Optional Next.js site
docs/      User and contributor documentation
```

More: [How tracking works](docs/how-tracking-works.md) · [Path of Exile sign-in](docs/path-of-exile-sign-in.md) · [Contributing](CONTRIBUTING.md)

## License

Code: [MIT](LICENSE).

Path of Exile names, game art and item icons belong to Grinding Gear Games and are not covered by the MIT license. Fonts are under the SIL Open Font License (see `desktop/src/assets/fonts/`).

Juice Journal isn't affiliated with or endorsed by Grinding Gear Games in any way.
