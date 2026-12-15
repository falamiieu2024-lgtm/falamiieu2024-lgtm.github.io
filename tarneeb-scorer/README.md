# Tarneeb Scorer

Score counter for Tarneeb, with a permanent game history and player statistics.
Rebuilt from the version running at `tarneebgame.netlify.app`, keeping the same
scoring rules and the same look.

## Why the history kept disappearing

The old version was not failing to save — it saved on every change. Three
separate things made it *look* like everything was lost:

1. **History was only ever displayed for today.** `renderPastGames()` filtered
   the saved games to `dateKey === todayKey()`, and the "games won today" bar
   did the same. Every game from a previous day was still in storage but had no
   way to appear on screen. Open the app the next morning and it looked wiped.
2. **Old dates were stored unpadded** — `2026-1-5` rather than `2026-01-05` —
   so they sorted wrongly as text, scrambling any date comparison.
3. **There was no way to get the data back.** One Private Browsing session, one
   "clear website data", or Safari's 7-day cap on storage for sites that are not
   installed to the Home Screen, and everything was gone with no backup.

A fourth, quieter bug: a drawn game was scored as a win for Team A
(`totals.a === totals.b ? (totals.a > 0 ? 'A' : null)`).

## What changed

**Nothing is lost any more**
- Every day's games are kept and shown, grouped by date, with the day's tally.
- Saves on every change, and again whenever the app is backgrounded or closed —
  the moment a phone is most likely to kill the page.
- A known-good copy is kept under a second key and used if the main save is ever
  unreadable.
- **Export** writes every game and stat to a file; **Restore** reads it back. This
  is the real safety net, and the only one that survives a phone being lost.
- If the browser refuses to store anything (Private Browsing), the app now says
  so in a banner instead of quietly forgetting everything.
- The existing save is migrated automatically on first open, including the
  in-progress game, and the old data is left in place untouched.

**History**
- Every finished game, grouped by day, newest first.
- Tap any game to see it round by round.
- Totals for games, rounds and days played.

**Stats**
- Per player: games, wins, win rate, current and best streak, bid success rate.
- Per duo: games, wins, win rate, bid success rate.
- Best duo and worst duo, named only after 3 games together — a 100% record from
  a single game is not a record.
- Records: biggest win, best comeback, highest bid made, longest and shortest game.
- Players carried over from the old version keep their totals, shown without a
  streak since those games were never recorded individually.

Scoring is unchanged: a made bid scores the tricks taken and the defenders get
nothing; a missed bid costs the bid and pays the defenders their tricks. The
finish score is still yours to set. Drawn games are no longer awarded to Team A.

## Deploying

The app is a folder of static files — no build step.

**Deploy it to the same Netlify site** (`tarneebgame.netlify.app`). Saved games
live in the browser against that exact address, so publishing to the same site is
what lets the existing history carry over. A new address starts from empty.

- *Drag and drop:* drop this `tarneeb-scorer` folder onto the Deploys page of the
  existing site.
- *From Git:* point the site at this repository with publish directory
  `tarneeb-scorer` and no build command.

### Tell him to add it to the Home Screen

On iPhone, Safari wipes stored data for sites not visited for 7 days — but **not**
for apps added to the Home Screen. Open the site in Safari, tap Share, then
**Add to Home Screen**, and open it from that icon from then on. It also then runs
offline and full screen. This matters more than any other change here.

## Development

```sh
cd tarneeb-scorer
node --test "tests/*.test.js"   # scoring, migration and statistics
python3 -m http.server 8000     # then open http://localhost:8000/
```

| File | Purpose |
| --- | --- |
| `index.html` | Markup and styles |
| `core.js` | Scoring, save migration, statistics — pure, no DOM |
| `app.js` | State, rendering, persistence, backup/restore |
| `sw.js` | Offline app shell |
| `manifest.webmanifest` | Home Screen install metadata |
| `tools/make-icons.py` | Regenerates `icons/*.png` from `icons/icon.svg` |
| `tests/core.test.js` | 24 tests over the core |

Only what was typed in is stored — team names, players, rounds and finished
games. Every statistic is derived from that log, so new stats can be added later
without migrating anyone's data.
