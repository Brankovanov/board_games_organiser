const form = document.querySelector('#search-form');
const input = document.querySelector('#search-input');
const results = document.querySelector('#results');
const liveButton = document.querySelector('#live-search');
const statusLine = document.querySelector('#index-status');
const message = document.querySelector('#message');
const importFile = document.querySelector('#import-file');

/** Shows a message as text only; never innerHTML (AGENTS.md UI rules). */
function say(text) {
  message.textContent = text;
}

function renderResults(items) {
  results.replaceChildren();
  for (const item of items) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = item.year ? `${item.name} (${item.year})` : item.name;
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = 'Add';
    add.setAttribute('aria-label', `Add ${item.name} to my collection`);
    add.addEventListener('click', () => addGame(item, add));
    li.append(label, add);
    results.append(li);
  }
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.status === 204 ? null : res.json();
}

async function search(live) {
  const q = input.value.trim();
  if (q.length < 2) {
    say('Type at least two characters.');
    return;
  }
  say(live ? 'Searching BoardGameGeek…' : '');
  try {
    const url = `/api/search?q=${encodeURIComponent(q)}${live ? '&live=1' : ''}`;
    const items = await fetchJson(url);
    if (items === null) return; // a newer search superseded this one
    renderResults(items);
    // Offer the live fallback only when the local index has nothing for the query.
    liveButton.hidden = live || items.length > 0;
    say(items.length === 0 ? 'No games found.' : '');
  } catch (err) {
    say(err.message);
  }
}

async function addGame(item, button) {
  button.disabled = true;
  try {
    await fetchJson('/api/games', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, name: item.name, year: item.year }),
    });
    say(`Added ${item.name}.`);
  } catch (err) {
    button.disabled = false;
    say(err.message);
  }
}

async function refreshStatus() {
  const status = await fetchJson('/api/index/status');
  statusLine.textContent = status.ready
    ? `${status.count.toLocaleString()} games indexed (built ${new Date(status.builtAt).toLocaleDateString()}).`
    : 'No search index yet. Import the ranks CSV below.';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  search(false);
});

liveButton.addEventListener('click', () => search(true));

importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  if (!file) return;
  say('Importing…');
  try {
    const result = await fetchJson('/api/index/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: await file.text(),
    });
    say(`Imported ${result.count.toLocaleString()} games.`);
    await refreshStatus();
  } catch (err) {
    say(err.message);
  } finally {
    importFile.value = '';
  }
});

refreshStatus().catch((err) => say(err.message));
