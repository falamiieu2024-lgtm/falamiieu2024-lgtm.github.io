# Tarneeb Scorer

A score counter for [Tarneeb](https://en.wikipedia.org/wiki/Tarneeb). Enter who won the bid, what they bid and how
many tricks they took; it does the arithmetic, keeps the running totals and calls the game.

Live at **<https://farisalami.me/tarneeb/>**

No build step, no dependencies, no accounts. It is plain HTML, CSS and ES modules, works offline once loaded, and can
be installed to a phone's home screen.

## What it does

- **Bid entry in four taps** — team, bid, trump (optional), tricks taken.
- **Live preview** of what a round will do to the score before you commit it.
- **Full history** with per-round points and running totals; every round can be edited or deleted, and the last one
  undone.
- **House rules** — the scoring variations that actually differ between tables are settings, not assumptions
  (see below). Changing one re-scores the rounds already played.
- **Win detection**, including the case where both teams cross the target on the same hand.
- **Saves as you go** to `localStorage`, so a locked phone or a closed tab doesn't lose the game.
- **Copy summary** for pasting the result into a chat.
- Light/dark themes, keyboard accessible, screen-reader announcements, targets sized for thumbs.

## The rules it assumes

The defaults are the common "Tarneeb 41" game:

| Rule | Default | Alternatives |
| --- | --- | --- |
| Target score | 41 | any value from 11 to 200 (31 and 61 are common) |
| Minimum bid | 7 | 1–13 |
| Contract made | bidding team scores the tricks it won | scores exactly the bid |
| Contract down | bidding team loses its bid | — |
| Defending team | scores one point per trick it takes | only when it sets the bid, or never |
| Bid of 13 (kaboot) | worth double, won or lost | worth its face value |
| Winning | first team to the target | must also be the bidding team on that hand |

## Running it locally

```sh
cd tarneeb
python3 -m http.server 8000   # or: npx http-server
# open http://localhost:8000/
```

A plain `file://` open works too, except that the service worker stays disabled.

## Tests

The scoring engine (`scoring.js`) is pure and has no DOM dependencies, so it is tested directly:

```sh
cd tarneeb
node --test "tests/*.test.js"
```

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup and static copy |
| `styles.css` | Theme tokens, layout, components |
| `scoring.js` | Scoring engine — rules, validation, running totals, win detection |
| `app.js` | State, rendering, persistence, events |
| `sw.js` | Service worker: offline app shell |
| `manifest.webmanifest` | Home-screen install metadata |
| `tools/make-icons.py` | Regenerates `icons/*.png` from the geometry in `icons/icon.svg` |
| `tests/scoring.test.js` | Engine tests |

Only what the user typed is stored (team names, rules, rounds). Every number on screen is derived from that, which is
why editing an old round or flipping a rule re-scores the whole game correctly.
