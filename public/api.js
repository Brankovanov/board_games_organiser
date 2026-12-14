/**
 * Client for the local /api routes. Failures carry the server's error code so the UI can
 * show a specific message (AGENTS.md error codes).
 */

const CODE_MESSAGES = {
  BGG_BUSY: 'BoardGameGeek is busy right now. Try again in a moment.',
  BGG_AUTH: 'BoardGameGeek did not accept the API token. Check it in File > Set BGG token.',
  NETWORK: 'Cannot reach the local server. Restart the app.',
};

/**
 * @param {unknown} err
 * @returns {string} text safe to show the user
 */
export function messageFor(err) {
  return CODE_MESSAGES[err?.code] ?? err?.message ?? 'Something went wrong.';
}

/**
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<any>} parsed body, or null for 204
 */
async function request(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw Object.assign(new Error(CODE_MESSAGES.NETWORK), { code: 'NETWORK' });
  }
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { code: body.code });
  }
  return body;
}

const json = (method, payload) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});

export const api = {
  indexStatus: () => request('/api/index/status'),

  importIndex: (csv) =>
    request('/api/index/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: csv,
    }),

  /** @returns {Promise<object[] | null>} null when a newer live search superseded this one */
  search: (q, live) => request(`/api/search?q=${encodeURIComponent(q)}${live ? '&live=1' : ''}`),

  listGames: () => request('/api/games'),

  /** @param {'collection' | 'wishlist'} [list] where a new game goes; the server defaults to the collection */
  addGame: ({ id, name, year, list }) => request('/api/games', json('POST', { id, name, year, list })),

  /** @param {Record<string, string>} fields form values; the server assigns the id */
  addManualGame: (fields) => request('/api/games', json('POST', { ...fields, source: 'manual' })),

  /** @param {Record<string, string | null> | {reset: true}} changes */
  patchGame: (id, changes) => request(`/api/games?id=${encodeURIComponent(id)}`, json('PATCH', changes)),

  /** keepalive lets a removal finish when the window closes during the undo period. */
  removeGame: (id, { keepalive = false } = {}) =>
    request(`/api/games?id=${encodeURIComponent(id)}`, { method: 'DELETE', keepalive }),

  listLists: () => request('/api/lists'),

  createList: (name) => request('/api/lists', json('POST', { name })),

  renameList: (id, name) => request(`/api/lists?id=${encodeURIComponent(id)}`, json('PATCH', { name })),

  deleteList: (id) => request(`/api/lists?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
