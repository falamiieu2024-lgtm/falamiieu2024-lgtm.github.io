/**
 * Tarneeb scoring engine.
 *
 * Pure functions only — no DOM, no storage. Everything the UI shows is derived
 * from the raw rounds the user typed in, so changing a rule re-scores the whole
 * game instead of leaving stale point totals behind.
 *
 * Tarneeb is played in several regional variants, so the rules that actually
 * differ between tables are exposed in `DEFAULT_RULES` instead of baked in.
 */

export const TRICKS_PER_HAND = 13;
export const MAX_BID = TRICKS_PER_HAND;
export const KABOOT_BID = TRICKS_PER_HAND; // bidding all 13 tricks
export const TEAM_IDS = ['A', 'B'];

// U+FE0E forces text presentation, so the suits take the CSS colour instead of
// being drawn as (always dark) emoji.
export const SUITS = [
  { id: 'S', label: 'Spades', symbol: '♠︎', red: false },
  { id: 'H', label: 'Hearts', symbol: '♥︎', red: true },
  { id: 'D', label: 'Diamonds', symbol: '♦︎', red: true },
  { id: 'C', label: 'Clubs', symbol: '♣︎', red: false },
];

/** Most common ruleset: "Tarneeb 41". */
export const DEFAULT_RULES = {
  /** Points needed to win the game (31 / 41 / 61 are all played). */
  targetScore: 41,
  /** Lowest bid allowed. 7 is standard (a majority of the 13 tricks). */
  minBid: 7,
  /** Made contract scores: 'tricks' = tricks actually won, 'bid' = the bid. */
  successScoring: 'tricks',
  /** Defenders score their tricks: 'always' | 'onSet' (only if they set the bid) | 'never'. */
  defenderScoring: 'always',
  /** A bid of 13 ("kaboot") is worth double, won or lost. */
  kabootDoubles: true,
  /** Game can only be won on a hand your own team bid. */
  winnerMustBeBidder: false,
};

export const RULE_LIMITS = {
  targetScore: { min: 11, max: 200 },
  minBid: { min: 1, max: MAX_BID },
};

const clampInt = (value, min, max, fallback) => {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

/** Coerce anything (old saved games, hand-edited JSON) into a usable ruleset. */
export function normalizeRules(rules = {}) {
  const merged = { ...DEFAULT_RULES, ...rules };
  return {
    targetScore: clampInt(
      merged.targetScore,
      RULE_LIMITS.targetScore.min,
      RULE_LIMITS.targetScore.max,
      DEFAULT_RULES.targetScore,
    ),
    minBid: clampInt(merged.minBid, RULE_LIMITS.minBid.min, RULE_LIMITS.minBid.max, DEFAULT_RULES.minBid),
    successScoring: oneOf(merged.successScoring, ['tricks', 'bid'], DEFAULT_RULES.successScoring),
    defenderScoring: oneOf(merged.defenderScoring, ['always', 'onSet', 'never'], DEFAULT_RULES.defenderScoring),
    kabootDoubles: Boolean(merged.kabootDoubles),
    winnerMustBeBidder: Boolean(merged.winnerMustBeBidder),
  };
}

export const otherTeam = (teamId) => (teamId === 'A' ? 'B' : 'A');

/**
 * Problems that make a round impossible to score at all, whatever the rules.
 * Kept separate from `validateRound` so that raising the table's minimum bid
 * never orphans rounds that were already played and scored.
 */
function structuralErrors(round) {
  const errors = [];
  if (!TEAM_IDS.includes(round?.bidTeam)) {
    errors.push('Choose which team won the bid.');
  }
  if (!Number.isInteger(round?.bid)) {
    errors.push('Choose a bid.');
  } else if (round.bid < 1 || round.bid > MAX_BID) {
    errors.push(`Bid must be between 1 and ${MAX_BID}.`);
  }
  if (!Number.isInteger(round?.bidTeamTricks)) {
    errors.push('Enter how many tricks the bidding team took.');
  } else if (round.bidTeamTricks < 0 || round.bidTeamTricks > TRICKS_PER_HAND) {
    errors.push(`Tricks must be between 0 and ${TRICKS_PER_HAND}.`);
  }
  return errors;
}

/** True when a round can be scored, ignoring table rules such as the minimum bid. */
export const isScorable = (round) => structuralErrors(round).length === 0;

/** Drop anything unscoreable — used when reading a game back from storage. */
export const sanitizeRounds = (rounds) => (Array.isArray(rounds) ? rounds.filter(isScorable) : []);

/**
 * Check a single round for entry, including the table's rules.
 * @returns {string[]} human-readable problems; empty means the round is valid.
 */
export function validateRound(round, rules = DEFAULT_RULES) {
  const r = normalizeRules(rules);
  const errors = structuralErrors(round);
  if (!errors.length && round.bid < r.minBid) {
    errors.push(`Bid must be between ${r.minBid} and ${MAX_BID}.`);
  }
  return errors;
}

/**
 * Score one hand.
 * @param {{bidTeam:'A'|'B', bid:number, bidTeamTricks:number}} round
 * @param {object} rules
 * @returns {{made:boolean, kaboot:boolean, bidTeamTricks:number, defenderTricks:number,
 *            bidTeamPoints:number, defenderPoints:number, delta:{A:number,B:number}}}
 */
export function scoreRound(round, rules = DEFAULT_RULES) {
  const r = normalizeRules(rules);
  const errors = structuralErrors(round);
  if (errors.length) throw new Error(`Invalid round: ${errors.join(' ')}`);

  const bidTeamTricks = round.bidTeamTricks;
  const defenderTricks = TRICKS_PER_HAND - bidTeamTricks;
  const made = bidTeamTricks >= round.bid;
  const kaboot = round.bid === KABOOT_BID && r.kabootDoubles;

  let bidTeamPoints;
  if (kaboot) {
    // All-or-nothing: double the bid either way.
    bidTeamPoints = made ? KABOOT_BID * 2 : -(KABOOT_BID * 2);
  } else if (made) {
    bidTeamPoints = r.successScoring === 'bid' ? round.bid : bidTeamTricks;
  } else {
    bidTeamPoints = -round.bid;
  }

  let defenderPoints = 0;
  if (r.defenderScoring === 'always' || (r.defenderScoring === 'onSet' && !made)) {
    defenderPoints = defenderTricks;
  }

  const defenders = otherTeam(round.bidTeam);
  const delta = { A: 0, B: 0 };
  delta[round.bidTeam] = bidTeamPoints;
  delta[defenders] = defenderPoints;

  return { made, kaboot, bidTeamTricks, defenderTricks, bidTeamPoints, defenderPoints, delta };
}

/**
 * Score every round in order.
 * @returns {{totals:{A:number,B:number}, rows:Array}} running totals plus one row per round.
 */
export function scoreGame(rounds = [], rules = DEFAULT_RULES) {
  const r = normalizeRules(rules);
  const totals = { A: 0, B: 0 };
  const rows = rounds.map((round, index) => {
    const result = scoreRound(round, r);
    totals.A += result.delta.A;
    totals.B += result.delta.B;
    return {
      index,
      number: index + 1,
      round,
      ...result,
      totals: { ...totals },
    };
  });
  return { totals: { ...totals }, rows };
}

/**
 * Decide whether the game is over.
 *
 * If both teams cross the target in the same hand the higher score wins; a tie
 * at or above the target means you keep playing.
 */
export function getGameStatus(rounds = [], rules = DEFAULT_RULES) {
  const r = normalizeRules(rules);
  const { totals, rows } = scoreGame(rounds, r);
  const base = {
    totals,
    rows,
    finished: false,
    winner: null,
    note: '',
    remaining: {
      A: Math.max(0, r.targetScore - totals.A),
      B: Math.max(0, r.targetScore - totals.B),
    },
  };

  const reached = TEAM_IDS.filter((id) => totals[id] >= r.targetScore);
  if (reached.length === 0) return base;

  if (reached.length === 2 && totals.A === totals.B) {
    return { ...base, note: 'Both teams are level at or above the target — play another hand.' };
  }

  const winner = reached.length === 1 ? reached[0] : totals.A > totals.B ? 'A' : 'B';

  if (r.winnerMustBeBidder) {
    const lastRound = rounds[rounds.length - 1];
    if (!lastRound || lastRound.bidTeam !== winner) {
      return {
        ...base,
        note: 'Target reached, but the game can only be won on a hand your team bid — play another hand.',
      };
    }
  }

  return { ...base, finished: true, winner };
}

/** One-line description of the active ruleset, for the UI and shared summaries. */
export function describeRules(rules = DEFAULT_RULES) {
  const r = normalizeRules(rules);
  const parts = [
    `first to ${r.targetScore}`,
    `min bid ${r.minBid}`,
    r.successScoring === 'bid' ? 'made bid scores the bid' : 'made bid scores tricks won',
  ];
  if (r.defenderScoring === 'always') parts.push('defenders score their tricks');
  else if (r.defenderScoring === 'onSet') parts.push('defenders score only when they set the bid');
  else parts.push('defenders score nothing');
  if (r.kabootDoubles) parts.push('13 counts double');
  if (r.winnerMustBeBidder) parts.push('must be the bidding team to win');
  return parts.join(' · ');
}
