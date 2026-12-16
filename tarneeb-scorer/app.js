/**
 * Tarneeb Scorer — UI, state and persistence.
 *
 * Persistence notes (this is what the rewrite is for):
 *  - Everything is written on every change, plus again when the page is hidden
 *    or closed, so backgrounding the app on a phone cannot lose a game.
 *  - A known-good copy is kept under a second key and used if the main one is
 *    ever unreadable, and a third copy goes into IndexedDB, which is read back
 *    when localStorage turns up empty.
 *  - The old v3 save is read once and migrated, and is then left untouched.
 *  - If the browser refuses to store anything (private browsing), the app says
 *    so in a banner instead of pretending to save.
 *  - None of that survives a phone being replaced, so the app asks for a
 *    backup file now and then and hands it to the share sheet, where it can
 *    land somewhere outside the browser.
 */

import {
  MIN_BID,
  TOTAL_TRICKS,
  computeDeltas,
  dateKeyOf,
  deriveStats,
  emptyState,
  groupByDate,
  migrate,
  totalsFor,
  winnerFor,
} from './core.js';
import { mirrorClear, mirrorLoad, mirrorSave } from './storage.js';

const KEY = 'tarneeb_scorer_state_v4';
const BACKUP_KEY = 'tarneeb_scorer_backup_v4';
const LEGACY_KEY = 'tarneeb_scorer_state_v3';

/** Games since the last backup before the app brings it up. */
const NUDGE_AFTER_GAMES = 5;
/** Days since the last backup before the app brings it up again. */
const NUDGE_AFTER_DAYS = 14;
/** Games on record before a first backup is ever suggested. */
const NUDGE_FIRST_AT = 3;

const $ = (id) => document.getElementById(id);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

let state = emptyState();
let formState = { bidTeam: 'A', bid: MIN_BID, bidPoints: MIN_BID };
let activeTab = 'game';
let storageOk = true;
let rescuedFromLegacy = false;
let nudgeDismissed = false;
let mirrorTimer = null;
// Nothing is written to the mirror until the startup read has had its say,
// or an empty first render could overwrite the very copy it is about to need.
let mirrorReady = false;
let toastTimer = null;
let reloading = false;

/* -------------------------------------------------------------- storage */

function storageAvailable() {
  try {
    const probe = '__tarneeb_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function readKey(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** True when a save holds nothing worth keeping. */
function isEmpty(s) {
  return (
    !s.games.length &&
    !s.current.rounds.length &&
    !Object.keys(s.legacyPlayers || {}).length
  );
}

function load() {
  storageOk = storageAvailable();

  // Current save first, then the known-good copy.
  state = migrate(readKey(KEY) || readKey(BACKUP_KEY));

  // Only fall back to the old app's save while we have nothing of our own.
  // Testing emptiness rather than absence matters: simply opening this version
  // writes an empty save, which would otherwise shadow the old data forever.
  if (isEmpty(state)) {
    const legacy = readKey(LEGACY_KEY);
    if (legacy) {
      const rescued = migrate(legacy);
      if (!isEmpty(rescued)) {
        state = rescued;
        rescuedFromLegacy = true;
      }
    }
  }

  if (!state.current.startedAt && state.current.rounds.length) {
    state.current.startedAt = new Date().toISOString();
  }
}

/**
 * Read the IndexedDB copy once at startup, and adopt it only when it can
 * plainly do no harm: either there is nothing here at all, or all we found
 * was the old version's save and the mirror holds more games than that.
 * Anything else — including a history the user has just deliberately
 * erased — is left exactly as it is.
 */
async function recoverFromMirror() {
  try {
    if (!isEmpty(state) && !rescuedFromLegacy) return;
    const record = await mirrorLoad();
    if (!record || !record.state) return;

    const recovered = migrate(record.state);
    if (isEmpty(recovered)) return;
    if (!isEmpty(state) && recovered.games.length <= state.games.length) return;

    state = recovered;
    rescuedFromLegacy = false;
    render();
    showToast(
      `Restored ${recovered.games.length} saved game${recovered.games.length === 1 ? '' : 's'} from this device's backup copy.`,
    );
  } finally {
    // Whatever happened, the mirror is now safe to write again.
    mirrorReady = true;
    saveCheckpoint();
  }
}

function save() {
  if (!storageOk) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    scheduleMirror();
  } catch (e) {
    storageOk = false;
    renderStorageWarning();
    console.warn('Could not save', e);
  }
}

/** The mirror is a safety net, not the hot path — write it a beat later. */
function scheduleMirror() {
  if (!mirrorReady) return;
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => { mirrorSave(state); }, 1200);
}

/** Called after a game is banked — a point worth being able to fall back to. */
function saveCheckpoint() {
  if (!storageOk) return;
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(state));
  } catch { /* the main save already warned */ }
  clearTimeout(mirrorTimer);
  if (mirrorReady) mirrorSave(state);
}

function renderStorageWarning() {
  const node = $('storageWarn');
  if (storageOk) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  node.textContent =
    'This browser will not let the app save anything — scores will disappear when you close the tab. ' +
    'That usually means Private Browsing is on. Turn it off, or open the app normally, and everything will be remembered.';
}

/* ---------------------------------------------------------------- backups */

function daysSince(iso) {
  if (!iso) return Infinity;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return Infinity;
  return (Date.now() - then) / 86400000;
}

const backupMark = () => state.backup || { at: null, games: 0 };

/** Whether it is worth asking for a backup file right now. */
function backupDue() {
  if (!storageOk || !state.games.length) return false;
  const mark = backupMark();
  const since = state.games.length - (mark.games || 0);
  if (!mark.at) return state.games.length >= NUDGE_FIRST_AT;
  if (since >= NUDGE_AFTER_GAMES) return true;
  return since > 0 && daysSince(mark.at) >= NUDGE_AFTER_DAYS;
}

function markBackedUp() {
  state.backup = { at: new Date().toISOString(), games: state.games.length };
  nudgeDismissed = false;
  render();
  saveCheckpoint();
}

function renderBackupState() {
  const nudge = $('backupNudge');
  const show = backupDue() && !nudgeDismissed && activeTab !== 'game';
  nudge.hidden = !show;
  if (show) {
    const mark = backupMark();
    const since = state.games.length - (mark.games || 0);
    $('nudgeText').textContent = mark.at
      ? `${since} game${since === 1 ? '' : 's'} since your last backup. Save a copy somewhere outside this phone's browser.`
      : 'Your history lives only in this browser. Save a copy now so a cleared cache or a new phone cannot take it.';
  }

  const mark = backupMark();
  $('backupStatus').textContent = mark.at
    ? `Last backup: ${new Date(mark.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} · ${mark.games} game${mark.games === 1 ? '' : 's'}`
    : 'No backup taken yet.';
}

/* --------------------------------------------------------------- helpers */

const teamName = (side) => state.teams[side] || (side === 'A' ? 'Team A' : 'Team B');
const signed = (n) => (n > 0 ? `+${n}` : String(n));

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str == null ? '' : String(str);
  return d.innerHTML;
}

function formatDate(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return dateKey || 'Earlier';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = dateKeyOf(new Date());
  if (dateKey === today) return 'Today';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateKey === dateKeyOf(yesterday)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function duoLabel(players, side) {
  const names = side === 'A'
    ? [players.a1, players.a2].filter(Boolean)
    : [players.b1, players.b2].filter(Boolean);
  return names.join(' & ');
}

function showToast(message, actionLabel, onAction) {
  const host = $('toastHost');
  host.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'toast';
  box.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  box.appendChild(text);

  if (actionLabel) {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'toast-action';
    action.textContent = actionLabel;
    action.addEventListener('click', () => {
      hideToast();
      if (onAction) onAction();
    });
    box.appendChild(action);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', hideToast);
  box.appendChild(close);

  host.appendChild(box);
  host.hidden = false;
  clearTimeout(toastTimer);
  // A message with something to tap waits for the tap; a plain one goes away.
  if (!actionLabel) toastTimer = setTimeout(hideToast, 7000);
}

function hideToast() {
  clearTimeout(toastTimer);
  const host = $('toastHost');
  host.innerHTML = '';
  host.hidden = true;
}

/* -------------------------------------------------------------- rendering */

function render() {
  renderStorageWarning();
  renderBackupState();
  renderTabs();
  if (activeTab === 'game') renderGame();
  if (activeTab === 'history') renderHistory();
  if (activeTab === 'stats') renderStats();
  save();
}

function renderTabs() {
  for (const btn of document.querySelectorAll('.tabs button')) {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === activeTab));
  }
  $('screen-game').hidden = activeTab !== 'game';
  $('screen-history').hidden = activeTab !== 'history';
  $('screen-stats').hidden = activeTab !== 'stats';
  const n = state.games.length;
  $('tab-history').innerHTML = n ? `History <span class="count">${n}</span>` : 'History';
}

function renderGame() {
  $('teamAName').value = state.teams.A;
  $('teamBName').value = state.teams.B;
  $('targetInput').value = state.target;
  $('targetLabel').textContent = state.target;
  $('labelTeamA').textContent = state.teams.A;
  $('labelTeamB').textContent = state.teams.B;

  const totals = totalsFor(state.current.rounds);
  $('teamAScore').textContent = totals.a;
  $('teamBScore').textContent = totals.b;
  $('roundsA').textContent = totals.roundsA;
  $('roundsB').textContent = totals.roundsB;

  const today = dateKeyOf(new Date());
  const todayGames = state.games.filter((g) => g.dateKey === today);
  if (todayGames.length) {
    $('todayA').textContent = todayGames.filter((g) => g.winner === 'A').length;
    $('todayB').textContent = todayGames.filter((g) => g.winner === 'B').length;
    $('todayBar').hidden = false;
  } else {
    $('todayBar').hidden = true;
  }

  // Winner banner, with the save action right where the result happens.
  const host = $('bannerHost');
  host.innerHTML = '';
  const winner = winnerFor(totals, state.target);
  if (winner) {
    const div = document.createElement('div');
    div.className = 'winner-banner' + (winner === 'B' ? ' team-b' : '');
    div.innerHTML = `${escapeHtml(teamName(winner))} wins the game!
      <button type="button" id="bankBtn">Save result &amp; start a new game</button>`;
    host.appendChild(div);
    $('bankBtn').addEventListener('click', finishGame);
  } else if (totals.a >= state.target && totals.a === totals.b) {
    const div = document.createElement('div');
    div.className = 'winner-banner';
    div.textContent = 'Level pegging — play another round to settle it.';
    host.appendChild(div);
  }

  $('bidTeamA').classList.toggle('active', formState.bidTeam === 'A');
  $('bidTeamB').classList.toggle('active', formState.bidTeam === 'B');
  $('bidTeamA').textContent = state.teams.A;
  $('bidTeamB').textContent = state.teams.B;
  $('bidValue').textContent = formState.bid;
  formState.bidPoints = clamp(formState.bidPoints, 0, TOTAL_TRICKS);
  $('pointsValue').textContent = formState.bidPoints;

  const bidder = formState.bidTeam === 'A' ? state.teams.A : state.teams.B;
  const other = formState.bidTeam === 'A' ? state.teams.B : state.teams.A;
  $('pointsLabel').textContent = `Points won — ${bidder}`;

  const otherPoints = TOTAL_TRICKS - formState.bidPoints;
  const made = formState.bidPoints >= formState.bid;
  $('otherPointsLine').innerHTML = made
    ? `${escapeHtml(other)} gets <b>0</b> (bid made)`
    : `${escapeHtml(other)} gets <b>${otherPoints}</b> (bid missed)`;
  $('pointsTotalLine').textContent = `${formState.bidPoints + otherPoints} / ${TOTAL_TRICKS}`;

  const deltas = computeDeltas(formState.bidTeam, formState.bid, formState.bidPoints);
  $('previewLabelA').textContent = state.teams.A;
  $('previewLabelB').textContent = state.teams.B;
  setPreview($('previewA'), deltas.deltaA);
  setPreview($('previewB'), deltas.deltaB);

  renderPlayerSlots();
  renderCurrentRounds();
}

function setPreview(node, val) {
  node.textContent = signed(val);
  node.classList.remove('pos', 'neg');
  if (val > 0) node.classList.add('pos');
  else if (val < 0) node.classList.add('neg');
}

function renderPlayerSlots() {
  for (const slot of ['a1', 'a2', 'b1', 'b2']) {
    const input = $(`slot${slot.toUpperCase()}`);
    if (document.activeElement !== input) input.value = state.slots[slot] || '';
  }
  // Suggest everyone who has ever played.
  const names = new Set();
  for (const g of state.games) {
    for (const s of ['a1', 'a2', 'b1', 'b2']) if (g.players && g.players[s]) names.add(g.players[s]);
  }
  for (const key of Object.keys(state.legacyPlayers || {})) {
    if (state.legacyPlayers[key] && state.legacyPlayers[key].name) names.add(state.legacyPlayers[key].name);
  }
  const list = $('playerNames');
  list.innerHTML = '';
  for (const n of [...names].sort()) {
    const opt = document.createElement('option');
    opt.value = n;
    list.appendChild(opt);
  }
}

function roundItemHtml(r, i, teams, removable) {
  const bidder = r.bidTeam === 'A' ? teams.A : teams.B;
  const made = r.bidPoints >= r.bid;
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero');
  const remove = removable
    ? `<button type="button" class="round-x" data-remove-round="${i}" aria-label="Delete round ${i + 1}" title="Delete this round">×</button>`
    : '';
  return `
    <div class="round-item${removable ? ' removable' : ''}">
      <div class="round-num">#${i + 1}</div>
      <div class="round-desc">
        <span class="who ${r.bidTeam === 'A' ? 'a' : 'b'}">${escapeHtml(bidder)}</span>
        bid ${r.bid}, ${made ? 'got' : 'only got'} ${r.bidPoints}
        <div class="meta">${made ? 'Bid made' : 'Bid missed'}</div>
      </div>
      <div class="round-deltas">
        <span class="d ${cls(r.deltaA)}">${signed(r.deltaA)}</span>
        <span class="d ${cls(r.deltaB)}">${signed(r.deltaB)}</span>
      </div>
      ${remove}
    </div>`;
}

function renderCurrentRounds() {
  const host = $('historyHost');
  if (!state.current.rounds.length) {
    host.innerHTML = '<div class="history-empty">No rounds yet — add your first one above.</div>';
    return;
  }
  const rows = state.current.rounds
    .map((r, i) => ({ r, i }))
    .reverse()
    .map(({ r, i }) => roundItemHtml(r, i, state.teams, true))
    .join('');
  host.innerHTML = `<div class="card tight">${rows}</div>`;
}

function renderHistory() {
  const stats = deriveStats(state.games, state.legacyPlayers);
  $('historyTotals').innerHTML = `
    <div class="cell"><b>${stats.totals.games}</b><span>Games</span></div>
    <div class="cell"><b>${stats.totals.rounds}</b><span>Rounds</span></div>
    <div class="cell"><b>${stats.totals.days}</b><span>Days played</span></div>`;

  const host = $('historyList');
  if (!state.games.length) {
    host.innerHTML = `<div class="history-empty">
      No games saved yet.<br>Finish a game with “Finish &amp; reset” and it will be kept here — every day, not just today.
    </div>`;
    return;
  }

  host.innerHTML = groupByDate(state.games).map((day) => {
    const games = day.games.map((g) => {
      const duoA = duoLabel(g.players || {}, 'A');
      const duoB = duoLabel(g.players || {}, 'B');
      const who = duoA && duoB ? `${escapeHtml(duoA)} vs ${escapeHtml(duoB)}` : '';
      const rounds = Array.isArray(g.rounds) ? g.rounds : [];
      const detail = rounds.length
        ? rounds.map((r, i) => roundItemHtml(r, i, g.teams || state.teams, false)).join('')
        : '<div class="history-empty" style="padding:14px;border:none;">Round details were not recorded for this game.</div>';
      return `
        <details class="game">
          <summary>
            <div>
              <div class="game-score">
                <span class="a">${escapeHtml((g.teams || {}).A || 'Team A')} ${g.scoreA}</span>
                <span style="opacity:.5"> – </span>
                <span class="b">${g.scoreB} ${escapeHtml((g.teams || {}).B || 'Team B')}</span>
              </div>
              <div class="game-meta">
                ${escapeHtml(g.winner === 'A' ? ((g.teams || {}).A || 'Team A') : ((g.teams || {}).B || 'Team B'))} won${rounds.length ? ` · ${rounds.length} rounds` : ''}
                ${who ? `<br>${who}` : ''}
              </div>
            </div>
            <div class="game-time">${escapeHtml(g.timeLabel || '')}<span class="chev">›</span></div>
          </summary>
          <div class="game-rounds">
            ${detail}
            <div class="game-actions">
              <button type="button" class="link-danger" data-delete-game="${escapeHtml(g.id)}">Delete this game</button>
            </div>
          </div>
        </details>`;
    }).join('');

    return `
      <div class="day-head">
        <span class="date">${escapeHtml(formatDate(day.dateKey))}</span>
        <span class="tally">${day.winsA} – ${day.winsB}</span>
      </div>
      <div class="card tight">${games}</div>`;
  }).join('');
}

const formDots = (form) => (form && form.length
  ? `<span class="form" title="${form.join(' ')}">${form
      .map((r) => `<i class="dot ${r === 'W' ? 'w' : 'l'}"></i>`).join('')}</span>`
  : '');

function factHtml(label, entry) {
  if (!entry) return '';
  return `<div class="fact">
    <span class="fact-label">${label}</span>
    <b>${escapeHtml(entry.name)}</b>
    <small>${entry.winPct}% over ${entry.games} game${entry.games === 1 ? '' : 's'}</small>
  </div>`;
}

function playerRowHtml(p, minPair) {
  const facts = [
    factHtml('Best with', p.bestPartner),
    factHtml('Struggles with', p.worstPartner),
    factHtml('Nemesis', p.nemesis),
    factHtml('Favourite opponent', p.favouriteOpponent),
  ].filter(Boolean).join('');

  const numbers = [
    p.avgFor !== null ? `<div class="fact"><span class="fact-label">Points per game</span><b>${p.avgFor}</b><small>${p.avgAgainst} conceded</small></div>` : '',
    p.bidPct !== null ? `<div class="fact"><span class="fact-label">Bids made</span><b>${p.bidPct}%</b><small>${p.bidsMade} of ${p.bidsCalled}</small></div>` : '',
    p.loggedGames ? `<div class="fact"><span class="fact-label">Best run</span><b>${p.bestStreak}</b><small>worst ${p.worstStreak}</small></div>` : '',
    `<div class="fact"><span class="fact-label">Record</span><b>${p.wins}–${p.losses}</b><small>${p.games} played</small></div>`,
  ].filter(Boolean).join('');

  const note = !facts
    ? `<div class="fact-note">Partners and opponents appear once the same people have played ${minPair} games together.</div>`
    : '';
  const legacyNote = p.legacyGames
    ? `<div class="fact-note">${p.legacyGames} game${p.legacyGames === 1 ? '' : 's'} carried over from the old app count towards the totals, but have no round-by-round record.</div>`
    : '';

  return `
    <details class="player-row">
      <summary>
        <span class="lb-name">${escapeHtml(p.name)}${formDots(p.form)}</span>
        <span class="lb-stat"><b>${p.games}</b><span>${p.wins} won</span></span>
        <span class="lb-stat"><b>${p.winPct}%</b></span>
        <span class="lb-stat">${p.loggedGames
          ? `<b>${p.streak}</b><span>streak</span>`
          : '<b>–</b><span>earlier</span>'}</span>
        <span class="chev">›</span>
      </summary>
      <div class="player-detail">
        <div class="facts">${numbers}${facts}</div>
        ${note}${legacyNote}
      </div>
    </details>`;
}

function renderStats() {
  const stats = deriveStats(state.games, state.legacyPlayers);
  const hasAny = stats.players.length > 0;
  $('statsEmpty').hidden = hasAny;
  $('statsBody').hidden = !hasAny;
  if (!hasAny) return;

  const duoCard = (duo, kind, cap) => {
    if (!duo) {
      return `<div class="duo-card"><div class="cap">${cap}</div>
        <div class="line" style="margin-top:8px;">Shown once a pair has played
        ${stats.duoRankMinGames} games together with all four names filled in.</div></div>`;
    }
    return `
      <div class="duo-card ${kind}">
        <div class="cap">${cap}</div>
        <div class="names">${escapeHtml(duo.names.join(' & '))}</div>
        <div class="big">${duo.winPct}%</div>
        <div class="line">${duo.wins} of ${duo.games} games${duo.bestStreak > 1 ? ` · best run ${duo.bestStreak}` : ''}</div>
      </div>`;
  };
  $('duoCards').innerHTML =
    duoCard(stats.bestDuo, 'best', 'Best duo') + duoCard(stats.worstDuo, 'worst', 'Worst duo');

  $('playerTable').innerHTML = `
    <div class="card tight">
      <div class="leaderboard-row head player-head">
        <span>Player</span><span class="lb-stat">Games</span><span class="lb-stat">Win %</span><span class="lb-stat">Streak</span><span></span>
      </div>
      ${stats.players.map((p) => playerRowHtml(p, stats.pairMinGames)).join('')}
    </div>
    <div class="hint">Tap a player for their best partner, nemesis and form.</div>`;

  $('duoTable').innerHTML = stats.duos.length
    ? `<div class="card tight">
         <div class="leaderboard-row head">
           <span>Duo</span><span class="lb-stat">Games</span><span class="lb-stat">Win %</span><span class="lb-stat">Bids</span>
         </div>
         ${stats.duos.map((d) => `
           <div class="leaderboard-row">
             <span class="lb-name">${escapeHtml(d.names.join(' & '))}</span>
             <span class="lb-stat"><b>${d.games}</b><span>${d.wins} won</span></span>
             <span class="lb-stat"><b>${d.winPct}%</b></span>
             <span class="lb-stat"><b>${d.bidPct === null ? '–' : d.bidPct + '%'}</b></span>
           </div>`).join('')}
       </div>`
    : `<div class="history-empty">Fill in all four player names before a game and duo records will build up here.</div>`;

  const r = stats.records;
  const row = (label, val, sub) =>
    val === null || val === undefined
      ? ''
      : `<div class="record-row"><span class="label">${label}</span><span class="val">${val}${sub ? `<small>${sub}</small>` : ''}</span></div>`;
  const rows = [
    r.biggestWin && row('Biggest win', `${r.biggestWin.margin} pts`, `${escapeHtml(r.biggestWin.by)} · ${formatDate(r.biggestWin.dateKey)}`),
    r.highestScore && row('Highest score', String(r.highestScore.score), `${escapeHtml(r.highestScore.by)} · ${formatDate(r.highestScore.dateKey)}`),
    r.bestComeback && row('Best comeback', `${r.bestComeback.deficit} pts down`, `${escapeHtml(r.bestComeback.by)} · ${formatDate(r.bestComeback.dateKey)}`),
    r.longestStreak && row('Longest winning run', `${r.longestStreak.length} games`, escapeHtml(r.longestStreak.by)),
    r.highestBidMade && row('Highest bid made', String(r.highestBidMade.bid), `${escapeHtml(r.highestBidMade.by)} · ${formatDate(r.highestBidMade.dateKey)}`),
    r.busiestDay && row('Busiest day', `${r.busiestDay.games} games`, formatDate(r.busiestDay.dateKey)),
    r.longestGame && row('Longest game', `${r.longestGame.rounds} rounds`, formatDate(r.longestGame.dateKey)),
    r.shortestGame && row('Shortest game', `${r.shortestGame.rounds} rounds`, formatDate(r.shortestGame.dateKey)),
    stats.totals.shutouts ? row('Whitewashes', String(stats.totals.shutouts), 'games the losers finished on zero or less') : '',
  ].filter(Boolean).join('');
  $('recordsHost').innerHTML = rows
    ? `<div class="card tight">${rows}</div>`
    : `<div class="history-empty">Records appear once a few games are in the book.</div>`;
}

/* ----------------------------------------------------------------- actions */

function addRound() {
  const deltas = computeDeltas(formState.bidTeam, formState.bid, formState.bidPoints);
  if (!state.current.rounds.length) state.current.startedAt = new Date().toISOString();
  state.current.rounds.push({
    bidTeam: formState.bidTeam,
    bid: formState.bid,
    bidPoints: formState.bidPoints,
    deltaA: deltas.deltaA,
    deltaB: deltas.deltaB,
  });
  formState.bid = MIN_BID;
  formState.bidPoints = MIN_BID;
  render();
}

function finishGame() {
  if (!state.current.rounds.length) return;
  const totals = totalsFor(state.current.rounds);
  if (totals.a === totals.b) {
    window.alert('The scores are level, so there is no winner to save yet. Play another round first.');
    return;
  }
  const reached = winnerFor(totals, state.target);
  if (!reached && !window.confirm('Nobody has reached the finish score yet. Save this game as it stands?')) return;

  const now = new Date();
  const winner = totals.a > totals.b ? 'A' : 'B';
  state.games.push({
    id: `${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    dateKey: dateKeyOf(now),
    timeLabel: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    endedAt: now.toISOString(),
    startedAt: state.current.startedAt,
    target: state.target,
    teams: { ...state.teams },
    players: { ...state.slots },
    rounds: state.current.rounds.slice(),
    scoreA: totals.a,
    scoreB: totals.b,
    winner,
  });
  state.current = { rounds: [], startedAt: null };
  formState = { bidTeam: 'A', bid: MIN_BID, bidPoints: MIN_BID };
  render();
  saveCheckpoint();
}

/**
 * Hand the save file to the share sheet when the phone offers one — on iOS
 * that is the only route to somewhere the browser cannot later clear — and
 * fall back to an ordinary download everywhere else.
 */
async function exportBackup() {
  const payload = JSON.stringify(state, null, 2);
  const name = `tarneeb-backup-${dateKeyOf(new Date())}.json`;

  if (typeof File === 'function' && navigator.share && navigator.canShare) {
    const file = new File([payload], name, { type: 'application/json' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Tarneeb history backup' });
        markBackedUp();
        return;
      } catch (e) {
        // Cancelling the sheet is not a backup, and not an error either.
        if (e && e.name === 'AbortError') return;
        // Anything else: fall through and just download it.
      }
    }
  }

  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  markBackedUp();
}

function importBackup(file) {
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result));
    } catch {
      window.alert('That file is not a Tarneeb backup.');
      return;
    }
    const incoming = migrate(parsed);
    const msg = `Restore ${incoming.games.length} game(s) from this backup?\n\n` +
      'Everything currently on this phone will be replaced.';
    if (!window.confirm(msg)) return;
    state = incoming;
    rescuedFromLegacy = false;
    render();
    saveCheckpoint();
    window.alert('Backup restored.');
  };
  reader.readAsText(file);
}

/* ------------------------------------------------------------------ events */

for (const btn of document.querySelectorAll('.tabs button')) {
  btn.addEventListener('click', () => {
    activeTab = btn.dataset.tab;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

$('settingsToggle').addEventListener('click', () => {
  $('settingsPanel').hidden = !$('settingsPanel').hidden;
});

$('teamAName').addEventListener('input', () => { state.teams.A = $('teamAName').value.trim() || 'Team A'; render(); });
$('teamBName').addEventListener('input', () => { state.teams.B = $('teamBName').value.trim() || 'Team B'; render(); });

$('targetInput').addEventListener('change', () => {
  const v = parseInt($('targetInput').value, 10);
  state.target = !Number.isFinite(v) || v <= 0 ? 31 : v;
  render();
});

$('bidTeamA').addEventListener('click', () => { formState.bidTeam = 'A'; render(); });
$('bidTeamB').addEventListener('click', () => { formState.bidTeam = 'B'; render(); });
$('bidDown').addEventListener('click', () => { formState.bid = clamp(formState.bid - 1, MIN_BID, TOTAL_TRICKS); render(); });
$('bidUp').addEventListener('click', () => { formState.bid = clamp(formState.bid + 1, MIN_BID, TOTAL_TRICKS); render(); });
$('pointsDown').addEventListener('click', () => { formState.bidPoints = clamp(formState.bidPoints - 1, 0, TOTAL_TRICKS); render(); });
$('pointsUp').addEventListener('click', () => { formState.bidPoints = clamp(formState.bidPoints + 1, 0, TOTAL_TRICKS); render(); });

$('addRoundBtn').addEventListener('click', addRound);
$('resetBtn').addEventListener('click', finishGame);

$('undoBtn').addEventListener('click', () => {
  if (!state.current.rounds.length) return;
  state.current.rounds.pop();
  render();
});

// Any round of the game in progress can go, not only the last one.
$('historyHost').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-round]');
  if (!btn) return;
  const i = parseInt(btn.getAttribute('data-remove-round'), 10);
  if (!Number.isFinite(i) || !state.current.rounds[i]) return;
  if (!window.confirm(`Delete round #${i + 1}? The scores will be worked out again without it.`)) return;
  state.current.rounds.splice(i, 1);
  render();
});

// A game banked by mistake can be taken back out of the book.
$('historyList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-delete-game]');
  if (!btn) return;
  const id = btn.getAttribute('data-delete-game');
  const g = state.games.find((x) => String(x.id) === id);
  if (!g) return;
  const teams = g.teams || {};
  const label = `${teams.A || 'Team A'} ${g.scoreA} – ${g.scoreB} ${teams.B || 'Team B'}`;
  if (!window.confirm(`Delete this saved game?\n\n${label}\n${formatDate(g.dateKey)}\n\nEvery statistic will be worked out again without it. This cannot be undone.`)) return;
  state.games = state.games.filter((x) => String(x.id) !== id);
  render();
  saveCheckpoint();
});

for (const slot of ['a1', 'a2', 'b1', 'b2']) {
  $(`slot${slot.toUpperCase()}`).addEventListener('input', (e) => {
    state.slots[slot] = e.target.value;
    save();
  });
}

$('exportBtn').addEventListener('click', exportBackup);
$('nudgeBackup').addEventListener('click', exportBackup);
$('nudgeDismiss').addEventListener('click', () => { nudgeDismissed = true; render(); });
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) importBackup(file);
  e.target.value = '';
});

$('clearStatsBtn').addEventListener('click', () => {
  if (!state.games.length && !Object.keys(state.legacyPlayers).length) return;
  if (!window.confirm('Delete every saved game and all player stats? This cannot be undone — export a backup first.')) return;
  state.games = [];
  state.legacyPlayers = {};
  state.backup = { at: null, games: 0 };
  render();
  saveCheckpoint();
  // Forget the mirror too, or the next launch would restore what was erased.
  mirrorClear();
});

// A phone backgrounding the app is the most likely moment to lose data.
window.addEventListener('pagehide', save);
window.addEventListener('beforeunload', save);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') save();
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    // An app kept on the Home Screen can sit on one version for a long time,
    // so check for a new one when it comes back to the foreground, and say so
    // rather than reloading underneath a game in progress.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      showToast('A newer version of the app is ready.', 'Refresh', () => {
        reloading = true;
        location.reload();
      });
    });

    navigator.serviceWorker.register('sw.js').then((reg) => {
      let lastCheck = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (Date.now() - lastCheck < 3600000) return;
        lastCheck = Date.now();
        reg.update().catch(() => { /* offline, try again next time */ });
      });
    }).catch(() => { /* offline support is a bonus */ });
  });
}

load();
render();
recoverFromMirror();
