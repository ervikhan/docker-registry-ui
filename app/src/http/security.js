import { HttpError } from './helpers.js';

/**
 * Header keamanan untuk SEMUA respons aplikasi. Sengaja TIDAK menyertakan HSTS:
 * HSTS ditetapkan di Nginx (satu sumber) agar tidak terjadi header ganda/bentrok.
 * CSP ketat: tanpa inline script/style, tanpa sumber eksternal.
 */
export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=(), clipboard-write=(self)',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-permitted-cross-domain-policies': 'none',
});

export function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Origin yang dianggap "sendiri": PUBLIC_URL bila diset, jika tidak dari host/proto hasil trust-proxy. */
export function expectedOrigin(config, client) {
  return config.publicUrl ? config.publicUrl.origin : `${client.proto}://${client.host}`;
}

/**
 * Pertahanan CSRF lapis pertama (selain SameSite=Strict & token CSRF):
 * metode mutasi harus berasal dari origin yang sama.
 */
export function assertSameOrigin(req, config, client) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.origin;
  if (origin) {
    if (origin !== expectedOrigin(config, client)) throw new HttpError(403, 'BAD_ORIGIN', 'Origin permintaan tidak diizinkan');
    return;
  }
  if (req.headers['sec-fetch-site'] === 'same-origin') return;
  throw new HttpError(403, 'BAD_ORIGIN', 'Origin permintaan tidak dapat diverifikasi');
}

/** Tolak Host yang tidak sesuai PUBLIC_URL (anti host-header poisoning). */
export function assertHost(config, client) {
  if (!config.publicUrl) return;
  if (client.host.toLowerCase() !== config.publicUrl.host.toLowerCase()) {
    throw new HttpError(421, 'MISDIRECTED', 'Host tidak dikenali');
  }
}

export function assertHttps(config, client) {
  if (config.requireHttps && client.proto !== 'https') {
    throw new HttpError(426, 'HTTPS_REQUIRED', 'Akses harus melalui HTTPS (periksa X-Forwarded-Proto dari Nginx dan TRUST_PROXY)');
  }
}
