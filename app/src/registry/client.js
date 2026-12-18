import { assertDigest, assertReference, assertRepo, encodeRepoPath, isDigest, isRepoName, isTag } from './validate.js';

export class RegistryError extends Error {
  /**
   * @param {string} code kode stabil untuk UI
   * @param {number} status HTTP status yang dikembalikan ke browser
   */
  constructor(code, status, message, upstreamStatus) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
}

export const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_CONFIG_BYTES = 1024 * 1024;
const PAGE_SIZE = 1000;

async function readCapped(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body.cancel().catch(() => {});
    throw new RegistryError('RESPONSE_TOO_LARGE', 502, 'Respons registry melebihi batas', res.status);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new RegistryError('RESPONSE_TOO_LARGE', 502, 'Respons registry melebihi batas', res.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Ambil nilai `last` dari header Link rel="next" (tanpa pernah mengikuti URL-nya). */
export function nextCursor(linkHeader, validator) {
  if (!linkHeader) return null;
  const m = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(linkHeader);
  if (!m) return null;
  let last;
  try {
    last = new URL(m[1], 'http://placeholder.invalid').searchParams.get('last');
  } catch {
    return null;
  }
  return last && validator(last) ? last : null;
}

/**
 * Klien HTTP API v2 Registry. URL SELALU dibentuk dari origin tetap (REGISTRY_URL)
 * + path yang divalidasi. Redirect tidak pernah diikuti (anti-SSRF).
 */
export function createRegistryClient(config, { fetchImpl = globalThis.fetch } = {}) {
  const origin = config.registryUrl.origin;
  const authHeader =
    config.registryUser && config.registryPassword
      ? `Basic ${Buffer.from(`${config.registryUser}:${config.registryPassword}`).toString('base64')}`
      : null;

  async function request(method, path, { query, accept, maxBytes = MAX_JSON_BYTES, raw = false } = {}) {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new RegistryError('BAD_TARGET', 500, 'Target registry tidak valid');
    if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));

    const headers = { 'user-agent': 'private-registry-ui/1.0', accept: accept || 'application/json' };
    if (authHeader) headers.authorization = authHeader;

    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(config.registryTimeoutMs),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new RegistryError('REGISTRY_TIMEOUT', 504, 'Registry tidak merespons tepat waktu');
      }
      throw new RegistryError('REGISTRY_UNREACHABLE', 503, 'Registry tidak dapat dihubungi');
    }

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new RegistryError('REDIRECT_BLOCKED', 502, 'Registry mengirim redirect; ditolak demi keamanan', res.status);
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new RegistryError(
        'REGISTRY_AUTH_FAILED',
        502,
        'UI ditolak oleh registry; periksa REGISTRY_USERNAME / REGISTRY_PASSWORD',
        res.status,
      );
    }
    if (method === 'HEAD') return { status: res.status, headers: res.headers, body: Buffer.alloc(0) };
    const body = await readCapped(res, maxBytes);
    if (raw) return { status: res.status, headers: res.headers, body };
    return { status: res.status, headers: res.headers, body };
  }

  function parseJson(body, what) {
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      throw new RegistryError('BAD_RESPONSE', 502, `Respons registry (${what}) bukan JSON valid`);
    }
  }

  function expectOk(res, okStatuses, notFoundMessage) {
    if (okStatuses.includes(res.status)) return;
    if (res.status === 404) throw new RegistryError('NOT_FOUND', 404, notFoundMessage || 'Tidak ditemukan di registry', 404);
    if (res.status === 405) {
      throw new RegistryError(
        'DELETE_DISABLED',
        409,
        'Registry menolak operasi ini (405). Pastikan REGISTRY_STORAGE_DELETE_ENABLED=true',
        405,
      );
    }
    throw new RegistryError('REGISTRY_ERROR', 502, `Registry membalas HTTP ${res.status}`, res.status);
  }

  return {
    /** GET /v2/ — dipakai untuk health check. */
    async ping() {
      const started = performance.now();
      const res = await request('GET', '/v2/');
      return {
        status: res.status,
        latencyMs: Math.round(performance.now() - started),
        apiVersion: res.headers.get('docker-distribution-api-version') || null,
      };
    },

    /** GET /v2/_catalog dengan paginasi cursor. */
    async catalog(maxRepos) {
      const names = [];
      let last;
      let truncated = false;
      for (let guard = 0; guard < 1000; guard++) {
        const res = await request('GET', '/v2/_catalog', { query: { n: PAGE_SIZE, last } });
        expectOk(res, [200]);
        const data = parseJson(res.body, 'catalog');
        for (const name of Array.isArray(data.repositories) ? data.repositories : []) {
          if (typeof name === 'string' && isRepoName(name)) names.push(name);
        }
        const next = nextCursor(res.headers.get('link'), isRepoName);
        if (names.length >= maxRepos) {
          truncated = Boolean(next);
          names.length = Math.min(names.length, maxRepos);
          break;
        }
        if (!next || next === last) break;
        last = next;
      }
      return { names, truncated };
    },

    /** GET /v2/<name>/tags/list dengan paginasi cursor. */
    async tags(repo, maxTags = 50000) {
      const path = `/v2/${encodeRepoPath(repo)}/tags/list`;
      const names = [];
      let last;
      for (let guard = 0; guard < 1000; guard++) {
        const res = await request('GET', path, { query: { n: PAGE_SIZE, last } });
        expectOk(res, [200], 'Repository tidak ditemukan');
        const data = parseJson(res.body, 'tags');
        for (const t of Array.isArray(data.tags) ? data.tags : []) if (isTag(t)) names.push(t);
        const next = nextCursor(res.headers.get('link'), isTag);
        if (!next || next === last || names.length >= maxTags) break;
        last = next;
      }
      return names;
    },

    /** HEAD manifest -> digest (cepat, tanpa body). */
    async headManifest(repo, reference) {
      assertReference(reference);
      const res = await request('HEAD', `/v2/${encodeRepoPath(repo)}/manifests/${reference}`, { accept: MANIFEST_ACCEPT });
      expectOk(res, [200], 'Manifest tidak ditemukan');
      const digest = res.headers.get('docker-content-digest');
      if (!isDigest(digest)) throw new RegistryError('BAD_RESPONSE', 502, 'Registry tidak mengirim Docker-Content-Digest');
      return {
        digest,
        mediaType: (res.headers.get('content-type') || '').split(';')[0].trim(),
        size: Number(res.headers.get('content-length')) || null,
      };
    },

    /** GET manifest -> { digest, mediaType, text, json } */
    async getManifest(repo, reference) {
      assertReference(reference);
      const res = await request('GET', `/v2/${encodeRepoPath(repo)}/manifests/${reference}`, {
        accept: MANIFEST_ACCEPT,
        maxBytes: MAX_MANIFEST_BYTES,
      });
      expectOk(res, [200], 'Manifest tidak ditemukan');
      const digest = res.headers.get('docker-content-digest');
      const text = res.body.toString('utf8');
      return {
        digest: isDigest(digest) ? digest : null,
        mediaType: (res.headers.get('content-type') || '').split(';')[0].trim(),
        text,
        json: parseJson(res.body, 'manifest'),
      };
    },

    /** GET blob konfigurasi image (kecil, JSON). */
    async getConfigBlob(repo, digest) {
      assertDigest(digest);
      const res = await request('GET', `/v2/${encodeRepoPath(repo)}/blobs/${digest}`, { maxBytes: MAX_CONFIG_BYTES });
      expectOk(res, [200], 'Blob tidak ditemukan');
      return parseJson(res.body, 'config blob');
    },

    /** DELETE /v2/<name>/manifests/<tag> — hanya melepas tag. */
    async deleteTag(repo, tag) {
      if (!isTag(tag)) assertReference(tag);
      const res = await request('DELETE', `/v2/${encodeRepoPath(repo)}/manifests/${tag}`);
      expectOk(res, [200, 202], 'Tag tidak ditemukan');
    },

    /** DELETE /v2/<name>/manifests/<digest> — menghapus manifest + semua tag yang menunjuknya. */
    async deleteManifest(repo, digest) {
      assertDigest(digest);
      const res = await request('DELETE', `/v2/${encodeRepoPath(repo)}/manifests/${digest}`);
      expectOk(res, [200, 202], 'Manifest tidak ditemukan');
    },

    /**
     * Mendeteksi apakah DELETE diaktifkan tanpa menghapus apa pun: menghapus
     * digest nol pada repo yang tidak ada. 405 => dinonaktifkan; 404/400 => aktif.
     */
    async probeDeleteEnabled() {
      try {
        const zero = `sha256:${'0'.repeat(64)}`;
        const res = await request('DELETE', `/v2/ui-delete-probe/manifests/${zero}`);
        if (res.status === 405) return false;
        if ([202, 400, 404].includes(res.status)) return true;
        return null;
      } catch {
        return null;
      }
    },

    assertRepo,
  };
}
