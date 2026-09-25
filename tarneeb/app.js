/**
 * Tarneeb Scorer — UI, state and persistence.
 *
 * The only thing stored is what the user actually typed (team names, rules and
 * the raw rounds). Every number on screen is derived from that through
 * scoring.js, so editing a round or changing a rule re-scores the whole game.
 */

import {
  DEFAULT_RULES,
  MAX_BID,
  SUITS,
  TEAM_IDS,
  TRICKS_PER_HAND,
  describeRules,
  getGameStatus,
  normalizeRules,
  otherTeam,
  sanitizeRounds,
  scoreRound,
  validateRound,
} from './scoring.js';

const STORAGE_KEY = 'tarneeb.game.v1';
const THEME_KEY = 'tarneeb.theme';
const DEFAULT_NAMES = { A: 'Us', B: 'Them' };

const $ = (id) => document.getElementById(id);

const ICON = {
  edit: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  delete:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M18.5 6 17.5 20h-11L5.5 6"/><path d="M10 11v5M14 11v5"/></svg>',
};

const el = {
  themeToggle: $('theme-toggle'),
  themeIcon: $('theme-icon'),
  themeLabel: $('theme-label'),
  gameNote: $('game-note'),
  liveStatus: $('live-status'),
  winBanner: $('win-banner'),
  winText: $('win-text'),
  winDetail: $('win-detail'),
  entryHeading: $('entry-heading'),
  roundForm: $('round-form'),
  bidderChips: $('bidder-chips'),
  bidChips: $('bid-chips'),
  bidHint: $('bid-hint'),
  trumpChips: $('trump-chips'),
  tricksChips: $('tricks-chips'),
  tricksLegend: $('tricks-legend'),
  preview: $('preview'),
  submitRound: $('submit-round'),
  historyBody: $('history-body'),
  historyEmpty: $('history-empty'),
  historyTable: $('history-table'),
  settings: $('settings'),
  settingsForm: $('settings-form'),
  rulesSummary: $('rules-summary'),
};

const emptyDraft = () => ({ bidTeam: null, bid: null, trump: null, bidTeamTricks: null });

let state = {
  teams: { ...DEFAULT_NAMES },
  rules: { ...DEFAULT_RULES },
  rounds: [],
  draft: emptyDraft(),
  editingIndex: null,
};

/* ---------------------------------------------------------------- storage */

function save() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        teams: state.teams,
        rules: state.rules,
        rounds: state.rounds,
        draft: state.draft,
      }),
    );
  } catch {
    /* private browsing or a full quota — the game still works for this session */
  }
}

function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  try {
    const saved = JSON.parse(raw);
    state.teams = {
      A: typeof saved?.teams?.A === 'string' && saved.teams.A.trim() ? saved.teams.A : DEFAULT_NAMES.A,
      B: typeof saved?.teams?.B === 'string' && saved.teams.B.trim() ? saved.teams.B : DEFAULT_NAMES.B,
    };
    state.rules = normalizeRules(saved?.rules);
    state.rounds = sanitizeRounds(saved?.rounds);
    state.draft = { ...emptyDraft(), ...(saved?.draft || {}) };
  } catch {
    state = { teams: { ...DEFAULT_NAMES }, rules: { ...DEFAULT_RULES }, rounds: [], draft: emptyDraft(), editingIndex: null };
  }
}

/* ------------------------------------------------------------------ theme */

function applyTheme(theme) {
  const dark =
    theme === 'dark' ||
    (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  el.themeToggle.setAttribute('aria-pressed', String(dark));
  el.themeIcon.textContent = dark ? '☽' : '☀';
  el.themeLabel.textContent = dark ? 'Switch to light theme' : 'Switch to dark theme';
}

function initTheme() {
  let stored = null;
  try {
    stored = localStorage.getItem(THEME_KEY);
  } catch {
    /* ignore */
  }
  applyTheme(stored || 'auto');

  // While on "auto", follow the system if it flips mid-game.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!document.documentElement.hasAttribute('data-theme')) applyTheme('auto');
  });

  el.themeToggle.addEventListener('click', () => {
    const nowDark = el.themeToggle.getAttribute('aria-pressed') === 'true';
    const next = nowDark ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* ignore */
    }
  });
}

/* ----------------------------------------------------------------- helpers */

const teamName = (id) => state.teams[id] || DEFAULT_NAMES[id];
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const suitById = (id) => SUITS.find((s) => s.id === id) || null;

function suitMarkup(trumpId) {
  const suit = suitById(trumpId);
  if (!suit) return '';
  return `<span class="${suit.red ? 'suit-red' : ''}" aria-hidden="true">${suit.symbol}</span><span class="sr-only"> ${suit.label}</span>`;
}

function announce(message) {
  el.liveStatus.textContent = message;
}

/** Build one radio "chip". */
function chip({ name, value, checked, label, extraClass = '' }) {
  const id = `${name}-${String(value).replace(/\W/g, '')}`;
  const wrapper = document.createElement('label');
  wrapper.className = `chip ${extraClass} ${checked ? 'is-selected' : ''}`.trim();
  wrapper.setAttribute('for', id);
  wrapper.innerHTML = `
    <input type="radio" id="${id}" name="${name}" value="${value}"${checked ? ' checked' : ''} />
    <span>${label}</span>
  `;
  return wrapper;
}

/* --------------------------------------------------------------- rendering */

/**
 * The chip rows only need rebuilding when their structure changes (team names
 * or the minimum bid); otherwise we just move the selection so focus survives.
 */
let formSignature = '';

function renderForm() {
  const signature = `${state.rules.minBid}|${state.rules.kabootDoubles}|${teamName('A')}|${teamName('B')}`;
  if (signature !== formSignature) {
    formSignature = signature;

    el.bidderChips.replaceChildren(
      ...TEAM_IDS.map((id) =>
        chip({ name: 'bidTeam', value: id, checked: state.draft.bidTeam === id, label: escapeHtml(teamName(id)) }),
      ),
    );

    const bids = [];
    for (let bid = state.rules.minBid; bid <= MAX_BID; bid += 1) bids.push(bid);
    el.bidChips.replaceChildren(
      ...bids.map((bid) => chip({ name: 'bid', value: bid, checked: state.draft.bid === bid, label: String(bid) })),
    );
    el.bidHint.textContent = state.rules.kabootDoubles
      ? `(${state.rules.minBid}–${MAX_BID} · 13 is kaboot, worth double)`
      : `(${state.rules.minBid}–${MAX_BID})`;

    el.trumpChips.replaceChildren(
      ...SUITS.map((suit) =>
        chip({
          name: 'trump',
          value: suit.id,
          checked: state.draft.trump === suit.id,
          label: `<span aria-hidden="true">${suit.symbol}</span><span class="sr-only">${suit.label}</span>`,
          extraClass: suit.red ? 'suit-red' : '',
        }),
      ),
    );

    const tricks = [];
    for (let t = 0; t <= TRICKS_PER_HAND; t += 1) tricks.push(t);
    el.tricksChips.replaceChildren(
      ...tricks.map((t) =>
        chip({ name: 'bidTeamTricks', value: t, checked: state.draft.bidTeamTricks === t, label: String(t) }),
      ),
    );
  }

  syncFormSelection();

  const bidder = state.draft.bidTeam;
  el.tricksLegend.textContent = bidder
    ? `Tricks won by ${teamName(bidder)}`
    : 'Tricks won by the bidding team';

  const editing = state.editingIndex !== null;
  el.entryHeading.textContent = editing ? `Editing round ${state.editingIndex + 1}` : `Round ${state.rounds.length + 1}`;
  el.submitRound.textContent = editing ? 'Save round' : 'Add round';
  document.querySelector('[data-action="cancel-edit"]').hidden = !editing;
}

/** Reflect the draft onto the already-built radios without rebuilding them. */
function syncFormSelection() {
  const values = {
    bidTeam: state.draft.bidTeam,
    bid: state.draft.bid,
    trump: state.draft.trump,
    bidTeamTricks: state.draft.bidTeamTricks,
  };
  for (const [name, value] of Object.entries(values)) {
    el.roundForm.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
      const selected = value !== null && String(value) === input.value;
      input.checked = selected;
      input.closest('.chip')?.classList.toggle('is-selected', selected);
    });
  }
}

function renderPreview() {
  const draft = draftRound();
  const errors = validateRound(draft, state.rules);
  el.submitRound.disabled = errors.length > 0;

  if (errors.length) {
    el.preview.textContent = errors[0];
    return;
  }

  const result = scoreRound(draft, state.rules);
  const { totals } = getGameStatus(roundsWithDraft(), state.rules);
  const defenders = otherTeam(draft.bidTeam);
  el.preview.innerHTML = `
    <strong>${result.made ? 'Contract made' : 'Contract down'}</strong>
    <span>&middot;</span>
    <span>${escapeHtml(teamName(draft.bidTeam))} ${signed(result.bidTeamPoints)}</span>
    <span>&middot;</span>
    <span>${escapeHtml(teamName(defenders))} ${signed(result.defenderPoints)}</span>
    <span>&middot;</span>
    <span class="hint">new score ${totals.A}&ndash;${totals.B}</span>
  `;
}

function renderScoreboard() {
  const status = getGameStatus(state.rounds, state.rules);

  for (const id of TEAM_IDS) {
    $(`team-name-${id}`).textContent = teamName(id);
    $(`team-score-${id}`).textContent = String(status.totals[id]);
    $(`team-meta-${id}`).textContent = status.finished
      ? status.winner === id
        ? 'Winner'
        : 'Final'
      : `${status.remaining[id]} to win`;
    $(`history-head-${id}`).textContent = teamName(id);
  }

  el.gameNote.hidden = !status.note;
  el.gameNote.textContent = status.note;

  el.winBanner.hidden = !status.finished;
  if (status.finished) {
    const hands = state.rounds.length;
    el.winText.textContent = `${teamName(status.winner)} win`;
    el.winDetail.textContent = `${status.totals[status.winner]}–${status.totals[otherTeam(status.winner)]} after ${hands} ${hands === 1 ? 'hand' : 'hands'}.`;
  }

  el.rulesSummary.textContent = describeRules(state.rules);
  return status;
}

function renderHistory(status) {
  const rows = status.rows;
  el.historyEmpty.hidden = rows.length > 0;
  el.historyTable.hidden = rows.length === 0;
  document.querySelector('[data-action="undo"]').hidden = rows.length === 0;

  el.historyBody.replaceChildren(
    ...rows.map((row) => {
      const tr = document.createElement('tr');
      tr.className = state.editingIndex === row.index ? 'is-editing' : '';
      const bidder = escapeHtml(teamName(row.round.bidTeam));
      const trump = suitMarkup(row.round.trump);

      tr.innerHTML = `
        <th scope="row" class="num">${row.number}</th>
        <td>
          <span class="contract">
            <span>${bidder} bid ${row.round.bid}${trump}</span>
            <span class="tag ${row.made ? 'made' : 'down'}">${row.made ? 'made' : 'down'}</span>
          </span>
          <span class="running">took ${row.bidTeamTricks} of ${TRICKS_PER_HAND}</span>
        </td>
        <td class="num ${row.delta.A > 0 ? 'points-up' : row.delta.A < 0 ? 'points-down' : ''}">
          ${signed(row.delta.A)}<span class="running">${row.totals.A}</span>
        </td>
        <td class="num ${row.delta.B > 0 ? 'points-up' : row.delta.B < 0 ? 'points-down' : ''}">
          ${signed(row.delta.B)}<span class="running">${row.totals.B}</span>
        </td>
        <td>
          <span class="row-actions">
            <button type="button" class="link-button" data-action="edit" data-index="${row.index}">
              ${ICON.edit}<span class="sr-only">Edit round ${row.number}</span>
            </button>
            <button type="button" class="link-button" data-action="delete" data-index="${row.index}">
              ${ICON.delete}<span class="sr-only">Delete round ${row.number}</span>
            </button>
          </span>
        </td>
      `;
      return tr;
    }),
  );
}

function renderSettings() {
  const f = el.settingsForm;
  f.elements.nameA.value = state.teams.A;
  f.elements.nameB.value = state.teams.B;
  f.elements.targetScore.value = state.rules.targetScore;
  f.elements.minBid.value = state.rules.minBid;
  f.elements.successScoring.value = state.rules.successScoring;
  f.elements.defenderScoring.value = state.rules.defenderScoring;
  f.elements.kabootDoubles.checked = state.rules.kabootDoubles;
  f.elements.winnerMustBeBidder.checked = state.rules.winnerMustBeBidder;
}

function render({ skipSettings = false } = {}) {
  const status = renderScoreboard();
  renderForm();
  renderPreview();
  renderHistory(status);
  if (!skipSettings) renderSettings();
  save();
  return status;
}

/* ------------------------------------------------------------------ rounds */

function draftRound() {
  return {
    bidTeam: state.draft.bidTeam,
    bid: state.draft.bid,
    bidTeamTricks: state.draft.bidTeamTricks,
    trump: state.draft.trump,
  };
}

/** Rounds as they would be with the current draft applied — used for the preview. */
function roundsWithDraft() {
  const draft = draftRound();
  if (validateRound(draft, state.rules).length) return state.rounds;
  if (state.editingIndex !== null) {
    const copy = state.rounds.slice();
    copy[state.editingIndex] = draft;
    return copy;
  }
  return [...state.rounds, draft];
}

function submitRound(event) {
  event.preventDefault();
  const round = draftRound();
  if (validateRound(round, state.rules).length) return;

  const editing = state.editingIndex !== null;
  const number = editing ? state.editingIndex + 1 : state.rounds.length + 1;
  if (editing) {
    state.rounds[state.editingIndex] = round;
    state.editingIndex = null;
  } else {
    state.rounds.push(round);
  }

  state.draft = emptyDraft();
  const status = render();

  // The submit button disables itself once the draft is empty, so move focus
  // somewhere useful instead of letting it fall back to the document.
  el.bidderChips.querySelector('input')?.focus();

  if (status.finished) {
    announce(`${teamName(status.winner)} win, ${status.totals.A} to ${status.totals.B}.`);
    el.winBanner.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } else {
    announce(
      `Round ${number} ${editing ? 'updated' : 'added'}. ${teamName('A')} ${status.totals.A}, ${teamName('B')} ${status.totals.B}.`,
    );
  }
}

function editRound(index) {
  const round = state.rounds[index];
  if (!round) return;
  state.draft = {
    bidTeam: round.bidTeam,
    bid: round.bid,
    trump: round.trump ?? null,
    bidTeamTricks: round.bidTeamTricks,
  };
  state.editingIndex = index;
  render();
  el.roundForm.scrollIntoView({ block: 'center', behavior: 'smooth' });
  announce(`Editing round ${index + 1}.`);
}

function cancelEdit() {
  state.editingIndex = null;
  state.draft = emptyDraft();
  render();
  announce('Edit cancelled.');
}

function deleteRound(index) {
  const round = state.rounds[index];
  if (!round) return;
  if (!window.confirm(`Delete round ${index + 1}?`)) return;
  state.rounds.splice(index, 1);
  if (state.editingIndex === index) {
    state.editingIndex = null;
    state.draft = emptyDraft();
  } else if (state.editingIndex !== null && state.editingIndex > index) {
    state.editingIndex -= 1;
  }
  const status = render();
  announce(`Round ${index + 1} deleted. ${teamName('A')} ${status.totals.A}, ${teamName('B')} ${status.totals.B}.`);
}

function undoLast() {
  if (!state.rounds.length) return;
  const removed = state.rounds.pop();
  state.editingIndex = null;
  state.draft = {
    bidTeam: removed.bidTeam,
    bid: removed.bid,
    trump: removed.trump ?? null,
    bidTeamTricks: removed.bidTeamTricks,
  };
  const status = render();
  announce(`Last round undone and reopened for editing. ${teamName('A')} ${status.totals.A}, ${teamName('B')} ${status.totals.B}.`);
}

function rematch() {
  if (state.rounds.length && !window.confirm('Start a new game? The current rounds will be cleared.')) return;
  state.rounds = [];
  state.draft = emptyDraft();
  state.editingIndex = null;
  render();
  el.settings.open = false;
  announce('New game started.');
}

function resetAll() {
  if (!window.confirm('Reset teams, rules and all rounds?')) return;
  state = { teams: { ...DEFAULT_NAMES }, rules: { ...DEFAULT_RULES }, rounds: [], draft: emptyDraft(), editingIndex: null };
  formSignature = '';
  render();
  announce('Everything reset.');
}

/* ---------------------------------------------------------------- sharing */

function buildSummary() {
  const status = getGameStatus(state.rounds, state.rules);
  const lines = [
    `Tarneeb — ${teamName('A')} ${status.totals.A} : ${status.totals.B} ${teamName('B')}`,
    status.finished
      ? `Winner: ${teamName(status.winner)} after ${state.rounds.length} ${state.rounds.length === 1 ? 'hand' : 'hands'}`
      : `In progress after ${state.rounds.length} ${state.rounds.length === 1 ? 'hand' : 'hands'}`,
    describeRules(state.rules),
    '',
  ];
  for (const row of status.rows) {
    const suit = suitById(row.round.trump);
    lines.push(
      `${row.number}. ${teamName(row.round.bidTeam)} bid ${row.round.bid}${suit ? ` ${suit.symbol}` : ''}` +
        `, took ${row.bidTeamTricks} — ${row.made ? 'made' : 'down'} ` +
        `(${signed(row.delta.A)} / ${signed(row.delta.B)}) → ${row.totals.A}–${row.totals.B}`,
    );
  }
  return lines.join('\n');
}

async function copySummary() {
  const text = buildSummary();
  try {
    await navigator.clipboard.writeText(text);
    announce('Summary copied to the clipboard.');
    flash('Copied');
  } catch {
    // Clipboard API needs a secure context and permission; fall back to a prompt.
    window.prompt('Copy the summary:', text);
  }
}

let flashTimer = null;
/** Briefly replace the preview line with a confirmation, then put it back. */
function flash(message) {
  el.preview.textContent = message;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(renderPreview, 1400);
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

/* ------------------------------------------------------------------ events */

function onRoundFormChange(event) {
  const input = event.target;
  if (!input.name) return;
  if (input.name === 'bidTeam' || input.name === 'trump') {
    state.draft[input.name] = input.value;
  } else {
    state.draft[input.name] = Number(input.value);
  }
  renderForm();
  renderPreview();
  save();
}

/** Trump is optional, so tapping the selected suit again clears it. */
function onTrumpClick(event) {
  const input = event.target.closest('.chip')?.querySelector('input');
  if (!input || state.draft.trump !== input.value) return;
  event.preventDefault(); // stop the label from re-checking the radio
  state.draft.trump = null;
  renderForm();
  renderPreview();
  save();
}

function onSettingsChange() {
  const f = el.settingsForm;
  state.teams = {
    A: f.elements.nameA.value.trim() || DEFAULT_NAMES.A,
    B: f.elements.nameB.value.trim() || DEFAULT_NAMES.B,
  };
  state.rules = normalizeRules({
    targetScore: f.elements.targetScore.value,
    minBid: f.elements.minBid.value,
    successScoring: f.elements.successScoring.value,
    defenderScoring: f.elements.defenderScoring.value,
    kabootDoubles: f.elements.kabootDoubles.checked,
    winnerMustBeBidder: f.elements.winnerMustBeBidder.checked,
  });
  // A draft bid can fall outside a newly raised minimum.
  if (state.draft.bid !== null && state.draft.bid < state.rules.minBid) state.draft.bid = null;
  render({ skipSettings: true });
}

function onDocumentClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const index = Number(button.dataset.index);

  switch (button.dataset.action) {
    case 'edit':
      editRound(index);
      break;
    case 'delete':
      deleteRound(index);
      break;
    case 'undo':
      undoLast();
      break;
    case 'cancel-edit':
      cancelEdit();
      break;
    case 'clear-draft':
      state.draft = emptyDraft();
      render();
      announce('Entry cleared.');
      break;
    case 'rematch':
      rematch();
      break;
    case 'reset-all':
      resetAll();
      break;
    case 'copy-summary':
      copySummary();
      break;
    default:
      break;
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* offline support is a bonus, never a requirement */
    });
  });
}

/* -------------------------------------------------------------------- init */

load();
initTheme();
el.roundForm.addEventListener('change', onRoundFormChange);
el.roundForm.addEventListener('submit', submitRound);
el.trumpChips.addEventListener('click', onTrumpClick);
el.settingsForm.addEventListener('input', onSettingsChange);
el.settingsForm.addEventListener('submit', (event) => event.preventDefault());
document.addEventListener('click', onDocumentClick);
render();
registerServiceWorker();
