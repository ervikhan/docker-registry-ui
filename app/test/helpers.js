import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { hashPassword } from '../src/auth/passwords.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';

export const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
export const DIGEST = `sha256:${'a'.repeat(64)}`;
export const CONFIG_DIGEST = `sha256:${'b'.repeat(64)}`;
export const LAYER_DIGEST = `sha256:${'c'.repeat(64)}`;

/** Registry palsu in-memory yang meniru bagian API v2 yang dipakai UI. */
export async function startFakeRegistry({ requireAuth } = {}) {
  const state = {
    repos: { 'team/app': { latest: DIGEST, v1: DIGEST }, base: { '1.0': DIGEST } },
    deleted: [],
    calls: [],
  };
  const manifest = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: CONFIG_DIGEST, size: 100 },
    layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: LAYER_DIGEST, size: 5000 }],
  };
  const config = { created: '2025-01-02T03:04:05Z', os: 'linux', architecture: 'amd64', config: { User: '1000', Env: ['SECRET=hunter2'], Cmd: ['run'] } };
  const server = http.createServer((req, res) => {
    state.calls.push(`${req.method} ${req.url}`);
    const json = (code, obj, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(obj)); };
    if (requireAuth && req.headers.authorization !== requireAuth) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' });
      return res.end();
    }
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/v2/') return json(200, {}, { 'docker-distribution-api-version': 'registry/2.0' });
    if (u.pathname === '/v2/_catalog') return json(200, { repositories: Object.keys(state.repos) });
    let m = /^\/v2\/(.+)\/tags\/list$/.exec(u.pathname);
    if (m) {
      const r = state.repos[m[1]];
      return r ? json(200, { name: m[1], tags: Object.keys(r) }) : json(404, { errors: [] });
    }
    m = /^\/v2\/(.+)\/manifests\/(.+)$/.exec(u.pathname);
    if (m) {
      const [, name, ref] = m;
      if (req.method === 'DELETE') {
        if (!state.repos[name]) return json(404, {});
        if (ref.startsWith('sha256:')) {
          if (ref === `sha256:${'0'.repeat(64)}`) return json(404, {});
          for (const t of Object.keys(state.repos[name])) if (state.repos[name][t] === ref) delete state.repos[name][t];
        } else delete state.repos[name][ref];
        state.deleted.push(`${name}@${ref}`);
        return json(202, {});
      }
      const digest = ref.startsWith('sha256:') ? ref : state.repos[name]?.[ref];
      if (!digest) return json(404, {});
      const body = JSON.stringify(manifest);
      res.writeHead(200, { 'content-type': manifest.mediaType, 'docker-content-digest': digest, 'content-length': Buffer.byteLength(body) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    if (u.pathname === `/v2/${'team/app'}/blobs/${CONFIG_DIGEST}` || u.pathname.endsWith(`/blobs/${CONFIG_DIGEST}`)) return json(200, config);
    return json(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export async function startApp(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rui-'));
  const usersFile = path.join(dir, 'users.txt');
  const adminHash = await hashPassword('correct-horse-battery');
  const viewerHash = await hashPassword('viewer-password-123');
  fs.writeFileSync(usersFile, `admin:admin:${adminHash}\nviewer:viewer:${viewerHash}\n`);
  const registry = await startFakeRegistry(overrides.registry);
  const config = loadConfig({
    PORT: '0',
    HOST: '127.0.0.1',
    REGISTRY_URL: registry.url,
    SESSION_SECRET: 's'.repeat(40),
    UI_USERS_FILE: usersFile,
    DATA_DIR: path.join(dir, 'data'),
    REQUIRE_HTTPS: 'false',
    COOKIE_SECURE: 'auto',
    TRUST_PROXY: 'loopback',
    HEALTH_INTERVAL_SECONDS: '3600',
    CACHE_TTL_SECONDS: '0',
    ...overrides.env,
  });
  const app = createApp({ config, logger: silentLogger });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    app, registry, config, base, dir,
    async close() { await app.stop(); await registry.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** Klien HTTP kecil dengan cookie jar. */
export function client(base, defaults = {}) {
  let cookie = '';
  let csrf = '';
  const self = {
    get cookie() { return cookie; },
    async req(method, p, { body, headers = {}, raw } = {}) {
      const h = { origin: base, ...defaults, ...headers };
      if (cookie) h.cookie = cookie;
      if (csrf && method !== 'GET') h['x-csrf-token'] = csrf;
      if (body !== undefined) h['content-type'] = 'application/json';
      const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
      const set = res.headers.getSetCookie?.() ?? [];
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* html */ }
      if (json?.csrfToken) csrf = json.csrfToken;
      return { status: res.status, headers: res.headers, json, text, setCookie: set };
    },
    login: (u = 'admin', p = 'correct-horse-battery') => self.req('POST', '/api/login', { body: { username: u, password: p } }),
  };
  return self;
}
