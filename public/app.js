import { api, messageFor } from './api.js';
import { attachCombobox } from './autocomplete.js';
import {
  diffGame,
  effectiveGame,
  FORM_FIELDS,
  filterGames,
  readSortPreference,
  renderGameList,
  saveSortPreference,
  sortGames,
} from './collection.js';

const UNDO_MS = 5000;
const LIVE_DEBOUNCE_MS = 300;

const $ = (selector) => document.querySelector(selector);
const form = $('#search-form');
const input = $('#search-input');
const liveButton = $('#live-search');
const message = $('#message');
const statusLine = $('#index-status');
const importFile = $('#import-file');
const collectionSection = $('#collection-section');
const collectionHeading = $('#collection-heading');
const collectionList = $('#collection');
const collectionCount = $('#collection-count');
const collectionEmpty = $('#collection-empty');
const filterInput = $('#filter-input');
const sortSelect = $('#sort-select');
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
let sort = readSortPreference();
sortSelect.value = sort;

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

function renderCollection() {
  const text = filterInput.value.trim();
  const visible = sortGames(filterGames(collection.map(effectiveGame), text), sort);
  renderGameList(collectionList, visible, { onEdit: openEdit, onRemove: removeGame });
  collectionCount.textContent = collection.length ? `(${collection.length})` : '';

  collectionEmpty.hidden = visible.length > 0;
  if (!loaded) collectionEmpty.textContent = 'Loading your collection…';
  else if (collection.length === 0) collectionEmpty.textContent = 'Your collection is empty. Search above to add a game.';
  else collectionEmpty.textContent = `No games match “${text}”.`;
}

function rowIndexOf(id) {
  return [...collectionList.children].findIndex((row) => row.dataset.id === id);
}

/** Moves focus to the row button at `index`, or the heading when no rows are left. */
function focusRow(index) {
  const row = collectionList.children[Math.min(index, collectionList.children.length - 1)];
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

const combo = attachCombobox({
  input,
  listbox: $('#suggestions'),
  search: (q) => api.search(q, false),
  onChoose: (item) => openGameDialog({ mode: 'suggestion', item }),
  onResults: (items, q) => {
    liveButton.hidden = q.length < 2 || items.length > 0;
    if (q.length < 2) say('');
    else if (items.length > 0) say(`${items.length} matches. Use the arrow keys to choose one.`);
    else if (!indexReady) say('No search index yet. Import the ranks CSV below.');
    else say('No games found. You can search BoardGameGeek.');
  },
  onError: (err) => say(messageFor(err)),
  onPending: (busy) => $('#suggestions').setAttribute('aria-busy', String(busy)),
});

const runLiveSearch = debounce(async () => {
  const q = input.value.trim();
  if (q.length < 2) return;
  say('Searching BoardGameGeek…');
  try {
    const items = await api.search(q, true);
    if (items === null || q !== input.value.trim()) return; // superseded or the query changed
    combo.show(items);
    liveButton.hidden = items.length > 0;
    say(items.length > 0
      ? `${items.length} matches, including BoardGameGeek results.`
      : 'No games found on BoardGameGeek.');
  } catch (err) {
    say(messageFor(err));
  }
}, LIVE_DEBOUNCE_MS);

async function refreshStatus() {
  const status = await api.indexStatus();
  indexReady = status.ready;
  statusLine.textContent = status.ready
    ? `${status.count.toLocaleString()} games indexed (built ${new Date(status.builtAt).toLocaleDateString()}).`
    : 'No search index yet. Import the ranks CSV below.';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  combo.runNow();
});

liveButton.addEventListener('click', runLiveSearch);

filterInput.addEventListener('input', renderCollection);

sortSelect.addEventListener('change', () => {
  sort = sortSelect.value;
  saveSortPreference(sort);
  renderCollection();
});

undoButton.addEventListener('click', undoRemoval);

addManualButton.addEventListener('click', () => openGameDialog({ mode: 'manual' }));
gameForm.addEventListener('submit', saveGameDialog);
$('#game-cancel').addEventListener('click', () => gameDialog.close());
resetButton.addEventListener('click', resetGame);

importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  if (!file) return;
  importFile.disabled = true;
  say('Importing…');
  try {
    const result = await api.importIndex(await file.text());
    say(`Imported ${result.count.toLocaleString()} games.`);
    await refreshStatus();
  } catch (err) {
    say(messageFor(err));
  } finally {
    importFile.value = '';
    importFile.disabled = false;
  }
});

// Commit a pending removal when the window closes during its undo period.
window.addEventListener('pagehide', commitPending);

loadCollection();
refreshStatus().catch((err) => say(messageFor(err)));
