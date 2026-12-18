import test from 'node:test';
import assert from 'node:assert/strict';
import { isDigest, isRepoName, isTag, encodeRepoPath } from '../src/registry/validate.js';
import { buildTrust, resolveClient, normalizeIp } from '../src/http/ip.js';
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';
import { parseUsers } from '../src/auth/users.js';
import { createSessionStore } from '../src/auth/sessions.js';
import { RateLimiter } from '../src/auth/ratelimit.js';
import { loadConfig } from '../src/config.js';
import { nextCursor } from '../src/registry/client.js';

test('validasi repository', () => {
  for (const ok of ['a', 'team/app', 'a-b/c_d/e.f', 'x__y', 'a0/b1']) assert.ok(isRepoName(ok), ok);
  for (const bad of ['', 'A', '../etc', 'a/../b', 'a//b', '/a', 'a/', 'a b', 'a%2e', 'a?x=1', 'a#b', 'a@sha256:x', 'http://evil', 'a\\b', '-a', 'a-', '.a', 'a..b', 'a'.repeat(256), 'a\nb']) {
    assert.ok(!isRepoName(bad), JSON.stringify(bad));
  }
  assert.equal(encodeRepoPath('team/app'), 'team/app');
  assert.throws(() => encodeRepoPath('../x'));
});

test('validasi tag & digest', () => {
  for (const ok of ['latest', 'v1.2.3', '_x', 'A-b_c.d', 'a'.repeat(128)]) assert.ok(isTag(ok), ok);
  for (const bad of ['', '.x', '-x', 'a/b', 'a:b', 'a'.repeat(129), 'a b', '../x', 'x?y']) assert.ok(!isTag(bad), bad);
  assert.ok(isDigest(`sha256:${'0'.repeat(64)}`));
  assert.ok(!isDigest(`sha256:${'0'.repeat(63)}`));
  assert.ok(!isDigest(`sha256:${'G'.repeat(64)}`));
  assert.ok(!isDigest(`sha256:${'A'.repeat(64)}`));
  assert.ok(!isDigest(`md5:${'0'.repeat(32)}`));
});

test('trust proxy: XFF hanya dipercaya dari peer tepercaya', () => {
  const trust = buildTrust('loopback,172.28.250.0/24');
  const mk = (remote, headers) => ({ socket: { remoteAddress: remote }, headers });
  // peer tidak tepercaya -> header diabaikan
  let c = resolveClient(mk('203.0.113.9', { 'x-forwarded-for': '1.2.3.4', 'x-forwarded-proto': 'https', host: 'ui' }), trust);
  assert.equal(c.ip, '203.0.113.9');
  assert.equal(c.proto, 'http');
  // peer tepercaya
  c = resolveClient(mk('::ffff:172.28.250.1', { 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'ui.example.com' }), trust);
  assert.deepEqual([c.ip, c.proto, c.host], ['198.51.100.7', 'https', 'ui.example.com']);
  // klien memalsukan XFF di depan: ambil entri tidak-tepercaya paling kanan
  c = resolveClient(mk('127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 198.51.100.7', host: 'x' }), trust);
  assert.equal(c.ip, '198.51.100.7');
  // XFF rusak -> pakai peer
  c = resolveClient(mk('127.0.0.1', { 'x-forwarded-for': 'garbage', host: 'x' }), trust);
  assert.equal(c.ip, '127.0.0.1');
  // host forwarded tidak valid diabaikan
  c = resolveClient(mk('127.0.0.1', { 'x-forwarded-host': 'a/b?c', host: 'real' }), trust);
  assert.equal(c.host, 'real');
  assert.equal(normalizeIp('::ffff:10.0.0.1'), '10.0.0.1');
  assert.throws(() => buildTrust('not-an-ip'));
});

test('password scrypt', async () => {
  const h = await hashPassword('s3cret-password');
  assert.ok(await verifyPassword('s3cret-password', h));
  assert.ok(!(await verifyPassword('salah', h)));
  assert.ok(!(await verifyPassword('x', 'scrypt$1$1$1$a$b')));
});

test('parse users file', async () => {
  const h = await hashPassword('s3cret-password');
  const u = parseUsers(`# komentar\nadmin:admin:${h}\n\nbob:viewer:${h}\n`);
  assert.equal(u.size, 2);
  assert.throws(() => parseUsers(`a:root:${h}`));
  assert.throws(() => parseUsers(`a:admin:${h}\na:admin:${h}`));
  assert.throws(() => parseUsers('a:admin:plaintext'));
  assert.throws(() => parseUsers(''));
});

test('sesi: tanda tangan, idle, CSRF', () => {
  let t = 1000;
  const s = createSessionStore({ secret: 'x'.repeat(40), ttlMs: 10_000, idleMs: 3_000, now: () => t });
  const { cookieValue } = s.create({ username: 'u', role: 'admin', ip: '1.1.1.1' });
  const sess = s.resolve(cookieValue);
  assert.ok(sess);
  assert.equal(s.resolve(`${cookieValue}x`), null);
  assert.equal(s.resolve(cookieValue.replace(/\..*/, '.AAAA')), null);
  assert.ok(s.verifyCsrf(sess, s.csrfToken(sess)));
  assert.ok(!s.verifyCsrf(sess, 'nope'));
  t += 2000; assert.ok(s.resolve(cookieValue));
  t += 3500; assert.equal(s.resolve(cookieValue), null); // idle
  s.close();
});

test('rate limiter', () => {
  let t = 0;
  const r = new RateLimiter({ limit: 3, windowMs: 1000, now: () => t });
  assert.ok(r.hit('a').allowed && r.hit('a').allowed && r.hit('a').allowed);
  assert.ok(!r.hit('a').allowed);
  assert.ok(r.hit('b').allowed);
  t = 1500;
  assert.ok(r.hit('a').allowed);
  r.close();
});

test('config: validasi & secret', () => {
  const base = { SESSION_SECRET: 'x'.repeat(32) };
  assert.throws(() => loadConfig({}), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ SESSION_SECRET: 'short' }), /minimal/);
  assert.throws(() => loadConfig({ ...base, REGISTRY_URL: 'file:///etc/passwd' }));
  assert.throws(() => loadConfig({ ...base, REGISTRY_URL: 'http://u:p@registry:5000' }));
  assert.throws(() => loadConfig({ ...base, REGISTRY_URL: 'http://registry:5000/path' }));
  assert.throws(() => loadConfig({ ...base, PUBLIC_URL: 'https://x.example/app' }));
  assert.equal(loadConfig({ ...base, PUBLIC_URL: 'https://x.example' }).requireHttps, true);
});

test('Link header cursor hanya menerima nilai tervalidasi', () => {
  assert.equal(nextCursor('</v2/_catalog?last=team%2Fapp&n=100>; rel="next"', isRepoName), 'team/app');
  assert.equal(nextCursor('<http://evil/x?last=../../x>; rel="next"', isRepoName), null);
  assert.equal(nextCursor(null, isRepoName), null);
});
