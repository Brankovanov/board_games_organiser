/**
 * Collection helpers. Filtering and sorting are pure so node:test can cover them; only
 * renderGameList touches the DOM.
 */

export const SORT_KEYS = ['name', 'year', 'added'];
/** Fields the add and edit form can change. */
export const FORM_FIELDS = ['name', 'year', 'minPlayers', 'maxPlayers', 'playTime', 'image'];
const SORT_STORAGE_KEY = 'bgc.sort';

/**
 * A BGG game with edits shows base fields overlaid by `edited`; a `null` edit hides the base field.
 * @param {object} game as stored
 * @returns {object} the game as the user sees it
 */
export function effectiveGame(game) {
  if (!game.edited) return game;
  const { edited, ...base } = game;
  const shown = { ...base };
  for (const [field, value] of Object.entries(edited)) {
    if (value === null) delete shown[field];
    else shown[field] = value;
  }
  return shown;
}

/**
 * Changes a form submission makes to a game. Cleared fields become `null`.
 * @param {object} current the game as shown (see effectiveGame)
 * @param {Record<string, string>} values trimmed form values
 * @returns {Record<string, string | null>} only the fields that differ
 */
export function diffGame(current, values) {
  const changes = {};
  for (const field of FORM_FIELDS) {
    const before = current[field] === undefined ? '' : String(current[field]);
    const after = values[field] ?? '';
    if (before === after) continue;
    changes[field] = after === '' ? null : after;
  }
  return changes;
}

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
 * @param {object[]} games effective games (see effectiveGame)
 * @param {{onEdit: (game: object) => void, onRemove: (game: object) => void}} handlers
 */
export function renderGameList(list, games, { onEdit, onRemove }) {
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

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${game.name}`);
    edit.addEventListener('click', () => onEdit(game));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${game.name} from my collection`);
    remove.addEventListener('click', () => onRemove(game));

    li.append(thumb, info, edit, remove);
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
