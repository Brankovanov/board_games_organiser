import { api, messageFor } from './api.js';
import { attachCombobox } from './autocomplete.js';
import {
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

/** Games as the server reports them, minus a removal still in its undo period. */
let collection = [];
let loaded = false;
/** Set while a removal waits for Undo: {game, index, timer}. */
let pending = null;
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
  const visible = sortGames(filterGames(collection, text), sort);
  renderGameList(collectionList, visible, { onRemove: removeGame });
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

async function addGame(item) {
  await commitPending();
  if (collection.some((g) => g.id === item.id)) {
    say(`${item.name} is already in your collection.`);
    return;
  }
  try {
    const game = await api.addGame(item);
    collection.unshift(game);
    renderCollection();
    say(`Added ${item.name}.`);
  } catch (err) {
    say(messageFor(err));
  }
}

const combo = attachCombobox({
  input,
  listbox: $('#suggestions'),
  search: (q) => api.search(q, false),
  onChoose: addGame,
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
