/**
 * Tarneeb Scorer — pure core: scoring, storage migration, derived statistics.
 *
 * No DOM, no localStorage. Everything the app displays is derived from the
 * stored game log, so a new statistic never needs a data migration — it just
 * reads the same rounds again.
 */

export const TOTAL_TRICKS = 13;
export const MIN_BID = 7;
export const SCHEMA = 4;
/** Games together before a pair is called the best or the worst duo. */
export const MIN_DUO_GAMES = 3;
/** Games shared before one player is called another's partner or nemesis. */
export const MIN_PAIR_GAMES = 3;
/** How many recent results the form guide shows. */
export const FORM_LENGTH = 5;

/* ------------------------------------------------------------------ scoring */

/**
 * House rules, unchanged from the original app:
 *   bid made   -> the bidding team scores the tricks it took, defenders get 0
 *   bid missed -> the bidding team loses its bid, defenders score their tricks
 */
export function computeDeltas(bidTeam, bid, bidPoints) {
  const otherPoints = TOTAL_TRICKS - bidPoints;
  const made = bidPoints >= bid;
  const bidTeamDelta = made ? bidPoints : -bid;
  const otherTeamDelta = made ? 0 : otherPoints;
  return bidTeam === 'A'
    ? { deltaA: bidTeamDelta, deltaB: otherTeamDelta }
    : { deltaA: otherTeamDelta, deltaB: bidTeamDelta };
}

export function totalsFor(rounds) {
  let a = 0, b = 0, roundsA = 0, roundsB = 0;
  for (const r of rounds || []) {
    a += r.deltaA;
    b += r.deltaB;
    if (r.deltaA > r.deltaB) roundsA++;
    else if (r.deltaB > r.deltaA) roundsB++;
  }
  return { a, b, roundsA, roundsB };
}

/**
 * Who has won, or null if nobody has yet.
 * A tie at or above the target is NOT a win — the original scored it for
 * Team A, which quietly handed them games they had not won.
 */
export function winnerFor(totals, target) {
  const aIn = totals.a >= target;
  const bIn = totals.b >= target;
  if (!aIn && !bIn) return null;
  if (totals.a === totals.b) return null;
  return totals.a > totals.b ? 'A' : 'B';
}

export function dateKeyOf(date) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------------------------------------------------------------- migration */

export function emptyState() {
  return {
    schema: SCHEMA,
    teams: { A: 'Team A', B: 'Team B' },
    target: 31,
    slots: { a1: '', a2: '', b1: '', b2: '' },
    current: { rounds: [], startedAt: null },
    games: [],
    legacyPlayers: {},
    // When a backup file was last taken, and how many games existed then.
    // Used only to decide when to suggest another one.
    backup: { at: null, games: 0 },
  };
}

const str = (v, fallback) => (typeof v === 'string' && v.trim() ? v : fallback);
const int = (v, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

/** v3 wrote dates as "2026-1-5"; pad them so they sort chronologically as text. */
function padDateKey(key) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
  if (!m) return String(key || '');
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

function validRound(r) {
  return (
    r &&
    (r.bidTeam === 'A' || r.bidTeam === 'B') &&
    Number.isFinite(r.deltaA) &&
    Number.isFinite(r.deltaB) &&
    Number.isFinite(r.bid) &&
    Number.isFinite(r.bidPoints)
  );
}

/**
 * Bring any previously stored shape up to the current schema.
 *
 * v3 (the shipped app) kept team-level results in `matchHistory` and
 * player totals in `players`, with no link between them. Those rows are
 * carried over: the games keep their scores and dates, and the player
 * aggregates are kept as a baseline under `legacyPlayers` so nobody's
 * all-time counts reset to zero on upgrade.
 */
export function migrate(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object') return state;

  if (raw.schema === SCHEMA) {
    // Already current — still re-validate, saved data can be hand-edited.
    state.teams = {
      A: str(raw.teams && raw.teams.A, 'Team A'),
      B: str(raw.teams && raw.teams.B, 'Team B'),
    };
    state.target = Math.max(1, int(raw.target, 31));
    state.slots = { ...state.slots, ...(raw.slots || {}) };
    state.current = {
      rounds: Array.isArray(raw.current && raw.current.rounds)
        ? raw.current.rounds.filter(validRound)
        : [],
      startedAt: (raw.current && raw.current.startedAt) || null,
    };
    state.games = Array.isArray(raw.games) ? raw.games.filter((g) => g && g.winner) : [];
    state.legacyPlayers = (raw.legacyPlayers && typeof raw.legacyPlayers === 'object') ? raw.legacyPlayers : {};
    // Added after v4 shipped; absent on older v4 saves, which is fine.
    state.backup = {
      at: (raw.backup && typeof raw.backup.at === 'string') ? raw.backup.at : null,
      games: Math.max(0, int(raw.backup && raw.backup.games, 0)),
    };
    return state;
  }

  // --- v3 and earlier ---
  state.teams = { A: str(raw.teamAName, 'Team A'), B: str(raw.teamBName, 'Team B') };
  state.target = Math.max(1, int(raw.target, 31));
  state.slots = {
    a1: str(raw.playerSlots && raw.playerSlots.a1, ''),
    a2: str(raw.playerSlots && raw.playerSlots.a2, ''),
    b1: str(raw.playerSlots && raw.playerSlots.b1, ''),
    b2: str(raw.playerSlots && raw.playerSlots.b2, ''),
  };
  state.current = {
    rounds: Array.isArray(raw.rounds) ? raw.rounds.filter(validRound) : [],
    startedAt: null,
  };

  if (Array.isArray(raw.matchHistory)) {
    state.games = raw.matchHistory
      .filter((g) => g && (g.winner === 'A' || g.winner === 'B'))
      .map((g, i) => ({
        id: `legacy-${i}`,
        dateKey: padDateKey(g.dateKey),
        timeLabel: str(g.timeLabel, ''),
        endedAt: null,
        target: Math.max(1, int(raw.target, 31)),
        teams: { A: str(g.teamAName, 'Team A'), B: str(g.teamBName, 'Team B') },
        players: { a1: '', a2: '', b1: '', b2: '' }, // v3 never recorded these
        rounds: [],
        scoreA: int(g.scoreA, 0),
        scoreB: int(g.scoreB, 0),
        winner: g.winner,
        legacy: true,
      }));
  }

  if (raw.players && typeof raw.players === 'object') state.legacyPlayers = raw.players;
  return state;
}

/* --------------------------------------------------------------- statistics */

const nameKey = (n) => String(n || '').trim().toLowerCase();
const cleanName = (n) => String(n || '').trim();
const pct = (hit, of) => (of ? Math.round((hit / of) * 100) : 0);

function duoOf(players, side) {
  const names = side === 'A'
    ? [cleanName(players.a1), cleanName(players.a2)]
    : [cleanName(players.b1), cleanName(players.b2)];
  const present = names.filter(Boolean);
  if (present.length < 2) return null;
  const sorted = present.slice().sort((x, y) => nameKey(x).localeCompare(nameKey(y)));
  return { names: sorted, key: sorted.map(nameKey).join(' + ') };
}

/** Largest deficit the eventual winner came back from, in one game. */
export function comebackFor(game) {
  if (!game.rounds || !game.rounds.length || !game.winner) return 0;
  let a = 0, b = 0, worst = 0;
  for (const r of game.rounds) {
    a += r.deltaA;
    b += r.deltaB;
    const deficit = game.winner === 'A' ? b - a : a - b;
    if (deficit > worst) worst = deficit;
  }
  return worst;
}

/** Record one shared game against a partner or an opponent. */
function tally(map, name, won) {
  const key = nameKey(name);
  if (!key) return;
  if (!map.has(key)) map.set(key, { key, name: cleanName(name), games: 0, wins: 0 });
  const entry = map.get(key);
  entry.name = cleanName(name);
  entry.games++;
  if (won) entry.wins++;
}

/**
 * The strongest (or weakest) entry in a partner/opponent map, or null while
 * nobody has shared enough games for the number to mean anything.
 */
function pickPair(map, min, want) {
  const list = [...map.values()]
    .filter((e) => e.games >= min)
    .map((e) => ({ ...e, winPct: pct(e.wins, e.games) }));
  if (!list.length) return null;
  list.sort((x, y) => (want === 'worst'
    ? x.winPct - y.winPct || y.games - x.games || x.name.localeCompare(y.name)
    : y.winPct - x.winPct || y.games - x.games || x.name.localeCompare(y.name)));
  return list[0];
}

/**
 * Everything the stats screen shows, derived from the game log.
 * `legacyPlayers` are per-player totals carried over from the old version;
 * they count towards games/wins but cannot contribute duos, streaks, form,
 * partners or opponents — those need the round-by-round record v3 never kept.
 */
export function deriveStats(games = [], legacyPlayers = {}) {
  const players = new Map();
  const duos = new Map();

  const player = (name) => {
    const key = nameKey(name);
    if (!key) return null;
    if (!players.has(key)) {
      players.set(key, {
        key, name: cleanName(name),
        games: 0, wins: 0, pointsFor: 0, pointsAgainst: 0,
        roundsWon: 0, roundsPlayed: 0,
        bidsCalled: 0, bidsMade: 0,
        streak: 0, bestStreak: 0, worstStreak: 0, _run: 0, _runLoss: 0,
        legacyGames: 0,
        // Logged-only figures: averages built from games we have in full.
        _logFor: 0, _logAgainst: 0,
        _partners: new Map(), _opponents: new Map(), _results: [],
      });
    } else {
      players.get(key).name = cleanName(name);
    }
    return players.get(key);
  };

  const duo = (d) => {
    if (!duos.has(d.key)) {
      duos.set(d.key, {
        key: d.key, names: d.names,
        games: 0, wins: 0, pointsFor: 0, pointsAgainst: 0,
        bidsCalled: 0, bidsMade: 0, streak: 0, bestStreak: 0, _run: 0,
      });
    }
    return duos.get(d.key);
  };

  const ordered = games.slice().sort((x, y) => String(x.dateKey || '').localeCompare(String(y.dateKey || '')));

  const records = {
    biggestWin: null, longestGame: null, shortestGame: null,
    highestBidMade: null, bestComeback: null,
    longestStreak: null, busiestDay: null, highestScore: null,
  };
  let totalRounds = 0;
  let gamesWithRounds = 0;
  let shutouts = 0;
  const days = new Map();

  for (const g of ordered) {
    if (g.dateKey) days.set(g.dateKey, (days.get(g.dateKey) || 0) + 1);
    const rounds = Array.isArray(g.rounds) ? g.rounds : [];
    totalRounds += rounds.length;

    const t = totalsFor(rounds);
    const margin = Math.abs(g.scoreA - g.scoreB);
    const loserScore = Math.min(g.scoreA, g.scoreB);
    const topScore = Math.max(g.scoreA, g.scoreB);
    if (loserScore <= 0) shutouts++;
    const winnerNames = (side) => {
      const d = duoOf(g.players || {}, side);
      return d ? d.names.join(' & ') : (g.teams && g.teams[side]) || `Team ${side}`;
    };

    if (!records.biggestWin || margin > records.biggestWin.margin) {
      records.biggestWin = { margin, by: winnerNames(g.winner), dateKey: g.dateKey, score: `${g.scoreA}–${g.scoreB}` };
    }
    if (!records.highestScore || topScore > records.highestScore.score) {
      records.highestScore = {
        score: topScore,
        by: winnerNames(g.scoreA >= g.scoreB ? 'A' : 'B'),
        dateKey: g.dateKey,
      };
    }
    if (rounds.length) {
      gamesWithRounds++;
      if (!records.longestGame || rounds.length > records.longestGame.rounds) {
        records.longestGame = { rounds: rounds.length, by: winnerNames(g.winner), dateKey: g.dateKey };
      }
      if (!records.shortestGame || rounds.length < records.shortestGame.rounds) {
        records.shortestGame = { rounds: rounds.length, by: winnerNames(g.winner), dateKey: g.dateKey };
      }
    }
    const comeback = comebackFor(g);
    if (comeback > 0 && (!records.bestComeback || comeback > records.bestComeback.deficit)) {
      records.bestComeback = { deficit: comeback, by: winnerNames(g.winner), dateKey: g.dateKey };
    }

    for (const side of ['A', 'B']) {
      const won = g.winner === side;
      const scoreFor = side === 'A' ? g.scoreA : g.scoreB;
      const scoreAgainst = side === 'A' ? g.scoreB : g.scoreA;
      const roundsWon = side === 'A' ? t.roundsA : t.roundsB;
      const called = rounds.filter((r) => r.bidTeam === side);
      const made = called.filter((r) => r.bidPoints >= r.bid);

      for (const r of made) {
        if (!records.highestBidMade || r.bid > records.highestBidMade.bid) {
          const d = duoOf(g.players || {}, side);
          records.highestBidMade = {
            bid: r.bid,
            by: d ? d.names.join(' & ') : (g.teams && g.teams[side]) || `Team ${side}`,
            dateKey: g.dateKey,
          };
        }
      }

      const p = g.players || {};
      const slotNames = side === 'A' ? [p.a1, p.a2] : [p.b1, p.b2];
      const foeNames = side === 'A' ? [p.b1, p.b2] : [p.a1, p.a2];

      for (let i = 0; i < slotNames.length; i++) {
        const entry = player(slotNames[i]);
        if (!entry) continue;
        entry.games++;
        entry.pointsFor += scoreFor;
        entry.pointsAgainst += scoreAgainst;
        entry._logFor += scoreFor;
        entry._logAgainst += scoreAgainst;
        entry.roundsWon += roundsWon;
        entry.roundsPlayed += rounds.length;
        entry.bidsCalled += called.length;
        entry.bidsMade += made.length;
        entry._results.push(won ? 'W' : 'L');
        tally(entry._partners, slotNames[1 - i], won);
        for (const foe of foeNames) tally(entry._opponents, foe, won);
        if (won) {
          entry.wins++; entry._run++; entry._runLoss = 0;
          if (entry._run > entry.bestStreak) entry.bestStreak = entry._run;
        } else {
          entry._run = 0; entry._runLoss++;
          if (entry._runLoss > entry.worstStreak) entry.worstStreak = entry._runLoss;
        }
        entry.streak = entry._run;
      }

      const d = duoOf(g.players || {}, side);
      if (d) {
        const entry = duo(d);
        entry.games++;
        entry.pointsFor += scoreFor;
        entry.pointsAgainst += scoreAgainst;
        entry.bidsCalled += called.length;
        entry.bidsMade += made.length;
        if (won) { entry.wins++; entry._run++; if (entry._run > entry.bestStreak) entry.bestStreak = entry._run; }
        else entry._run = 0;
        entry.streak = entry._run;
      }
    }
  }

  // Carry over the old version's per-player totals as a baseline.
  for (const key of Object.keys(legacyPlayers || {})) {
    const old = legacyPlayers[key];
    if (!old || !old.name) continue;
    const p = player(old.name);
    if (!p) continue;
    const g = int(old.gamesPlayed, 0);
    p.games += g;
    p.legacyGames += g;
    p.wins += int(old.gamesWon, 0);
    p.roundsWon += int(old.roundsWon, 0);
    p.roundsPlayed += int(old.roundsPlayed, 0);
    p.pointsFor += int(old.pointsFor, 0);
  }

  const finishPlayer = (x) => {
    const loggedGames = x.games - (x.legacyGames || 0);
    const out = {
      ...x,
      losses: x.games - x.wins,
      winPct: pct(x.wins, x.games),
      bidPct: x.bidsCalled ? pct(x.bidsMade, x.bidsCalled) : null,
      loggedGames,
      // Averages use only the games we hold in full — v3 never stored
      // points conceded, so mixing them in would understate it.
      avgFor: loggedGames ? Math.round((x._logFor / loggedGames) * 10) / 10 : null,
      avgAgainst: loggedGames ? Math.round((x._logAgainst / loggedGames) * 10) / 10 : null,
      form: x._results.slice(-FORM_LENGTH),
      bestPartner: pickPair(x._partners, MIN_PAIR_GAMES, 'best'),
      worstPartner: pickPair(x._partners, MIN_PAIR_GAMES, 'worst'),
      nemesis: pickPair(x._opponents, MIN_PAIR_GAMES, 'worst'),
      favouriteOpponent: pickPair(x._opponents, MIN_PAIR_GAMES, 'best'),
    };
    // A single partner cannot be both the best and the worst.
    if (out.bestPartner && out.worstPartner && out.bestPartner.key === out.worstPartner.key) {
      out.worstPartner = null;
    }
    if (out.nemesis && out.favouriteOpponent && out.nemesis.key === out.favouriteOpponent.key) {
      out.favouriteOpponent = null;
    }
    for (const k of ['_run', '_runLoss', '_logFor', '_logAgainst', '_partners', '_opponents', '_results']) {
      delete out[k];
    }
    return out;
  };

  const finishDuo = (x) => {
    const out = {
      ...x,
      losses: x.games - x.wins,
      winPct: pct(x.wins, x.games),
      bidPct: x.bidsCalled ? pct(x.bidsMade, x.bidsCalled) : null,
    };
    delete out._run;
    return out;
  };

  const playerList = [...players.values()].map(finishPlayer)
    .sort((x, y) => y.games - x.games || y.winPct - x.winPct || x.name.localeCompare(y.name));
  const duoList = [...duos.values()].map(finishDuo)
    .sort((x, y) => y.games - x.games || y.winPct - x.winPct || x.names[0].localeCompare(y.names[0]));

  // "Best" and "worst" stay empty until a pair has played enough together —
  // a 100% record from a single game is not a record worth printing.
  const ranked = duoList.filter((d) => d.games >= MIN_DUO_GAMES)
    .sort((x, y) => y.winPct - x.winPct || y.games - x.games);

  for (const p of playerList) {
    if (p.bestStreak > 1 && (!records.longestStreak || p.bestStreak > records.longestStreak.length)) {
      records.longestStreak = { length: p.bestStreak, by: p.name };
    }
  }
  for (const [dateKey, count] of days) {
    if (count > 1 && (!records.busiestDay || count > records.busiestDay.games)) {
      records.busiestDay = { games: count, dateKey };
    }
  }

  // A shortest game is only worth printing when it differs from the longest.
  if (gamesWithRounds < 2) records.shortestGame = null;
  if (records.shortestGame && records.longestGame
      && records.shortestGame.rounds === records.longestGame.rounds) {
    records.shortestGame = null;
  }

  return {
    players: playerList,
    duos: duoList,
    bestDuo: ranked.length ? ranked[0] : null,
    worstDuo: ranked.length > 1 ? ranked[ranked.length - 1] : null,
    duoRankMinGames: MIN_DUO_GAMES,
    pairMinGames: MIN_PAIR_GAMES,
    records,
    totals: {
      games: games.length,
      rounds: totalRounds,
      days: days.size,
      players: playerList.length,
      shutouts,
    },
  };
}

/** Games newest-first, grouped by day, for the history screen. */
export function groupByDate(games = []) {
  const byDate = new Map();
  for (const g of games) {
    const key = g.dateKey || 'unknown';
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(g);
  }
  return [...byDate.entries()]
    .sort((x, y) => String(y[0]).localeCompare(String(x[0])))
    .map(([dateKey, list]) => {
      const winsA = list.filter((g) => g.winner === 'A').length;
      return { dateKey, games: list.slice().reverse(), winsA, winsB: list.length - winsA };
    });
}
