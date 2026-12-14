const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * @param {string} text
 * @returns {string} text with XML entities decoded
 */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = isHex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity] ?? match;
  });
}

function parseAttrs(text) {
  const attrs = {};
  for (const m of text.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[m[1]] = decodeEntities(m[2]);
  return attrs;
}

function elementAttrs(xml, tag) {
  return [...xml.matchAll(new RegExp(`<${tag}\\b([^>]*?)\\/?>`, 'g'))].map((m) => parseAttrs(m[1]));
}

function elementText(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`));
  return m ? decodeEntities(m[1].trim()) : undefined;
}

/**
 * Normalises BGG /thing XML into Game-shaped objects (PLAN section 4).
 * Missing or empty fields are omitted, never set to "undefined".
 * @param {string} xml
 * @returns {Array<{id: string, name?: string, year?: string, image?: string,
 *   minPlayers?: string, maxPlayers?: string, playTime?: string}>}
 */
export function parseThingItems(xml) {
  return parseItems(xml, (attrs, body) => {
    const value = (tag) => elementAttrs(body, tag)[0]?.value;
    return {
      id: attrs.id,
      name: primaryName(body),
      year: value('yearpublished'),
      image: elementText(body, 'image'),
      minPlayers: value('minplayers'),
      maxPlayers: value('maxplayers'),
      playTime: value('playingtime'),
    };
  });
}

/**
 * Normalises BGG /search XML into `{id, name, year?}` objects.
 * @param {string} xml
 * @returns {Array<{id: string, name?: string, year?: string}>}
 */
export function parseSearchItems(xml) {
  return parseItems(xml, (attrs, body) => ({
    id: attrs.id,
    name: primaryName(body),
    year: elementAttrs(body, 'yearpublished')[0]?.value,
  }));
}

function primaryName(body) {
  const names = elementAttrs(body, 'name');
  return (names.find((n) => n.type === 'primary') ?? names[0])?.value;
}

/** Walks `<item>` elements (self-closing ones are skipped) and drops empty fields. */
function parseItems(xml, pick) {
  const items = [];
  for (const m of xml.matchAll(/<item\b([^>]*?)(?<!\/)>([\s\S]*?)<\/item>/g)) {
    const game = pick(parseAttrs(m[1]), m[2]);
    for (const key of Object.keys(game)) {
      if (game[key] === undefined || game[key] === '') delete game[key];
    }
    items.push(game);
  }
  return items;
}
