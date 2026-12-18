/**
 * Rate limiter jendela-tetap (fixed window) in-memory.
 * Kunci dibatasi jumlahnya agar tidak bisa dipakai menghabiskan memori.
 */
export class RateLimiter {
  constructor({ limit, windowMs, maxKeys = 50_000, now = Date.now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.now = now;
    this.hits = new Map();
    this.timer = setInterval(() => this.sweep(), Math.min(windowMs, 60_000));
    this.timer.unref();
  }

  sweep() {
    const t = this.now();
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }

  entry(key) {
    const t = this.now();
    let e = this.hits.get(key);
    if (!e || e.resetAt <= t) {
      if (!e && this.hits.size >= this.maxKeys) {
        this.sweep();
        if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
      }
      e = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, e);
    }
    return e;
  }

  /** Catat satu hit. */
  hit(key) {
    const e = this.entry(key);
    e.count++;
    return this.state(e);
  }

  /** Lihat status tanpa mencatat. */
  peek(key) {
    const e = this.hits.get(key);
    if (!e || e.resetAt <= this.now()) return { allowed: true, remaining: this.limit, retryAfterSec: 0 };
    return this.state(e, 0);
  }

  state(e) {
    const retryAfterSec = Math.max(1, Math.ceil((e.resetAt - this.now()) / 1000));
    return {
      allowed: e.count <= this.limit,
      remaining: Math.max(0, this.limit - e.count),
      retryAfterSec,
    };
  }

  /** Untuk limiter "gagal-login": terblokir bila sudah >= limit kegagalan. */
  isBlocked(key) {
    const e = this.hits.get(key);
    if (!e || e.resetAt <= this.now()) return { blocked: false, retryAfterSec: 0 };
    return {
      blocked: e.count >= this.limit,
      retryAfterSec: Math.max(1, Math.ceil((e.resetAt - this.now()) / 1000)),
    };
  }

  reset(key) {
    this.hits.delete(key);
  }

  close() {
    clearInterval(this.timer);
  }
}
