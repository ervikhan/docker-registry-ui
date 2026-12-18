import test from 'node:test';
import assert from 'node:assert/strict';
import { client, startApp, DIGEST } from './helpers.js';

test('alur login, sesi, cookie, header keamanan', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  const c = client(env.base);

  let r = await c.req('GET', '/api/session');
  assert.equal(r.json.authenticated, false);

  r = await c.req('GET', '/api/repositories');
  assert.equal(r.status, 401);

  r = await c.login('admin', 'salah');
  assert.equal(r.status, 401);

  r = await c.login();
  assert.equal(r.status, 200);
  const cookie = r.setCookie[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /Secure/, 'HTTP langsung -> tanpa Secure');

  // Di balik proxy tepercaya dengan X-Forwarded-Proto=https -> Secure + __Host-
  const c2 = client(env.base, { 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.20', origin: env.base.replace('http:', 'https:') });
  r = await c2.login();
  assert.match(r.setCookie[0], /^__Host-rui_session=/);
  assert.match(r.setCookie[0], /; Secure/);

  r = await c.req('GET', '/');
  assert.equal(r.status, 200);
  const h = r.headers;
  assert.match(h.get('content-security-policy'), /default-src 'none'/);
  assert.equal(h.get('x-frame-options'), 'DENY');
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('referrer-policy'), 'no-referrer');
  assert.equal(h.get('strict-transport-security'), null, 'HSTS hanya dari Nginx');
});

test('repositori, tag, detail (tanpa membocorkan nilai env)', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  const c = client(env.base);
  await c.login();

  let r = await c.req('GET', '/api/repositories?q=team');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((i) => i.name), ['team/app']);
  assert.equal(r.json.items[0].tagCount, 2);

  r = await c.req('GET', '/api/tags?repo=team/app');
  assert.equal(r.status, 200);
  assert.equal(r.json.totalTags, 2);
  assert.equal(r.json.items[0].digest, DIGEST);
  assert.equal(r.json.items[0].platforms[0].architecture, 'amd64');

  r = await c.req('GET', '/api/tag?repo=team/app&reference=latest');
  assert.equal(r.status, 200);
  assert.equal(r.json.layers.length, 1);
  assert.deepEqual(r.json.config.envNames, ['SECRET']);
  assert.ok(!JSON.stringify(r.json.config).includes('hunter2'));
  assert.deepEqual(r.json.sameDigestTags.tags.sort(), ['latest', 'v1']);
});

test('input berbahaya ditolak sebelum menyentuh registry (SSRF/traversal)', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  const c = client(env.base);
  await c.login();
  const before = env.registry.state.calls.length;
  for (const q of [
    '/api/tags?repo=../../etc/passwd',
    '/api/tags?repo=a%2F..%2Fb',
    '/api/tags?repo=http://evil.example/x',
    '/api/tag?repo=team/app&reference=..%2F..%2F_catalog',
    '/api/tag?repo=team/app&reference=sha256:xyz',
    '/api/tags?repo=',
  ]) {
    const r = await c.req('GET', q);
    assert.equal(r.status, 400, q);
  }
  assert.equal(env.registry.state.calls.length, before, 'tidak ada request ke registry');
});

test('hapus tag: butuh admin, CSRF, konfirmasi eksplisit; tercatat di audit', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  const viewer = client(env.base);
  await viewer.login('viewer', 'viewer-password-123');
  let r = await viewer.req('POST', '/api/tags/delete', { body: { repo: 'team/app', tag: 'v1', confirm: 'team/app:v1' } });
  assert.equal(r.status, 403);
  r = await viewer.req('GET', '/api/audit');
  assert.equal(r.status, 403);

  const c = client(env.base);
  await c.login();

  // tanpa CSRF
  const raw = await fetch(`${env.base}/api/tags/delete`, { method: 'POST', headers: { cookie: c.cookie, origin: env.base, 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'team/app', tag: 'v1', confirm: 'team/app:v1' }) });
  assert.equal(raw.status, 403);

  // origin asing
  r = await c.req('POST', '/api/tags/delete', { headers: { origin: 'https://evil.example' }, body: { repo: 'team/app', tag: 'v1', confirm: 'team/app:v1' } });
  assert.equal(r.status, 403);

  // konfirmasi salah
  r = await c.req('POST', '/api/tags/delete', { body: { repo: 'team/app', tag: 'v1', confirm: 'v1' } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'CONFIRM_MISMATCH');
  assert.equal(env.registry.state.deleted.length, 0);

  r = await c.req('POST', '/api/tags/delete', { body: { repo: 'team/app', tag: 'v1', confirm: 'team/app:v1' } });
  assert.equal(r.status, 200);
  assert.deepEqual(env.registry.state.deleted, ['team/app@v1']);

  r = await c.req('GET', '/api/audit?action=tag.delete');
  assert.equal(r.status, 200);
  assert.equal(r.json.items[0].target, 'team/app:v1');
  assert.equal(r.json.items[0].status, 'success');
  assert.equal(r.json.items[0].user, 'admin');
  assert.ok(r.json.items[0].ip);
});

test('hapus manifest memakai digest + konfirmasi digest pendek', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  const c = client(env.base);
  await c.login();
  let r = await c.req('POST', '/api/manifests/delete', { body: { repo: 'team/app', digest: DIGEST, confirm: 'team/app' } });
  assert.equal(r.status, 400);
  r = await c.req('POST', '/api/manifests/delete', { body: { repo: 'team/app', digest: DIGEST, confirm: `team/app@${DIGEST.slice(0, 19)}` } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.affectedTags.sort(), ['latest', 'v1']);
});

test('ALLOW_DELETE=false menolak penghapusan', async (t) => {
  const env = await startApp({ env: { ALLOW_DELETE: 'false' } });
  t.after(() => env.close());
  const c = client(env.base);
  await c.login();
  const r = await c.req('POST', '/api/tags/delete', { body: { repo: 'team/app', tag: 'v1', confirm: 'team/app:v1' } });
  assert.equal(r.status, 403);
});

test('brute-force login dikunci (429) dan header Retry-After ada', async (t) => {
  const env = await startApp({ env: { LOGIN_MAX_FAILURES_PER_USER: '3' } });
  t.after(() => env.close());
  const c = client(env.base);
  for (let i = 0; i < 3; i++) assert.equal((await c.login('admin', 'salah')).status, 401);
  const r = await c.login(); // password benar tapi akun terkunci
  assert.equal(r.status, 429);
  assert.ok(r.headers.get('retry-after'));
});

test('XFF palsu dari peer tidak tepercaya tidak dipakai (IP di audit = peer)', async (t) => {
  const env = await startApp({ env: { TRUST_PROXY: '10.99.0.0/16' } });
  t.after(() => env.close());
  const c = client(env.base, { 'x-forwarded-for': '9.9.9.9', 'x-forwarded-proto': 'https' });
  const r = await c.login();
  assert.doesNotMatch(r.setCookie[0], /Secure/);
  const a = client(env.base);
  await a.login();
  const log = await a.req('GET', '/api/audit');
  assert.ok(log.json.items.every((x) => x.ip !== '9.9.9.9'));
});

test('REQUIRE_HTTPS + PUBLIC_URL: tolak HTTP biasa & Host asing', async (t) => {
  const env = await startApp({ env: { PUBLIC_URL: 'https://ui.example.com', REQUIRE_HTTPS: 'true' } });
  t.after(() => env.close());
  let r = await fetch(`${env.base}/`);
  assert.equal(r.status, 426);
  r = await fetch(`${env.base}/`, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example', host: '127.0.0.1' } });
  assert.equal(r.status, 421);
  r = await fetch(`${env.base}/`, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'ui.example.com' } });
  assert.equal(r.status, 200);
  // /healthz tetap dapat diakses untuk healthcheck container
  assert.equal((await fetch(`${env.base}/healthz`)).status, 200);
});

test('kredensial layanan dikirim ke registry & health mendeteksi auth gagal', async (t) => {
  const good = `Basic ${Buffer.from('svc:pw').toString('base64')}`;
  const env = await startApp({ registry: { requireAuth: good }, env: { REGISTRY_USERNAME: 'svc', REGISTRY_PASSWORD: 'pw' } });
  t.after(() => env.close());
  const c = client(env.base);
  await c.login();
  let r = await c.req('GET', '/api/health?refresh=1');
  assert.equal(r.json.status, 'online');
  assert.equal(r.json.apiVersion, 'registry/2.0');

  const bad = await startApp({ registry: { requireAuth: good }, env: { REGISTRY_USERNAME: 'svc', REGISTRY_PASSWORD: 'salah' } });
  t.after(() => bad.close());
  const c2 = client(bad.base);
  await c2.login();
  r = await c2.req('GET', '/api/health?refresh=1');
  assert.equal(r.json.status, 'auth_failed');
  r = await c2.req('GET', '/api/repositories');
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, 'REGISTRY_AUTH_FAILED');
});

test('registry mati -> 503 bersih, tanpa bocor detail internal', async (t) => {
  const env = await startApp();
  t.after(() => env.app.stop().catch(() => {}));
  const c = client(env.base);
  await c.login();
  await env.registry.close();
  const r = await c.req('GET', '/api/repositories');
  assert.equal(r.status, 503);
  assert.ok(!r.text.includes('127.0.0.1'));
  const h = await c.req('GET', '/api/health?refresh=1');
  assert.equal(h.json.status, 'offline');
});

test('aset statis: tidak ada path traversal & metode terbatas', async (t) => {
  const env = await startApp();
  t.after(() => env.close());
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/assets/../../package.json', '/src/server.js', '/package.json']) {
    const r = await fetch(env.base + p);
    assert.equal(r.status, 404, p);
  }
  assert.equal((await fetch(`${env.base}/assets/css/app.css`)).status, 200);
  assert.equal((await fetch(`${env.base}/`, { method: 'POST' })).status, 405);
});
