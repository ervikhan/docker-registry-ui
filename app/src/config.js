import fs from 'node:fs';

const TRUE = new Set(['1', 'true', 'yes', 'on']);
const FALSE = new Set(['0', 'false', 'no', 'off']);

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const v = String(value).toLowerCase();
  if (TRUE.has(v)) return true;
  if (FALSE.has(v)) return false;
  throw new Error(`Nilai boolean tidak valid: ${value}`);
}

function int(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} harus bilangan bulat ${min}..${max} (diterima: ${raw})`);
  }
  return n;
}

/**
 * Membaca rahasia dari NAME_FILE (Docker secret) lebih dulu, lalu NAME.
 * Nilai tidak pernah dicatat ke log.
 */
export function readSecret(env, name, { required = false, minLength = 0 } = {}) {
  const file = env[`${name}_FILE`];
  let value;
  if (file) {
    try {
      value = fs.readFileSync(file, 'utf8').replace(/[\r\n]+$/, '');
    } catch (err) {
      throw new Error(`Tidak dapat membaca ${name}_FILE (${file}): ${err.code || err.message}`);
    }
  } else {
    value = env[name];
  }
  if (!value) {
    if (required) throw new Error(`${name} atau ${name}_FILE wajib diisi`);
    return '';
  }
  if (value.length < minLength) throw new Error(`${name} minimal ${minLength} karakter`);
  return value;
}

function parseRegistryUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`REGISTRY_URL tidak valid: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('REGISTRY_URL harus http:// atau https://');
  }
  if (url.username || url.password) {
    throw new Error('REGISTRY_URL tidak boleh berisi kredensial; gunakan REGISTRY_USERNAME/REGISTRY_PASSWORD_FILE');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('REGISTRY_URL hanya boleh berisi origin (tanpa path/query)');
  }
  return url;
}

function parsePublicUrl(raw) {
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`PUBLIC_URL tidak valid: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('PUBLIC_URL harus http(s)');
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username) {
    throw new Error('PUBLIC_URL hanya boleh berisi origin, mis. https://registry-ui.example.com');
  }
  return url;
}

export function loadConfig(env = process.env) {
  const registryUrl = parseRegistryUrl(env.REGISTRY_URL || 'http://registry:5000');
  const publicUrl = parsePublicUrl(env.PUBLIC_URL);

  const publicHost = env.REGISTRY_PUBLIC_HOST || 'localhost:5000';
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(publicHost)) {
    throw new Error('REGISTRY_PUBLIC_HOST harus berformat host[:port]');
  }

  const cookieSecureRaw = (env.COOKIE_SECURE || 'auto').toLowerCase();
  if (!['auto', 'true', 'false'].includes(cookieSecureRaw)) {
    throw new Error('COOKIE_SECURE harus auto|true|false');
  }

  const requireHttps = bool(env.REQUIRE_HTTPS, publicUrl?.protocol === 'https:');

  return Object.freeze({
    host: env.HOST || '0.0.0.0',
    port: int(env, 'PORT', 8080, 0, 65535),
    registryUrl,
    registryUser: env.REGISTRY_USERNAME || '',
    registryPassword: readSecret(env, 'REGISTRY_PASSWORD'),
    registryPublicHost: publicHost,
    registryServiceName: env.REGISTRY_SERVICE_NAME || 'registry',
    allowDelete: bool(env.ALLOW_DELETE, true),
    registryTimeoutMs: int(env, 'REGISTRY_TIMEOUT_MS', 15000, 1000, 120000),
    publicUrl,
    requireHttps,
    cookieSecure: cookieSecureRaw,
    sessionSecret: readSecret(env, 'SESSION_SECRET', { required: true, minLength: 32 }),
    sessionTtlMs: int(env, 'SESSION_TTL_MINUTES', 480, 5, 10080) * 60_000,
    sessionIdleMs: int(env, 'SESSION_IDLE_MINUTES', 30, 1, 1440) * 60_000,
    usersFile: env.UI_USERS_FILE || '/run/secrets/ui_users',
    trustProxy: env.TRUST_PROXY ?? 'loopback,172.16.0.0/12',
    dataDir: env.DATA_DIR || '/data',
    auditMaxBytes: int(env, 'AUDIT_MAX_BYTES', 10 * 1024 * 1024, 1024, 1024 ** 3),
    auditKeepFiles: int(env, 'AUDIT_KEEP_FILES', 5, 1, 50),
    apiRateLimit: int(env, 'API_RATE_LIMIT', 300, 10, 100000),
    loginMaxFailuresPerIp: int(env, 'LOGIN_MAX_FAILURES_PER_IP', 10, 1, 1000),
    loginMaxFailuresPerUser: int(env, 'LOGIN_MAX_FAILURES_PER_USER', 5, 1, 1000),
    loginLockMinutes: int(env, 'LOGIN_LOCK_MINUTES', 15, 1, 1440),
    healthIntervalMs: int(env, 'HEALTH_INTERVAL_SECONDS', 30, 5, 3600) * 1000,
    maxRepos: int(env, 'MAX_REPOS', 10000, 10, 200000),
    tagEnrichMax: int(env, 'TAG_ENRICH_MAX', 300, 10, 5000),
    cacheTtlMs: int(env, 'CACHE_TTL_SECONDS', 15, 0, 3600) * 1000,
    logLevel: env.LOG_LEVEL || 'info',
  });
}
