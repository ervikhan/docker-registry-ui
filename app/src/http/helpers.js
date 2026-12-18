import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const newRequestId = () => crypto.randomBytes(8).toString('hex');

export function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export function sendError(res, status, code, message, requestId, headers = {}) {
  sendJson(res, status, { error: { code, message, requestId } }, headers);
}

export function parseCookies(header) {
  const out = Object.create(null);
  if (!header || header.length > 4096) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!(k in out)) out[k] = v; // nilai pertama menang
  }
  return out;
}

export function serializeCookie(name, value, { maxAgeSec, secure, httpOnly = true, sameSite = 'Strict', path = '/' }) {
  let c = `${name}=${value}; Path=${path}; SameSite=${sameSite}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  if (maxAgeSec !== undefined) c += `; Max-Age=${maxAgeSec}`;
  return c;
}

export async function readJsonBody(req, limit = 8 * 1024) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type harus application/json');
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'BODY_TOO_LARGE', 'Body terlalu besar');
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new HttpError(413, 'BODY_TOO_LARGE', 'Body terlalu besar');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'BAD_JSON', 'Body bukan JSON valid');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'BAD_JSON', 'Body harus berupa objek JSON');
  }
  return data;
}

export function requireString(obj, key, { max = 256, min = 1 } = {}) {
  const v = obj[key];
  if (typeof v !== 'string' || v.length < min || v.length > max) {
    throw new HttpError(400, 'INVALID_INPUT', `Field "${key}" tidak valid`);
  }
  return v;
}

export const enumParam = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
