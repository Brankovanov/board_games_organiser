/**
 * Collection helpers. Filtering and sorting are pure so node:test can cover them; only
 * renderGameList touches the DOM.
 */

export const SORT_KEYS = ['name', 'year', 'added'];
const SORT_STORAGE_KEY = 'bgc.sort';

/**
 * Same folding as the server index: lowercase, no diacritics, trimmed.
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * @param {object[]} games
 * @param {string} text
 * @returns {object[]} games whose name contains the text
 */
export function filterGames(games, text) {
  const q = normalizeText(text);
  return q ? games.filter((g) => normalizeText(g.name).includes(q)) : games;
}

/**
 * Year and date-added sort newest first; name sort A to Z. Name breaks ties.
 * @param {object[]} games
 * @param {string} key one of SORT_KEYS
 * @returns {object[]} a new array
 */
export function sortGames(games, key) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const comparers = {
    year: (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || byName(a, b),
    added: (a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? '') || byName(a, b),
    name: byName,
  };
  return [...games].sort(comparers[key] ?? byName);
}

/**
 * @param {Pick<Storage, 'getItem'>} [storage]
 * @returns {string} the saved sort key, or 'name' when none or invalid
 */
export function readSortPreference(storage = globalThis.localStorage) {
  try {
    const saved = storage.getItem(SORT_STORAGE_KEY);
    return SORT_KEYS.includes(saved) ? saved : 'name';
  } catch (err) {
    console.warn('Could not read the saved sort order.', err);
    return 'name';
  }
}

/**
 * @param {string} key one of SORT_KEYS
 * @param {Pick<Storage, 'setItem'>} [storage]
 */
export function saveSortPreference(key, storage = globalThis.localStorage) {
  try {
    storage.setItem(SORT_STORAGE_KEY, key);
  } catch (err) {
    console.warn('Could not save the sort order.', err);
  }
}

/**
 * Renders collection rows with textContent only (AGENTS.md UI rules).
 * @param {HTMLElement} list
 * @param {object[]} games
 * @param {{onRemove: (game: object) => void}} handlers
 */
export function renderGameList(list, games, { onRemove }) {
  list.replaceChildren(...games.map((game) => {
    const li = document.createElement('li');
    li.className = 'game';
    li.dataset.id = game.id;

    // Placeholder instead of a BGG image: remote images would need a CSP change and break offline use.
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.textContent = game.name.charAt(0).toUpperCase();

    const info = document.createElement('div');
    info.className = 'info';
    const title = document.createElement('strong');
    title.textContent = game.name;
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = metaLine(game);
    info.append(title, meta);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${game.name} from my collection`);
    remove.addEventListener('click', () => onRemove(game));

    li.append(thumb, info, remove);
    return li;
  }));
}

/** @returns {string} e.g. "2015 · 2–4 players · 60 min" */
function metaLine(game) {
  const parts = [];
  if (game.year) parts.push(game.year);
  const players = [...new Set([game.minPlayers, game.maxPlayers].filter(Boolean))];
  if (players.length) parts.push(`${players.join('–')} players`);
  if (game.playTime) parts.push(`${game.playTime} min`);
  return parts.join(' · ');
}
