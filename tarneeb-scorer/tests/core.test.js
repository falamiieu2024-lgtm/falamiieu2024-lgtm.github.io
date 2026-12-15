import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEMA,
  comebackFor,
  computeDeltas,
  dateKeyOf,
  deriveStats,
  groupByDate,
  migrate,
  totalsFor,
  winnerFor,
} from '../core.js';

const round = (bidTeam, bid, bidPoints) => ({ bidTeam, bid, bidPoints, ...computeDeltas(bidTeam, bid, bidPoints) });

/* ----------------------------------------------------------- house rules */

test('a made bid scores the tricks taken and gives defenders nothing', () => {
  assert.deepEqual(computeDeltas('A', 7, 9), { deltaA: 9, deltaB: 0 });
  assert.deepEqual(computeDeltas('B', 7, 7), { deltaA: 0, deltaB: 7 });
});

test('a missed bid costs the bid and pays defenders their tricks', () => {
  assert.deepEqual(computeDeltas('A', 9, 6), { deltaA: -9, deltaB: 7 });
  assert.deepEqual(computeDeltas('B', 13, 12), { deltaA: 1, deltaB: -13 });
});

test('totalsFor accumulates scores and rounds won', () => {
  const t = totalsFor([round('A', 7, 9), round('B', 9, 5), round('A', 8, 8)]);
  // A: 9 made + 8 from B's failed bid + 8 made = 25; B: -9 for the failed bid.
  assert.deepEqual(t, { a: 25, b: -9, roundsA: 3, roundsB: 0 });
});

/* ------------------------------------------------------- winner detection */

test('a team must reach the target AND lead to win', () => {
  assert.equal(winnerFor({ a: 31, b: 20 }, 31), 'A');
  assert.equal(winnerFor({ a: 20, b: 33 }, 31), 'B');
  assert.equal(winnerFor({ a: 30, b: 20 }, 31), null);
});

test('a tie at or above the target is not a win (old version gave it to Team A)', () => {
  assert.equal(winnerFor({ a: 31, b: 31 }, 31), null);
  assert.equal(winnerFor({ a: 0, b: 0 }, 31), null);
});

test('dateKeyOf zero-pads so dates sort correctly as text', () => {
  assert.equal(dateKeyOf(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dateKeyOf(new Date(2026, 11, 15)), '2026-12-15');
});

/* ----------------------------------------------------------- migration */

test('migrating a v3 save keeps the in-progress game, history and player totals', () => {
  const v3 = {
    teamAName: 'Baba', teamBName: 'Faris', target: 31,
    rounds: [round('A', 7, 9)],
    matchHistory: [
      { dateKey: '2026-1-5', teamAName: 'Baba', teamBName: 'Faris', scoreA: 31, scoreB: 18, winner: 'A', timeLabel: '21:40' },
      { dateKey: '2026-12-9', teamAName: 'Baba', teamBName: 'Faris', scoreA: 12, scoreB: 33, winner: 'B', timeLabel: '22:10' },
    ],
    playerSlots: { a1: 'Baba', a2: 'Amo', b1: 'Faris', b2: 'Sara' },
    players: { baba: { name: 'Baba', gamesPlayed: 9, gamesWon: 6, roundsWon: 40, roundsPlayed: 70, pointsFor: 210 } },
  };
  const s = migrate(v3);
  assert.equal(s.schema, SCHEMA);
  assert.deepEqual(s.teams, { A: 'Baba', B: 'Faris' });
  assert.equal(s.current.rounds.length, 1, 'the unfinished game survives the upgrade');
  assert.equal(s.games.length, 2);
  assert.equal(s.slots.a2, 'Amo');
  assert.equal(s.legacyPlayers.baba.gamesWon, 6);
  // Single-digit months/days get padded so history sorts chronologically.
  assert.equal(s.games[0].dateKey, '2026-01-05');
  assert.equal(s.games[1].dateKey, '2026-12-09');
});

test('migrate survives junk, missing and already-current data', () => {
  assert.equal(migrate(null).games.length, 0);
  assert.equal(migrate(undefined).teams.A, 'Team A');
  assert.equal(migrate({ rounds: [{ nonsense: true }] }).current.rounds.length, 0);
  const current = migrate({ schema: SCHEMA, teams: { A: 'X', B: 'Y' }, target: 41, games: [], current: { rounds: [] } });
  assert.equal(current.teams.A, 'X');
  assert.equal(current.target, 41);
});

/* ----------------------------------------------------------- statistics */

const game = (opts) => ({
  id: opts.id || Math.random().toString(36).slice(2),
  dateKey: opts.dateKey || '2026-12-01',
  teams: { A: 'Team A', B: 'Team B' },
  players: opts.players,
  rounds: opts.rounds || [],
  scoreA: opts.scoreA,
  scoreB: opts.scoreB,
  winner: opts.winner,
});

const BABA_AMO = { a1: 'Baba', a2: 'Amo', b1: 'Faris', b2: 'Sara' };

test('player and duo win rates come out of the game log', () => {
  const games = [
    game({ players: BABA_AMO, scoreA: 31, scoreB: 20, winner: 'A' }),
    game({ players: BABA_AMO, scoreA: 33, scoreB: 11, winner: 'A' }),
    game({ players: BABA_AMO, scoreA: 14, scoreB: 31, winner: 'B' }),
  ];
  const s = deriveStats(games);
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.games, 3);
  assert.equal(baba.wins, 2);
  assert.equal(baba.winPct, 67);
  assert.equal(baba.losses, 1);

  assert.equal(s.bestDuo.names.join(' & '), 'Amo & Baba');
  assert.equal(s.bestDuo.winPct, 67);
  assert.equal(s.worstDuo.names.join(' & '), 'Faris & Sara');
  assert.equal(s.worstDuo.winPct, 33);
});

test('streaks count consecutive wins, and reset on a loss', () => {
  const s = deriveStats([
    game({ dateKey: '2026-12-01', players: BABA_AMO, scoreA: 31, scoreB: 1, winner: 'A' }),
    game({ dateKey: '2026-12-02', players: BABA_AMO, scoreA: 31, scoreB: 2, winner: 'A' }),
    game({ dateKey: '2026-12-03', players: BABA_AMO, scoreA: 31, scoreB: 3, winner: 'A' }),
    game({ dateKey: '2026-12-04', players: BABA_AMO, scoreA: 4, scoreB: 31, winner: 'B' }),
  ]);
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.bestStreak, 3);
  assert.equal(baba.streak, 0, 'the last game was a loss');
  const faris = s.players.find((p) => p.name === 'Faris');
  assert.equal(faris.streak, 1);
  assert.equal(baba.worstStreak, 1);
});

test('a player who switches partners keeps one record but separate duos', () => {
  const s = deriveStats([
    game({ players: { a1: 'Baba', a2: 'Amo', b1: 'Faris', b2: 'Sara' }, scoreA: 31, scoreB: 5, winner: 'A' }),
    game({ players: { a1: 'Baba', a2: 'Faris', b1: 'Amo', b2: 'Sara' }, scoreA: 31, scoreB: 7, winner: 'A' }),
  ]);
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.games, 2);
  assert.equal(baba.wins, 2);
  assert.equal(s.duos.length, 4, 'Baba+Amo, Faris+Sara, Baba+Faris, Amo+Sara');
});

test('duo keys ignore name order and capitalisation', () => {
  const s = deriveStats([
    game({ players: { a1: 'Baba', a2: 'Amo', b1: 'X', b2: 'Y' }, scoreA: 31, scoreB: 0, winner: 'A' }),
    game({ players: { a1: 'amo', a2: 'BABA', b1: 'X', b2: 'Y' }, scoreA: 31, scoreB: 0, winner: 'A' }),
  ]);
  const duo = s.duos.find((d) => d.key === 'amo + baba');
  assert.equal(duo.games, 2);
});

test('a half-filled team counts the player but forms no duo', () => {
  const s = deriveStats([game({ players: { a1: 'Baba', a2: '', b1: 'Faris', b2: 'Sara' }, scoreA: 31, scoreB: 9, winner: 'A' })]);
  assert.equal(s.players.find((p) => p.name === 'Baba').games, 1);
  assert.equal(s.duos.length, 1, 'only the full team makes a duo');
});

test('bid success rate is attributed to the team that called the bid', () => {
  const s = deriveStats([
    game({
      players: BABA_AMO,
      rounds: [round('A', 7, 9), round('A', 9, 5), round('B', 8, 8)],
      scoreA: 0, scoreB: 8, winner: 'B',
    }),
  ]);
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.bidsCalled, 2);
  assert.equal(baba.bidsMade, 1);
  assert.equal(baba.bidPct, 50);
  const faris = s.players.find((p) => p.name === 'Faris');
  assert.equal(faris.bidPct, 100);
});

test('legacy player totals are carried over without inventing duos', () => {
  const s = deriveStats([], { baba: { name: 'Baba', gamesPlayed: 9, gamesWon: 6, roundsWon: 40, roundsPlayed: 70, pointsFor: 210 } });
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.games, 9);
  assert.equal(baba.wins, 6);
  assert.equal(baba.winPct, 67);
  assert.equal(baba.legacyGames, 9);
  assert.equal(s.duos.length, 0);
});

test('legacy totals add to, rather than replace, new games', () => {
  const s = deriveStats(
    [game({ players: BABA_AMO, scoreA: 31, scoreB: 4, winner: 'A' })],
    { baba: { name: 'Baba', gamesPlayed: 9, gamesWon: 6 } },
  );
  const baba = s.players.find((p) => p.name === 'Baba');
  assert.equal(baba.games, 10);
  assert.equal(baba.wins, 7);
  assert.equal(s.totals.games, 1, 'the all-time game count only counts logged games');
});

/* -------------------------------------------------------------- records */

test('comebackFor measures the deepest hole the winner climbed out of', () => {
  const g = game({
    players: BABA_AMO,
    rounds: [round('B', 9, 9), round('B', 9, 9), round('A', 13, 13), round('A', 13, 13)],
    scoreA: 26, scoreB: 18, winner: 'A',
  });
  assert.equal(comebackFor(g), 18);
  assert.equal(comebackFor(game({ players: BABA_AMO, rounds: [], scoreA: 1, scoreB: 0, winner: 'A' })), 0);
});

test('records pick out the biggest win, longest game and highest made bid', () => {
  const s = deriveStats([
    game({ dateKey: '2026-12-01', players: BABA_AMO, rounds: [round('A', 7, 9), round('A', 11, 11)], scoreA: 31, scoreB: 2, winner: 'A' }),
    game({ dateKey: '2026-12-02', players: BABA_AMO, rounds: [round('B', 13, 13)], scoreA: 0, scoreB: 31, winner: 'B' }),
  ]);
  assert.equal(s.records.biggestWin.margin, 31);
  assert.equal(s.records.biggestWin.by, 'Faris & Sara');
  assert.equal(s.records.longestGame.rounds, 2);
  assert.equal(s.records.shortestGame.rounds, 1);
  assert.equal(s.records.highestBidMade.bid, 13);
  assert.equal(s.records.highestBidMade.by, 'Faris & Sara');
  assert.deepEqual(s.totals, { games: 2, rounds: 3, days: 2 });
});

test('stats on an empty log are all zero rather than undefined', () => {
  const s = deriveStats([], {});
  assert.deepEqual(s.players, []);
  assert.equal(s.bestDuo, null);
  assert.equal(s.worstDuo, null);
  assert.equal(s.records.biggestWin, null);
  assert.deepEqual(s.totals, { games: 0, rounds: 0, days: 0 });
});

/* -------------------------------------------------------------- history */

test('groupByDate buckets games newest day first with a daily record', () => {
  const groups = groupByDate([
    game({ dateKey: '2026-12-01', players: BABA_AMO, scoreA: 31, scoreB: 2, winner: 'A' }),
    game({ dateKey: '2026-12-03', players: BABA_AMO, scoreA: 31, scoreB: 5, winner: 'A' }),
    game({ dateKey: '2026-12-03', players: BABA_AMO, scoreA: 8, scoreB: 31, winner: 'B' }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].dateKey, '2026-12-03');
  assert.equal(groups[0].games.length, 2);
  assert.equal(groups[0].winsA, 1);
  assert.equal(groups[0].winsB, 1);
  assert.equal(groups[1].dateKey, '2026-12-01');
});

/* ------------------------------------------------- ranking safeguards */

test('no duo is crowned best or worst before the minimum games together', () => {
  const two = deriveStats([
    game({ dateKey: '2026-12-01', players: BABA_AMO, scoreA: 31, scoreB: 2, winner: 'A' }),
    game({ dateKey: '2026-12-02', players: BABA_AMO, scoreA: 31, scoreB: 3, winner: 'A' }),
  ]);
  assert.equal(two.bestDuo, null, 'two games together is not a record');
  assert.equal(two.worstDuo, null);
  assert.equal(two.duos.length, 2, 'the duos still appear in the table');

  const three = deriveStats([
    game({ dateKey: '2026-12-01', players: BABA_AMO, scoreA: 31, scoreB: 2, winner: 'A' }),
    game({ dateKey: '2026-12-02', players: BABA_AMO, scoreA: 31, scoreB: 3, winner: 'A' }),
    game({ dateKey: '2026-12-03', players: BABA_AMO, scoreA: 4, scoreB: 31, winner: 'B' }),
  ]);
  assert.equal(three.bestDuo.names.join(' & '), 'Amo & Baba');
  assert.equal(three.worstDuo.names.join(' & '), 'Faris & Sara');
});

test('players are ranked by games played, not by a lucky single win', () => {
  const s = deriveStats(
    [game({ players: { a1: 'Newbie', a2: 'Other', b1: 'X', b2: 'Y' }, scoreA: 31, scoreB: 0, winner: 'A' })],
    { veteran: { name: 'Veteran', gamesPlayed: 40, gamesWon: 25 } },
  );
  assert.equal(s.players[0].name, 'Veteran', '40 games outrank one perfect game');
  assert.equal(s.players[0].winPct, 63);
});

test('streaks are only claimed for games with a full record', () => {
  const s = deriveStats([], { baba: { name: 'Baba', gamesPlayed: 9, gamesWon: 6 } });
  const baba = s.players[0];
  assert.equal(baba.loggedGames, 0, 'carried-over totals cannot produce a streak');
  assert.equal(baba.games, 9);
});

test('shortest game is withheld until there are two games to compare', () => {
  const one = deriveStats([game({ players: BABA_AMO, rounds: [round('A', 7, 9)], scoreA: 9, scoreB: 0, winner: 'A' })]);
  assert.equal(one.records.longestGame.rounds, 1);
  assert.equal(one.records.shortestGame, null);
});
