import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUserStore } from './auth/users.js';
import { createSessionStore } from './auth/sessions.js';
import { RateLimiter } from './auth/ratelimit.js';
import { createAuditLog } from './audit.js';
import { createRegistryClient, RegistryError } from './registry/client.js';
import { createRegistryService } from './registry/service.js';
import { createHealthMonitor } from './registry/health.js';
import { ValidationError, assertDigest, assertRepo, assertTag, isDigest, isReference } from './registry/validate.js';
import { HttpError, enumParam, newRequestId, parseCookies, readJsonBody, requireString, sendError, sendJson, serializeCookie } from './http/helpers.js';
import { buildTrust, resolveClient } from './http/ip.js';
import { applySecurityHeaders, assertHost, assertHttps, assertSameOrigin } from './http/security.js';
import { loadStatic } from './http/static.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const REGISTRY_TIMEOUT_CODES = new Set(['REGISTRY_TIMEOUT', 'REGISTRY_UNREACHABLE']);

export function createApp({ config, logger, deps = {} }) {
  const trust = buildTrust(config.trustProxy);
  const users = deps.users ?? createUserStore(config.usersFile);
  const sessions = createSessionStore({ secret: config.sessionSecret, ttlMs: config.sessionTtlMs, idleMs: config.sessionIdleMs });
  const audit = deps.audit ?? createAuditLog({ dir: config.dataDir, maxBytes: config.auditMaxBytes, keepFiles: config.auditKeepFiles, logger });
  const client = deps.registryClient ?? createRegistryClient(config);
  const service = deps.service ?? createRegistryService({ client, config });
  const health = deps.health ?? createHealthMonitor({ client, intervalMs: config.healthIntervalMs, logger });
  const statics = loadStatic(PUBLIC_DIR);

  const apiLimiter = new RateLimiter({ limit: config.apiRateLimit, windowMs: 60_000 });
  const mutateLimiter = new RateLimiter({ limit: 30, windowMs: 60_000 });
  const loginAttemptLimiter = new RateLimiter({ limit: 20, windowMs: 60_000 });
  const loginFailIp = new RateLimiter({ limit: config.loginMaxFailuresPerIp, windowMs: config.loginLockMinutes * 60_000 });
  const loginFailUser = new RateLimiter({ limit: config.loginMaxFailuresPerUser, windowMs: config.loginLockMinutes * 60_000 });
  const limiters = [apiLimiter, mutateLimiter, loginAttemptLimiter, loginFailIp, loginFailUser];

  const cookieName = (secure) => (secure ? '__Host-rui_session' : 'rui_session');
  const useSecureCookie = (client_) => (config.cookieSecure === 'true' ? true : config.cookieSecure === 'false' ? false : client_.proto === 'https');

  function ctxAuth(ctx) {
    const cookies = parseCookies(ctx.req.headers.cookie);
    const raw = cookies['__Host-rui_session'] ?? cookies.rui_session;
    ctx.session = sessions.resolve(raw);
    return ctx.session;
  }

  function requireAuth(ctx, role) {
    if (!ctx.session) throw new HttpError(401, 'UNAUTHENTICATED', 'Silakan login terlebih dahulu');
    if (role && ctx.session.role !== role) throw new HttpError(403, 'FORBIDDEN', 'Hak akses tidak mencukupi');
  }

  function requireCsrf(ctx) {
    if (!sessions.verifyCsrf(ctx.session, ctx.req.headers['x-csrf-token'])) {
      throw new HttpError(403, 'BAD_CSRF', 'Token CSRF tidak valid; muat ulang halaman');
    }
  }

  function limit(limiter, key, message = 'Terlalu banyak permintaan') {
    const r = limiter.hit(key);
    if (!r.allowed) throw new HttpError(429, 'RATE_LIMITED', message, { retryAfter: r.retryAfterSec });
  }

  const auditCtx = (ctx) => ({ user: ctx.session?.username, role: ctx.session?.role, ip: ctx.client.ip, requestId: ctx.id });

  // ------------------------------------------------------------ route handlers
  const routes = {
    'GET /api/session': async (ctx) => {
      const base = { authenticated: false, registryHost: config.registryPublicHost };
      if (!ctx.session) return [200, base];
      return [
        200,
        {
          ...base,
          authenticated: true,
          user: { username: ctx.session.username, role: ctx.session.role },
          csrfToken: sessions.csrfToken(ctx.session),
          allowDelete: config.allowDelete && ctx.session.role === 'admin',
          registryServiceName: config.registryServiceName,
          idleMinutes: Math.round(config.sessionIdleMs / 60_000),
        },
      ];
    },

    'POST /api/login': async (ctx) => {
      limit(loginAttemptLimiter, ctx.client.ip, 'Terlalu banyak percobaan login');
      const body = await readJsonBody(ctx.req);
      const username = requireString(body, 'username', { max: 64 });
      const password = requireString(body, 'password', { max: 256 });
      const userKey = username.toLowerCase();

      for (const [lim, key] of [[loginFailIp, ctx.client.ip], [loginFailUser, userKey]]) {
        const b = lim.isBlocked(key);
        if (b.blocked) {
          await audit.record({ ...auditCtx(ctx), user: username, action: 'auth.login', target: 'ui', status: 'denied', detail: 'locked' });
          throw new HttpError(429, 'LOCKED', 'Terlalu banyak percobaan gagal. Coba lagi nanti.', { retryAfter: b.retryAfterSec });
        }
      }

      const user = await users.authenticate(username, password);
      if (!user) {
        loginFailIp.hit(ctx.client.ip);
        loginFailUser.hit(userKey);
        await audit.record({ ...auditCtx(ctx), user: username, action: 'auth.login', target: 'ui', status: 'failure' });
        throw new HttpError(401, 'BAD_CREDENTIALS', 'Username atau password salah');
      }
      loginFailIp.reset(ctx.client.ip);
      loginFailUser.reset(userKey);

      const secure = useSecureCookie(ctx.client);
      const { cookieValue, session, maxAgeMs } = sessions.create({ ...user, ip: ctx.client.ip });
      await audit.record({ user: user.username, role: user.role, ip: ctx.client.ip, requestId: ctx.id, action: 'auth.login', target: 'ui', status: 'success' });
      return [
        200,
        { ok: true, user: { username: user.username, role: user.role }, csrfToken: sessions.csrfToken(session) },
        { 'set-cookie': serializeCookie(cookieName(secure), cookieValue, { maxAgeSec: Math.floor(maxAgeMs / 1000), secure }) },
      ];
    },

    'POST /api/logout': async (ctx) => {
      requireAuth(ctx);
      requireCsrf(ctx);
      sessions.destroy(ctx.session);
      await audit.record({ ...auditCtx(ctx), action: 'auth.logout', target: 'ui', status: 'success' });
      const secure = useSecureCookie(ctx.client);
      return [200, { ok: true }, { 'set-cookie': serializeCookie(cookieName(secure), '', { maxAgeSec: 0, secure }) }];
    },

    'GET /api/health': async (ctx) => {
      requireAuth(ctx);
      const force = ctx.url.searchParams.get('refresh') === '1';
      const state = force ? await health.check() : health.state;
      return [200, { ...state, deleteAllowedByUi: config.allowDelete, registryHost: config.registryPublicHost }];
    },

    'GET /api/repositories': async (ctx) => {
      requireAuth(ctx);
      const p = ctx.url.searchParams;
      return [
        200,
        await service.listRepositories({
          q: (p.get('q') || '').slice(0, 128),
          order: enumParam(p.get('order'), ['asc', 'desc'], 'asc'),
          page: p.get('page'),
          pageSize: p.get('pageSize'),
        }),
      ];
    },

    'GET /api/tags': async (ctx) => {
      requireAuth(ctx);
      const p = ctx.url.searchParams;
      const repo = assertRepo(p.get('repo'));
      return [
        200,
        await service.listTags(repo, {
          q: (p.get('q') || '').slice(0, 128),
          sort: enumParam(p.get('sort'), ['name', 'created', 'size'], 'created'),
          order: enumParam(p.get('order'), ['asc', 'desc'], 'desc'),
          page: p.get('page'),
          pageSize: p.get('pageSize'),
        }),
      ];
    },

    'GET /api/tag': async (ctx) => {
      requireAuth(ctx);
      const p = ctx.url.searchParams;
      const repo = assertRepo(p.get('repo'));
      const reference = p.get('reference');
      if (!isReference(reference)) throw new ValidationError('Reference tidak valid');
      const detail = await service.tagDetail(repo, reference);
      let sameDigestTags = null;
      if (detail.digest) {
        const r = await service.tagsForDigest(repo, detail.digest);
        sameDigestTags = r;
      }
      return [200, { ...detail, sameDigestTags }];
    },

    'POST /api/tags/delete': async (ctx) => {
      requireAuth(ctx, 'admin');
      requireCsrf(ctx);
      limit(mutateLimiter, ctx.session.username);
      const body = await readJsonBody(ctx.req);
      const repo = assertRepo(requireString(body, 'repo', { max: 255 }));
      const tag = assertTag(requireString(body, 'tag', { max: 128 }));
      const confirm = requireString(body, 'confirm', { max: 400 });
      const target = `${repo}:${tag}`;
      if (!config.allowDelete) throw new HttpError(403, 'DELETE_DISABLED_UI', 'Penghapusan dinonaktifkan (ALLOW_DELETE=false)');
      if (confirm !== target) throw new HttpError(400, 'CONFIRM_MISMATCH', `Konfirmasi harus persis "${target}"`);
      try {
        await service.deleteTag(repo, tag);
      } catch (err) {
        await audit.record({ ...auditCtx(ctx), action: 'tag.delete', target, status: 'failure', detail: err.code || err.message });
        throw err;
      }
      await audit.record({ ...auditCtx(ctx), action: 'tag.delete', target, status: 'success' });
      return [200, { ok: true, deleted: target }];
    },

    'POST /api/manifests/delete': async (ctx) => {
      requireAuth(ctx, 'admin');
      requireCsrf(ctx);
      limit(mutateLimiter, ctx.session.username);
      const body = await readJsonBody(ctx.req);
      const repo = assertRepo(requireString(body, 'repo', { max: 255 }));
      const digest = assertDigest(requireString(body, 'digest', { max: 200 }));
      const confirm = requireString(body, 'confirm', { max: 400 });
      const short = digest.slice(0, 'sha256:'.length + 12);
      const target = `${repo}@${digest}`;
      if (!config.allowDelete) throw new HttpError(403, 'DELETE_DISABLED_UI', 'Penghapusan dinonaktifkan (ALLOW_DELETE=false)');
      if (confirm !== `${repo}@${short}`) throw new HttpError(400, 'CONFIRM_MISMATCH', `Konfirmasi harus persis "${repo}@${short}"`);
      let affected = [];
      try {
        affected = (await service.tagsForDigest(repo, digest)).tags;
        await service.deleteManifest(repo, digest);
      } catch (err) {
        await audit.record({ ...auditCtx(ctx), action: 'manifest.delete', target, status: 'failure', detail: err.code || err.message });
        throw err;
      }
      await audit.record({ ...auditCtx(ctx), action: 'manifest.delete', target, status: 'success', detail: affected.length ? `tags: ${affected.join(',')}` : undefined });
      return [200, { ok: true, deleted: target, affectedTags: affected }];
    },

    'GET /api/audit': async (ctx) => {
      requireAuth(ctx, 'admin');
      const p = ctx.url.searchParams;
      return [
        200,
        await audit.query({
          user: (p.get('user') || '').slice(0, 64) || undefined,
          action: (p.get('action') || '').slice(0, 64) || undefined,
          status: enumParam(p.get('status'), ['success', 'failure', 'denied'], undefined),
          q: (p.get('q') || '').slice(0, 128) || undefined,
          from: (p.get('from') || '').slice(0, 40) || undefined,
          to: (p.get('to') || '').slice(0, 40) || undefined,
          page: Number.parseInt(p.get('page'), 10) || 1,
          pageSize: Math.min(200, Math.max(10, Number.parseInt(p.get('pageSize'), 10) || 50)),
        }),
      ];
    },
  };

  // ------------------------------------------------------------ dispatcher
  function mapError(err) {
    if (err instanceof HttpError) return { status: err.status, code: err.code, message: err.message, headers: err.extra.retryAfter ? { 'retry-after': String(err.extra.retryAfter) } : {} };
    if (err instanceof ValidationError) return { status: 400, code: err.code, message: err.message, headers: {} };
    if (err instanceof RegistryError) return { status: err.status, code: err.code, message: err.message, headers: {}, log: err.status >= 500 };
    return { status: 500, code: 'INTERNAL', message: 'Terjadi kesalahan internal', headers: {}, log: true, original: err };
  }

  async function handler(req, res) {
    const id = newRequestId();
    const started = performance.now();
    const client = resolveClient(req, trust);
    const ctx = { req, res, id, client, session: null, url: null };
    res.setHeader('x-request-id', id);
    applySecurityHeaders(res);

    let status = 500;
    res.on('finish', () => {
      status = res.statusCode;
      if (ctx.url?.pathname !== '/healthz') {
        logger.info('request', { id, method: req.method, path: ctx.url?.pathname, status, ms: Math.round(performance.now() - started), ip: client.ip, user: ctx.session?.username });
      }
    });

    try {
      let url;
      try {
        url = new URL(req.url, 'http://internal.invalid');
      } catch {
        throw new HttpError(400, 'BAD_URL', 'URL tidak valid');
      }
      ctx.url = url;
      const pathname = url.pathname;

      if (pathname === '/healthz') {
        return sendJson(res, 200, { ok: true });
      }

      assertHttps(config, client);
      assertHost(config, client);

      if (!pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan', { });
        if (statics.serve(req, res, pathname)) return;
        throw new HttpError(404, 'NOT_FOUND', 'Halaman tidak ditemukan');
      }

      limit(apiLimiter, client.ip);
      assertSameOrigin(req, config, client);
      ctxAuth(ctx);

      const route = routes[`${req.method} ${pathname}`];
      if (!route) {
        const known = Object.keys(routes).some((k) => k.endsWith(` ${pathname}`));
        throw new HttpError(known ? 405 : 404, known ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND', known ? 'Metode tidak diizinkan' : 'Endpoint tidak ditemukan');
      }
      const [code, payload, headers] = await route(ctx);
      return sendJson(res, code, payload, headers);
    } catch (err) {
      const m = mapError(err);
      if (m.log) logger.error('request failed', { id, path: ctx.url?.pathname, code: m.code, error: err.message, stack: m.original?.stack });
      if (res.headersSent) return res.destroy();
      if (req.method !== 'HEAD' && !req.complete) res.setHeader('connection', 'close');
      return sendError(res, m.status, m.code, m.message, id, m.headers);
    }
  }

  const server = http.createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 30_000, headersTimeout: 15_000, keepAliveTimeout: 65_000 }, handler);
  server.maxRequestsPerSocket = 1000;

  return {
    server,
    health,
    users,
    sessions,
    audit,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          health.start?.();
          resolve(server.address());
        });
      });
    },
    async stop() {
      health.stop?.();
      sessions.close();
      for (const l of limiters) l.close();
      server.closeIdleConnections?.();
      await new Promise((r) => server.close(r));
      await audit.flush?.();
    },
  };
}
