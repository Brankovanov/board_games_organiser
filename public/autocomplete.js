/**
 * ARIA combobox (WAI-ARIA APG pattern) for the game search box. Results load as the user
 * types, after a short pause. Responses to older queries are dropped.
 *
 * @param {object} options
 * @param {HTMLInputElement} options.input element with role="combobox"
 * @param {HTMLElement} options.listbox element with role="listbox"
 * @param {(q: string) => Promise<object[] | null>} options.search null means superseded
 * @param {(item: object) => void} options.onChoose called when an option is picked
 * @param {(items: object[], q: string) => void} options.onResults called after a local search
 * @param {(err: unknown) => void} options.onError
 * @param {(busy: boolean) => void} options.onPending
 * @param {number} [options.delay=120] ms to wait after the last keystroke
 * @returns {{show: (items: object[]) => void, runNow: () => void, close: () => void}}
 */
export function attachCombobox({ input, listbox, search, onChoose, onResults, onError, onPending, delay = 120 }) {
  let items = [];
  let active = -1;
  let timer = 0;
  // Bumped on every new query or close, so only the latest request can update the list.
  let seq = 0;

  const optionId = (i) => `${listbox.id}-option-${i}`;

  function paint(list) {
    items = list;
    active = -1;
    listbox.replaceChildren(...list.map((item, i) => {
      const li = document.createElement('li');
      li.id = optionId(i);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.textContent = optionLabel(item);
      // Keep focus in the input while the pointer is on an option.
      li.addEventListener('mousedown', (event) => event.preventDefault());
      li.addEventListener('click', () => choose(i));
      return li;
    }));
    input.setAttribute('aria-expanded', String(list.length > 0));
    input.removeAttribute('aria-activedescendant');
  }

  function setActive(i) {
    active = i;
    [...listbox.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i < 0) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    input.setAttribute('aria-activedescendant', optionId(i));
    listbox.children[i].scrollIntoView({ block: 'nearest' });
  }

  function close() {
    clearTimeout(timer);
    seq++;
    paint([]);
    onPending(false);
  }

  function choose(i) {
    const item = items[i];
    close();
    onChoose(item);
  }

  async function run(q) {
    const mine = ++seq;
    onPending(true);
    try {
      const list = await search(q);
      if (mine !== seq || list === null) return;
      paint(list);
      onResults(list, q);
    } catch (err) {
      if (mine === seq) onError(err);
    } finally {
      if (mine === seq) onPending(false);
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) {
      close();
      onResults([], q);
      return;
    }
    timer = setTimeout(() => run(q), delay);
  });

  input.addEventListener('keydown', (event) => {
    const open = items.length > 0;
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault();
      setActive((active + 1) % items.length);
    } else if (event.key === 'ArrowUp' && open) {
      event.preventDefault();
      setActive(active <= 0 ? items.length - 1 : active - 1);
    } else if (event.key === 'Enter' && open && active >= 0) {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    }
  });

  input.addEventListener('blur', close);

  return {
    /** Shows results that came from a different source (the live BGG search). */
    show(list) {
      seq++;
      onPending(false);
      paint(list);
    },
    /** Runs the search now, without waiting for the typing pause (form submit). */
    runNow() {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length >= 2) run(q);
    },
    close,
  };
}

/** @param {{name: string, year?: string, source?: string}} item */
function optionLabel(item) {
  const base = item.year ? `${item.name} (${item.year})` : item.name;
  return item.source === 'live' ? `${base}, from BoardGameGeek` : base;
}
