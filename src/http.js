import { MAX_BODY_BYTES } from './config.js';

const STATUS_BY_CODE = {
  BAD_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PAYLOAD_TOO_LARGE: 413,
  BGG_AUTH: 502,
  BGG_BUSY: 503,
  INTERNAL: 500,
};

/**
 * Creates an Error carrying an API error code (see AGENTS.md).
 * @param {keyof typeof STATUS_BY_CODE} code
 * @param {string} message safe to show to the client
 * @returns {Error & {code: string}}
 */
export function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
export function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

/**
 * Maps any error to the `{error, code}` shape. Internal details are logged, never sent.
 * @param {import('node:http').ServerResponse} res
 * @param {Error & {code?: string}} err
 */
export function sendError(res, err) {
  const code = Object.hasOwn(STATUS_BY_CODE, err.code) ? err.code : 'INTERNAL';
  if (code === 'INTERNAL') console.error(err);
  const message = code === 'INTERNAL' ? 'Internal error' : err.message;
  if (res.headersSent) return res.end();
  sendJson(res, STATUS_BY_CODE[code], { error: message, code });
}

/**
 * Reads a request body as text, enforcing the size cap and Content-Type.
 * @param {import('node:http').IncomingMessage} req
 * @param {string} type required Content-Type prefix
 * @param {number} limit
 * @returns {Promise<string>}
 */
function readBody(req, type, limit) {
  return new Promise((resolve, reject) => {
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.startsWith(type)) {
      reject(fail('BAD_INPUT', `Content-Type must be ${type}`));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        reject(fail('PAYLOAD_TOO_LARGE', 'Request body is too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (tooLarge) return;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

/**
 * Reads and parses a JSON body, enforcing the size cap.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [limit]
 * @returns {Promise<unknown>}
 */
export async function readJson(req, limit = MAX_BODY_BYTES) {
  const text = await readBody(req, 'application/json', limit);
  try {
    return JSON.parse(text);
  } catch {
    throw fail('BAD_INPUT', 'Body must be valid JSON');
  }
}

/**
 * Reads a text body (used for the CSV import), enforcing the size cap.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit
 * @returns {Promise<string>}
 */
export function readText(req, limit) {
  return readBody(req, 'text/csv', limit);
}

