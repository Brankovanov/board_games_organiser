/**
 * Collection helpers. Filtering, sorting, and preferences are pure or take storage as a
 * parameter, so node:test can cover them; only the render functions touch the DOM.
 */

export const SORT_KEYS = ['name', 'year', 'minPlayers', 'maxPlayers', 'playTime', 'added', 'source'];
export const SORT_DIRS = ['asc', 'desc'];
export const VIEWS = ['table', 'cards'];
export const SOURCES = ['all', 'bgg', 'manual'];
/** Fields the add and edit form can change. */
export const FORM_FIELDS = ['name', 'year', 'minPlayers', 'maxPlayers', 'playTime', 'image'];
const PREFS_STORAGE_KEY = 'bgc.prefs';
export const DEFAULT_PREFS = Object.freeze({ sort: 'name', dir: 'asc', view: 'table' });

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

/** @returns {'manual' | 'bgg'} where the game came from */
export function sourceOf(game) {
  return game.source === 'manual' ? 'manual' : 'bgg';
}

/**
 * The built-in list a game is in. A game with no `list` field is in the collection.
 * @returns {'collection' | 'wishlist'}
 */
export function listOf(game) {
  return game.list === 'wishlist' ? 'wishlist' : 'collection';
}

/**
 * Whether a game belongs to a tab. Tabs are the two built-in lists or a custom list id.
 * @param {object} game
 * @param {string} tab 'collection' | 'wishlist' | custom list id
 */
export function inList(game, tab) {
  if (tab === 'collection' || tab === 'wishlist') return listOf(game) === tab;
  return Array.isArray(game.lists) && game.lists.includes(tab);
}

/** @returns {number | null} the value as an integer, or null when it is not one */
function toInteger(value) {
  const text = String(value ?? '').trim();
  return /^-?\d+$/.test(text) ? Number(text) : null;
}

/**
 * Keeps games that match every criterion that is set. Empty criteria are ignored; a game
 * without a value for a filtered property does not match that filter.
 * @param {object[]} games
 * @param {{name?: string, yearFrom?: string, yearTo?: string, players?: string,
 *   maxTime?: string, source?: string}} [criteria] raw form values
 * @returns {object[]}
 */
export function filterGames(games, criteria = {}) {
  const q = normalizeText(criteria.name ?? '');
  const yearFrom = toInteger(criteria.yearFrom);
  const yearTo = toInteger(criteria.yearTo);
  const players = toInteger(criteria.players);
  const maxTime = toInteger(criteria.maxTime);
  const source = criteria.source ?? 'all';

  return games.filter((game) => {
    if (q && !normalizeText(game.name).includes(q)) return false;
    if (yearFrom !== null || yearTo !== null) {
      const year = toInteger(game.year);
      if (year === null || (yearFrom !== null && year < yearFrom) || (yearTo !== null && year > yearTo)) return false;
    }
    if (players !== null) {
      // A game with only one player count is treated as fixed at that count.
      const min = toInteger(game.minPlayers) ?? toInteger(game.maxPlayers);
      const max = toInteger(game.maxPlayers) ?? toInteger(game.minPlayers);
      if (min === null || max === null || players < min || players > max) return false;
    }
    if (maxTime !== null) {
      const time = toInteger(game.playTime);
      if (time === null || time > maxTime) return false;
    }
    return source === 'all' || sourceOf(game) === source;
  });
}

/** Sort value per key. Null means "no value", which always sorts last. */
const SORT_VALUES = {
  name: (game) => game.name,
  year: (game) => toInteger(game.year),
  minPlayers: (game) => toInteger(game.minPlayers),
  maxPlayers: (game) => toInteger(game.maxPlayers),
  playTime: (game) => toInteger(game.playTime),
  added: (game) => game.addedAt || null,
  source: (game) => sourceOf(game),
};

/**
 * Sorts by one property. Ties and the name sort use name A to Z. Games with no value for
 * the property come last in either direction.
 * @param {object[]} games
 * @param {string} key one of SORT_KEYS; unknown keys sort by name
 * @param {string} [dir] 'asc' or 'desc'
 * @returns {object[]} a new array
 */
export function sortGames(games, key = 'name', dir = 'asc') {
  const valueOf = SORT_VALUES[key] ?? SORT_VALUES.name;
  const sign = dir === 'desc' ? -1 : 1;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  return [...games].sort((a, b) => {
    const va = valueOf(a);
    const vb = valueOf(b);
    if (va === null || vb === null) {
      if (va === null && vb === null) return byName(a, b);
      return va === null ? 1 : -1;
    }
    const compared = typeof va === 'string' ? va.localeCompare(vb, undefined, { sensitivity: 'base' }) : va - vb;
    return compared !== 0 ? compared * sign : byName(a, b);
  });
}

/**
 * @param {Pick<Storage, 'getItem'>} [storage]
 * @returns {{sort: string, dir: string, view: string}} saved preferences; invalid or missing fields use defaults
 */
export function readPreferences(storage = globalThis.localStorage) {
  let saved = {};
  try {
    saved = JSON.parse(storage.getItem(PREFS_STORAGE_KEY) ?? '{}');
  } catch (err) {
    console.warn('Could not read the saved view settings.', err);
  }
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    sort: pick(saved.sort, SORT_KEYS, DEFAULT_PREFS.sort),
    dir: pick(saved.dir, SORT_DIRS, DEFAULT_PREFS.dir),
    view: pick(saved.view, VIEWS, DEFAULT_PREFS.view),
  };
}

/**
 * @param {{sort: string, dir: string, view: string}} prefs
 * @param {Pick<Storage, 'setItem'>} [storage]
 */
export function savePreferences(prefs, storage = globalThis.localStorage) {
  try {
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch (err) {
    console.warn('Could not save the view settings.', err);
  }
}

/** @returns {string} e.g. "2–4" or "3" or "" */
function playersText(game) {
  const players = [...new Set([game.minPlayers, game.maxPlayers].filter(Boolean))];
  return players.join('–');
}

/** @returns {string} the source as shown to the user */
function sourceText(game) {
  return sourceOf(game) === 'manual' ? 'Manual' : 'BoardGameGeek';
}

/**
 * Builds the action buttons for one game. Move and Lists are optional handlers.
 * @param {object} game
 * @param {{onEdit: Function, onRemove: Function, onMove?: Function, onLists?: Function}} handlers
 */
function actionButtons(game, { onEdit, onRemove, onMove, onLists }) {
  const make = (text, label, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', () => onClick(game));
    return button;
  };
  const buttons = [];
  if (onMove) {
    const toWishList = listOf(game) === 'collection';
    const target = toWishList ? 'wish list' : 'collection';
    buttons.push(make(`To ${target}`, `Move ${game.name} to ${target}`, onMove));
  }
  if (onLists) buttons.push(make('Lists…', `Custom lists for ${game.name}`, onLists));
  buttons.push(make('Edit', `Edit ${game.name}`, onEdit));
  buttons.push(make('Remove', `Remove ${game.name} from all lists`, onRemove));
  return buttons;
}

/**
 * Renders the collection as a table. Text is set with textContent only (AGENTS.md UI rules).
 * @param {HTMLElement} tbody
 * @param {object[]} games effective games, already filtered and sorted
 * @param {{onEdit: (game: object) => void, onRemove: (game: object) => void}} handlers
 */
export function renderGameTable(tbody, games, handlers) {
  tbody.replaceChildren(...games.map((game) => {
    const tr = document.createElement('tr');
    tr.dataset.id = game.id;
    const cells = [
      game.name,
      game.year ?? '',
      playersText(game),
      game.playTime ?? '',
      sourceText(game),
    ].map((value) => {
      const td = document.createElement('td');
      td.textContent = String(value);
      return td;
    });
    const actions = document.createElement('td');
    actions.className = 'actions';
    actions.append(...actionButtons(game, handlers));
    tr.append(...cells, actions);
    return tr;
  }));
}

/**
 * Renders the collection as cards. Text is set with textContent only (AGENTS.md UI rules).
 * @param {HTMLElement} list
 * @param {object[]} games effective games, already filtered and sorted
 * @param {{onEdit: (game: object) => void, onRemove: (game: object) => void}} handlers
 */
export function renderGameCards(list, games, handlers) {
  list.replaceChildren(...games.map((game) => {
    const li = document.createElement('li');
    li.className = 'card';
    li.dataset.id = game.id;

    // Placeholder instead of a BGG image: remote images would need a CSP change and break offline use.
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.textContent = game.name.charAt(0).toUpperCase();

    const title = document.createElement('strong');
    title.textContent = game.name;
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = [game.year, playersText(game) && `${playersText(game)} players`,
      game.playTime && `${game.playTime} min`, sourceText(game)].filter(Boolean).join(' · ');
    const info = document.createElement('div');
    info.className = 'info';
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(...actionButtons(game, handlers));

    li.append(thumb, info, actions);
    return li;
  }));
}
