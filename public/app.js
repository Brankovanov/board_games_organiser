import { api, messageFor } from './api.js';
import { attachCombobox } from './autocomplete.js';
import {
  diffGame,
  effectiveGame,
  FORM_FIELDS,
  filterGames,
  readPreferences,
  renderGameCards,
  renderGameTable,
  savePreferences,
  sortGames,
} from './collection.js';

const UNDO_MS = 5000;
const LIVE_DEBOUNCE_MS = 300;

const $ = (selector) => document.querySelector(selector);
const openAddButton = $('#open-add');
const addDialog = $('#add-dialog');
const addCloseButton = $('#add-close');
const form = $('#search-form');
const input = $('#search-input');
const liveButton = $('#live-search');
const message = $('#message');
const searchStatus = $('#search-status');
const statusLine = $('#index-status');
const importFile = $('#import-file');
const collectionSection = $('#collection-section');
const collectionHeading = $('#collection-heading');
const collectionTable = $('#collection-table');
const collectionRows = $('#collection-rows');
const cardList = $('#collection-cards');
const collectionCount = $('#collection-count');
const collectionEmpty = $('#collection-empty');
const viewTableButton = $('#view-table');
const viewCardsButton = $('#view-cards');
const filterName = $('#filter-name');
const filterYearFrom = $('#filter-year-from');
const filterYearTo = $('#filter-year-to');
const filterPlayers = $('#filter-players');
const filterTime = $('#filter-time');
const filterSource = $('#filter-source');
const sortKeySelect = $('#sort-key');
const sortDirSelect = $('#sort-dir');
const clearFiltersButton = $('#clear-filters');
const toast = $('#toast');
const toastText = $('#toast-text');
const undoButton = $('#undo');
const addManualButton = $('#add-manual');
const gameDialog = $('#game-dialog');
const gameForm = $('#game-form');
const dialogTitle = $('#game-dialog-title');
const dialogNote = $('#game-dialog-note');
const dialogError = $('#game-error');
const resetButton = $('#game-reset');
const saveButton = $('#game-save');
const fieldInputs = Object.fromEntries(
  FORM_FIELDS.map((field) => [field, gameForm.querySelector(`[name="${field}"]`)]),
);

/** Games as the server reports them, minus a removal still in its undo period. */
let collection = [];
let loaded = false;
/** Set while a removal waits for Undo: {game, index, timer}. */
let pending = null;
/**
 * What the dialog is doing: {mode: 'manual'} | {mode: 'suggestion', item} | {mode: 'edit', game}.
 * A suggestion turns into an edit once it is saved, so a failed details save can be retried.
 */
let dialogTarget = null;
let indexReady = false;
/** Display preferences: {sort, dir, view}. Filter text is not saved. */
let prefs = readPreferences();
sortKeySelect.value = prefs.sort;
sortDirSelect.value = prefs.dir;

/** Shows a message as text only; never innerHTML (AGENTS.md UI rules). */
function say(text) {
  message.textContent = text;
}

function debounce(fn, ms) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** Criteria from the filter bar, as raw strings for filterGames. */
function currentCriteria() {
  return {
    name: filterName.value.trim(),
    yearFrom: filterYearFrom.value.trim(),
    yearTo: filterYearTo.value.trim(),
    players: filterPlayers.value.trim(),
    maxTime: filterTime.value.trim(),
    source: filterSource.value,
  };
}

/** The container of the view that is showing. */
function activeRows() {
  return prefs.view === 'table' ? collectionRows : cardList;
}

function renderCollection() {
  const visible = sortGames(filterGames(collection.map(effectiveGame), currentCriteria()), prefs.sort, prefs.dir);
  const handlers = { onEdit: openEdit, onRemove: removeGame };
  renderGameTable(collectionRows, visible, handlers);
  renderGameCards(cardList, visible, handlers);

  const isTable = prefs.view === 'table';
  collectionTable.hidden = !isTable || visible.length === 0;
  cardList.hidden = isTable || visible.length === 0;
  viewTableButton.setAttribute('aria-pressed', String(isTable));
  viewCardsButton.setAttribute('aria-pressed', String(!isTable));

  collectionCount.textContent = collection.length ? `(${collection.length})` : '';
  collectionEmpty.hidden = visible.length > 0;
  if (!loaded) collectionEmpty.textContent = 'Loading your collection…';
  else if (collection.length === 0) collectionEmpty.textContent = 'Your collection is empty. Use “Add a game” above to add one.';
  else collectionEmpty.textContent = 'No games match the filters.';
}

function rowIndexOf(id) {
  return [...activeRows().children].findIndex((row) => row.dataset.id === id);
}

/** Moves focus to the row button at `index`, or the heading when no rows are left. */
function focusRow(index) {
  const rows = activeRows();
  const row = rows.children[Math.min(index, rows.children.length - 1)];
  (row?.querySelector('button') ?? collectionHeading).focus();
}

async function loadCollection() {
  collectionSection.setAttribute('aria-busy', 'true');
  try {
    const games = await api.listGames();
    collection = games.filter((g) => !pending || g.id !== pending.game.id);
    loaded = true;
    renderCollection();
  } catch (err) {
    say(messageFor(err));
  } finally {
    collectionSection.setAttribute('aria-busy', 'false');
  }
}

function showToast(text) {
  toastText.textContent = text;
  toast.hidden = false;
}

function hideToast() {
  // If focus was on Undo, move it somewhere visible before the button is hidden.
  if (toast.contains(document.activeElement)) collectionHeading.focus();
  toast.hidden = true;
  toastText.textContent = '';
}

/** Sends the DELETE for a removal whose undo period has ended (or the page is closing). */
async function commitPending() {
  if (!pending) return;
  const { game, timer } = pending;
  clearTimeout(timer);
  pending = null;
  hideToast();
  try {
    await api.removeGame(game.id, { keepalive: true });
  } catch (err) {
    say(messageFor(err));
    await loadCollection();
  }
}

async function removeGame(game) {
  await commitPending(); // only one removal can be undone at a time
  const index = collection.findIndex((g) => g.id === game.id);
  if (index === -1) return;
  const row = rowIndexOf(game.id);
  collection.splice(index, 1);
  pending = { game, index, timer: setTimeout(commitPending, UNDO_MS) };
  renderCollection();
  focusRow(row);
  showToast(`Removed ${game.name}.`);
}

function undoRemoval() {
  if (!pending) return;
  const { game, index, timer } = pending;
  clearTimeout(timer);
  pending = null;
  hideToast();
  collection.splice(Math.min(index, collection.length), 0, game);
  renderCollection();
  focusRow(rowIndexOf(game.id));
  say(`Restored ${game.name}.`);
}

/** Puts a saved game in the list, replacing any row with the same id. */
function upsertInCollection(game) {
  const index = collection.findIndex((g) => g.id === game.id);
  if (index === -1) collection.unshift(game);
  else collection[index] = game;
  renderCollection();
}

function openEdit(shown) {
  const game = collection.find((g) => g.id === shown.id);
  if (game) openGameDialog({ mode: 'edit', game });
}

/**
 * @param {{mode: 'manual'} | {mode: 'suggestion', item: object} | {mode: 'edit', game: object}} target
 */
function openGameDialog(target) {
  if (target.mode === 'suggestion' && collection.some((g) => g.id === target.item.id)) {
    say(`${target.item.name} is already in your collection.`);
    return;
  }
  dialogTarget = target;
  const seed = {
    manual: {},
    suggestion: { name: target.item?.name, year: target.item?.year },
    edit: target.game ? effectiveGame(target.game) : {},
  }[target.mode];
  const titles = {
    manual: 'Add a game manually',
    suggestion: `Add ${target.item?.name}`,
    edit: 'Edit game',
  };
  const notes = {
    manual: 'For games that are not on BoardGameGeek. You can edit them later.',
    suggestion: 'Name and year come from the BoardGameGeek search. Fill in the rest if you know it.',
    edit: target.game?.source === 'manual'
      ? 'Changes are saved to this game.'
      : 'Changes are kept on top of the BoardGameGeek data. Reset restores that data.',
  };
  for (const field of FORM_FIELDS) fieldInputs[field].value = seed[field] ?? '';
  dialogTitle.textContent = titles[target.mode];
  dialogNote.textContent = notes[target.mode];
  resetButton.hidden = !(target.mode === 'edit' && target.game.edited);
  dialogError.hidden = true;
  dialogError.textContent = '';
  saveButton.disabled = false;
  gameDialog.showModal();
  fieldInputs.name.focus();
}

/**
 * Saves what the dialog holds. Throws on failure so the dialog stays open with the error.
 * @returns {Promise<string>} a message for the status line
 */
async function persistGame(target, values) {
  if (target.mode === 'manual') {
    const game = await api.addManualGame(values);
    upsertInCollection(game);
    return `Added ${game.name}.`;
  }

  if (target.mode === 'suggestion') {
    await commitPending(); // a removal waiting for Undo must reach the server first
    const { id, name, year } = target.item;
    const game = await api.addGame({ id, name, year });
    upsertInCollection(game);
    Object.assign(target, { mode: 'edit', game });
    const changes = diffGame(game, values);
    if (Object.keys(changes).length === 0) return `Added ${game.name}.`;
    const saved = await api.patchGame(id, changes);
    target.game = saved;
    upsertInCollection(saved);
    return `Added ${saved.name}.`;
  }

  const changes = diffGame(effectiveGame(target.game), values);
  if (Object.keys(changes).length === 0) return 'No changes to save.';
  const saved = await api.patchGame(target.game.id, changes);
  target.game = saved;
  upsertInCollection(saved);
  return `Saved ${saved.name}.`;
}

async function saveGameDialog(event) {
  event.preventDefault();
  const values = Object.fromEntries(FORM_FIELDS.map((field) => [field, fieldInputs[field].value.trim()]));
  saveButton.disabled = true;
  dialogError.hidden = true;
  try {
    const message = await persistGame(dialogTarget, values);
    gameDialog.close();
    say(message);
  } catch (err) {
    dialogError.textContent = messageFor(err);
    dialogError.hidden = false;
  } finally {
    saveButton.disabled = false;
  }
}

async function resetGame() {
  resetButton.disabled = true;
  dialogError.hidden = true;
  try {
    const saved = await api.patchGame(dialogTarget.game.id, { reset: true });
    upsertInCollection(saved);
    gameDialog.close();
    say(`Reset ${saved.name} to BoardGameGeek data.`);
  } catch (err) {
    dialogError.textContent = messageFor(err);
    dialogError.hidden = false;
  } finally {
    resetButton.disabled = false;
  }
}

/** Search and import messages stay inside the add dialog. */
function sayInSearch(text) {
  searchStatus.textContent = text;
}

const combo = attachCombobox({
  input,
  listbox: $('#suggestions'),
  search: (q) => api.search(q, false),
  onChoose: (item) => {
    addDialog.close();
    openGameDialog({ mode: 'suggestion', item });
  },
  onResults: (items, q) => {
    liveButton.hidden = q.length < 2 || items.length > 0;
    if (q.length < 2) sayInSearch('');
    else if (items.length > 0) sayInSearch(`${items.length} matches. Use the arrow keys to choose one.`);
    else if (!indexReady) sayInSearch('No search index yet. Import the ranks CSV below.');
    else sayInSearch('No games found. You can search BoardGameGeek.');
  },
  onError: (err) => sayInSearch(messageFor(err)),
  onPending: (busy) => $('#suggestions').setAttribute('aria-busy', String(busy)),
});

const runLiveSearch = debounce(async () => {
  const q = input.value.trim();
  if (q.length < 2) return;
  sayInSearch('Searching BoardGameGeek…');
  try {
    const items = await api.search(q, true);
    if (items === null || q !== input.value.trim()) return; // superseded or the query changed
    combo.show(items);
    liveButton.hidden = items.length > 0;
    sayInSearch(items.length > 0
      ? `${items.length} matches, including BoardGameGeek results.`
      : 'No games found on BoardGameGeek.');
  } catch (err) {
    sayInSearch(messageFor(err));
  }
}, LIVE_DEBOUNCE_MS);

async function refreshStatus() {
  const status = await api.indexStatus();
  indexReady = status.ready;
  statusLine.textContent = status.ready
    ? `${status.count.toLocaleString()} games indexed (built ${new Date(status.builtAt).toLocaleDateString()}).`
    : 'No search index yet. Import the ranks CSV below.';
}

openAddButton.addEventListener('click', () => {
  addDialog.showModal();
  input.focus();
  refreshStatus().catch((err) => sayInSearch(messageFor(err)));
});
addCloseButton.addEventListener('click', () => addDialog.close());

form.addEventListener('submit', (event) => {
  event.preventDefault();
  combo.runNow();
});

liveButton.addEventListener('click', runLiveSearch);

// Filter text and numbers re-render as you type; selects also fire input, so one listener covers them.
$('#filters').addEventListener('input', renderCollection);

function savePrefsAndRender() {
  savePreferences(prefs);
  renderCollection();
}

sortKeySelect.addEventListener('change', () => {
  prefs = { ...prefs, sort: sortKeySelect.value };
  savePrefsAndRender();
});

sortDirSelect.addEventListener('change', () => {
  prefs = { ...prefs, dir: sortDirSelect.value };
  savePrefsAndRender();
});

function setView(view) {
  prefs = { ...prefs, view };
  savePrefsAndRender();
}

viewTableButton.addEventListener('click', () => setView('table'));
viewCardsButton.addEventListener('click', () => setView('cards'));

clearFiltersButton.addEventListener('click', () => {
  for (const field of [filterName, filterYearFrom, filterYearTo, filterPlayers, filterTime]) field.value = '';
  filterSource.value = 'all';
  renderCollection();
  filterName.focus();
});

undoButton.addEventListener('click', undoRemoval);

addManualButton.addEventListener('click', () => {
  addDialog.close();
  openGameDialog({ mode: 'manual' });
});
gameForm.addEventListener('submit', saveGameDialog);
$('#game-cancel').addEventListener('click', () => gameDialog.close());
resetButton.addEventListener('click', resetGame);

importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  if (!file) return;
  importFile.disabled = true;
  sayInSearch('Importing…');
  try {
    const result = await api.importIndex(await file.text());
    sayInSearch(`Imported ${result.count.toLocaleString()} games.`);
    await refreshStatus();
  } catch (err) {
    sayInSearch(messageFor(err));
  } finally {
    importFile.value = '';
    importFile.disabled = false;
  }
});

// Commit a pending removal when the window closes during its undo period.
window.addEventListener('pagehide', commitPending);

loadCollection();
refreshStatus().catch((err) => say(messageFor(err)));
