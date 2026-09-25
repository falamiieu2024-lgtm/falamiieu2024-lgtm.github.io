import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RULES,
  KABOOT_BID,
  describeRules,
  getGameStatus,
  isScorable,
  normalizeRules,
  otherTeam,
  sanitizeRounds,
  scoreGame,
  scoreRound,
  validateRound,
} from '../scoring.js';

const round = (bidTeam, bid, bidTeamTricks) => ({ bidTeam, bid, bidTeamTricks });

test('made bid scores the tricks actually won', () => {
  const result = scoreRound(round('A', 7, 9), DEFAULT_RULES);
  assert.equal(result.made, true);
  assert.deepEqual(result.delta, { A: 9, B: 4 });
});

test('exactly making the bid still counts as made', () => {
  const result = scoreRound(round('B', 8, 8), DEFAULT_RULES);
  assert.equal(result.made, true);
  assert.deepEqual(result.delta, { A: 5, B: 8 });
});

test('failed bid loses the value of the bid', () => {
  const result = scoreRound(round('A', 9, 6), DEFAULT_RULES);
  assert.equal(result.made, false);
  assert.deepEqual(result.delta, { A: -9, B: 7 });
});

test('successScoring "bid" awards the contract rather than the tricks', () => {
  const rules = { ...DEFAULT_RULES, successScoring: 'bid' };
  assert.deepEqual(scoreRound(round('A', 7, 11), rules).delta, { A: 7, B: 2 });
  // A failed bid is unaffected by that rule.
  assert.deepEqual(scoreRound(round('A', 7, 6), rules).delta, { A: -7, B: 7 });
});

test('defenderScoring "onSet" only pays defenders when the bid goes down', () => {
  const rules = { ...DEFAULT_RULES, defenderScoring: 'onSet' };
  assert.deepEqual(scoreRound(round('A', 7, 9), rules).delta, { A: 9, B: 0 });
  assert.deepEqual(scoreRound(round('A', 7, 5), rules).delta, { A: -7, B: 8 });
});

test('defenderScoring "never" keeps defenders on zero', () => {
  const rules = { ...DEFAULT_RULES, defenderScoring: 'never' };
  assert.deepEqual(scoreRound(round('A', 7, 5), rules).delta, { A: -7, B: 0 });
});

test('kaboot (13) is worth double, won or lost', () => {
  assert.deepEqual(scoreRound(round('A', KABOOT_BID, 13), DEFAULT_RULES).delta, { A: 26, B: 0 });
  assert.deepEqual(scoreRound(round('A', KABOOT_BID, 12), DEFAULT_RULES).delta, { A: -26, B: 1 });
});

test('kaboot doubling can be switched off', () => {
  const rules = { ...DEFAULT_RULES, kabootDoubles: false };
  assert.deepEqual(scoreRound(round('A', KABOOT_BID, 13), rules).delta, { A: 13, B: 0 });
  assert.deepEqual(scoreRound(round('A', KABOOT_BID, 11), rules).delta, { A: -13, B: 2 });
});

test('validateRound rejects incomplete and out-of-range rounds', () => {
  assert.deepEqual(validateRound({}, DEFAULT_RULES).length, 3);
  assert.ok(validateRound(round('A', 5, 9), DEFAULT_RULES)[0].includes('between 7 and 13'));
  assert.ok(validateRound(round('A', 7, 14), DEFAULT_RULES)[0].includes('between 0 and 13'));
  assert.ok(validateRound(round('C', 7, 9), DEFAULT_RULES)[0].includes('which team'));
  assert.deepEqual(validateRound(round('A', 7, 0), DEFAULT_RULES), []);
  // A lower minimum bid is legal when the table plays that way.
  assert.deepEqual(validateRound(round('A', 5, 9), { ...DEFAULT_RULES, minBid: 5 }), []);
});

test('scoreRound refuses to score a structurally impossible round', () => {
  assert.throws(() => scoreRound(round('A', 0, 9), DEFAULT_RULES), /Invalid round/);
  assert.throws(() => scoreRound(round('A', 7, 14), DEFAULT_RULES), /Invalid round/);
  assert.throws(() => scoreRound(round('C', 7, 9), DEFAULT_RULES), /Invalid round/);
});

test('raising the minimum bid still scores rounds already played', () => {
  // The round was legal when it was entered; a later rule change must not orphan it.
  const played = round('A', 5, 9);
  assert.deepEqual(scoreRound(played, { ...DEFAULT_RULES, minBid: 7 }).delta, { A: 9, B: 4 });
  assert.equal(validateRound(played, { ...DEFAULT_RULES, minBid: 7 }).length, 1);
});

test('sanitizeRounds keeps only rounds that can be scored', () => {
  const kept = sanitizeRounds([round('A', 7, 9), round('A', 7, 99), null, { bidTeam: 'B' }, round('B', 13, 13)]);
  assert.deepEqual(kept, [round('A', 7, 9), round('B', 13, 13)]);
  assert.deepEqual(sanitizeRounds(undefined), []);
  assert.equal(isScorable(round('B', 1, 0)), true);
});

test('scoreGame accumulates running totals per round', () => {
  const rounds = [round('A', 7, 9), round('B', 8, 6), round('A', 10, 11)];
  const { totals, rows } = scoreGame(rounds, DEFAULT_RULES);
  assert.deepEqual(rows[0].totals, { A: 9, B: 4 });
  assert.deepEqual(rows[1].totals, { A: 16, B: -4 });
  assert.deepEqual(rows[2].totals, { A: 27, B: -2 });
  assert.deepEqual(totals, { A: 27, B: -2 });
  assert.equal(rows[2].number, 3);
});

test('game is unfinished until a team reaches the target', () => {
  const status = getGameStatus([round('A', 7, 9)], DEFAULT_RULES);
  assert.equal(status.finished, false);
  assert.equal(status.winner, null);
  assert.deepEqual(status.remaining, { A: 32, B: 37 });
});

test('game finishes when a team reaches the target', () => {
  const rounds = [round('A', 11, 11), round('A', 11, 11), round('A', 11, 11), round('A', 11, 11)];
  const status = getGameStatus(rounds, DEFAULT_RULES);
  assert.equal(status.finished, true);
  assert.equal(status.winner, 'A');
});

test('a tie at or above the target keeps the game alive', () => {
  const rounds = [round('A', 7, 7), round('B', 7, 7), round('A', 7, 7), round('B', 7, 7)];
  // Every hand: bidder +7, defenders +6 -> both teams land on 26 after four hands.
  const status = getGameStatus(rounds, { ...DEFAULT_RULES, targetScore: 26 });
  assert.deepEqual(status.totals, { A: 26, B: 26 });
  assert.equal(status.finished, false);
  assert.match(status.note, /play another hand/i);
});

test('the higher score wins when both teams cross the target together', () => {
  const status = getGameStatus([round('A', 12, 12)], { ...DEFAULT_RULES, targetScore: 1 });
  assert.equal(status.finished, true);
  assert.equal(status.winner, 'A');
});

test('winnerMustBeBidder defers the win until the leader bids the hand', () => {
  const rules = { ...DEFAULT_RULES, targetScore: 20, winnerMustBeBidder: true };
  // A is past 20, but the last hand was bid by B, so the win has to wait.
  const pending = getGameStatus([round('A', 7, 10), round('A', 7, 11), round('B', 7, 9)], rules);
  assert.deepEqual(pending.totals, { A: 25, B: 14 });
  assert.equal(pending.finished, false);
  assert.equal(pending.winner, null);
  assert.match(pending.note, /only be won on a hand your team bid/i);

  const finished = getGameStatus(
    [round('A', 7, 10), round('A', 7, 11), round('B', 7, 9), round('A', 7, 8)],
    rules,
  );
  assert.equal(finished.finished, true);
  assert.equal(finished.winner, 'A');
});

test('normalizeRules repairs junk from old or hand-edited saves', () => {
  const rules = normalizeRules({
    targetScore: '61',
    minBid: 99,
    successScoring: 'nonsense',
    defenderScoring: undefined,
    kabootDoubles: 0,
  });
  assert.equal(rules.targetScore, 61);
  assert.equal(rules.minBid, 13);
  assert.equal(rules.successScoring, 'tricks');
  assert.equal(rules.defenderScoring, 'always');
  assert.equal(rules.kabootDoubles, false);
  assert.equal(rules.winnerMustBeBidder, false);
});

test('otherTeam flips sides', () => {
  assert.equal(otherTeam('A'), 'B');
  assert.equal(otherTeam('B'), 'A');
});

test('describeRules summarises the active ruleset', () => {
  assert.match(describeRules(DEFAULT_RULES), /first to 41/);
  assert.match(describeRules({ ...DEFAULT_RULES, defenderScoring: 'never' }), /defenders score nothing/);
});
