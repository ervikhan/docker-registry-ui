import crypto from 'node:crypto';

const MAX_SESSIONS = 2000;

/**
 * Sesi server-side (in-memory). Cookie = <id>.<HMAC(id)>; token CSRF diturunkan
 * dari HMAC(secret, "csrf:" + id) sehingga tidak perlu disimpan terpisah.
 * Sesi hilang saat container restart (pengguna cukup login ulang).
 */
export function createSessionStore({ secret, ttlMs, idleMs, now = Date.now }) {
  const sessions = new Map();
  const key = Buffer.from(secret);

  const hmac = (data) => crypto.createHmac('sha256', key).update(data).digest('base64url');
  const safeEqual = (a, b) => {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  };

  function sweep() {
    const t = now();
    for (const [id, s] of sessions) {
      if (t - s.createdAt > ttlMs || t - s.lastSeen > idleMs) sessions.delete(id);
    }
  }
  const timer = setInterval(sweep, 60_000);
  timer.unref();

  return {
    create({ username, role, ip }) {
      if (sessions.size >= MAX_SESSIONS) sweep();
      if (sessions.size >= MAX_SESSIONS) {
        const oldest = sessions.keys().next().value; // Map menjaga urutan sisip
        sessions.delete(oldest);
      }
      const id = crypto.randomBytes(32).toString('base64url');
      const t = now();
      sessions.set(id, { id, username, role, ip, createdAt: t, lastSeen: t });
      return { cookieValue: `${id}.${hmac(id)}`, session: sessions.get(id), maxAgeMs: ttlMs };
    },

    /** @returns {object|null} sesi valid (sekaligus memperbarui lastSeen) */
    resolve(cookieValue) {
      if (typeof cookieValue !== 'string' || cookieValue.length > 200) return null;
      const dot = cookieValue.indexOf('.');
      if (dot < 1) return null;
      const id = cookieValue.slice(0, dot);
      const sig = cookieValue.slice(dot + 1);
      if (!safeEqual(sig, hmac(id))) return null;
      const s = sessions.get(id);
      if (!s) return null;
      const t = now();
      if (t - s.createdAt > ttlMs || t - s.lastSeen > idleMs) {
        sessions.delete(id);
        return null;
      }
      s.lastSeen = t;
      return s;
    },

    csrfToken(session) {
      return hmac(`csrf:${session.id}`);
    },

    verifyCsrf(session, token) {
      return typeof token === 'string' && token.length < 100 && safeEqual(token, hmac(`csrf:${session.id}`));
    },

    destroy(session) {
      if (session) sessions.delete(session.id);
    },

    get size() {
      return sessions.size;
    },

    close() {
      clearInterval(timer);
    },
  };
}
