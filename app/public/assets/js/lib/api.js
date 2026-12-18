export class ApiError extends Error {
  constructor(status, code, message, requestId) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

let csrfToken = '';
let onUnauthorized = () => {};

export const setCsrf = (t) => { csrfToken = t || ''; };
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

async function call(method, path, { query, body, signal } = {}) {
  const url = new URL(path, window.location.origin);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-csrf-token'] = csrfToken;
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store', signal, redirect: 'error' });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Tidak dapat menghubungi server');
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const e = data?.error || {};
    const err = new ApiError(res.status, e.code || 'ERROR', e.message || `Permintaan gagal (HTTP ${res.status})`, e.requestId);
    if (res.status === 401 && path !== '/api/login' && path !== '/api/session') onUnauthorized(err);
    throw err;
  }
  return data;
}

export const api = {
  session: () => call('GET', '/api/session'),
  login: (username, password) => call('POST', '/api/login', { body: { username, password } }),
  logout: () => call('POST', '/api/logout', { body: {} }),
  health: (refresh) => call('GET', '/api/health', { query: { refresh: refresh ? '1' : undefined } }),
  repositories: (query, signal) => call('GET', '/api/repositories', { query, signal }),
  tags: (query, signal) => call('GET', '/api/tags', { query, signal }),
  tag: (repo, reference, signal) => call('GET', '/api/tag', { query: { repo, reference }, signal }),
  deleteTag: (repo, tag, confirm) => call('POST', '/api/tags/delete', { body: { repo, tag, confirm } }),
  deleteManifest: (repo, digest, confirm) => call('POST', '/api/manifests/delete', { body: { repo, digest, confirm } }),
  audit: (query, signal) => call('GET', '/api/audit', { query, signal }),
};
