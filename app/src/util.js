/** Menjalankan fn pada setiap item dengan batas konkurensi; error per-item menjadi null. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i], i);
      } catch {
        results[i] = null;
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/** Cache TTL kecil dengan batas jumlah entri; menyimpan promise agar permintaan paralel digabung. */
export class TtlCache {
  constructor({ ttlMs, max = 500, now = Date.now }) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    this.map = new Map();
  }

  async get(key, loader) {
    const t = this.now();
    const hit = this.map.get(key);
    if (hit && hit.expires > t) return hit.value;
    const value = loader();
    if (this.ttlMs > 0) {
      this.map.set(key, { value, expires: t + this.ttlMs });
      if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
      value.catch(() => {
        if (this.map.get(key)?.value === value) this.map.delete(key);
      });
    }
    return value;
  }

  delete(key) {
    this.map.delete(key);
  }

  deletePrefix(prefix) {
    for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k);
  }

  clear() {
    this.map.clear();
  }
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const naturalCompare = (a, b) => collator.compare(a, b);

export function clampInt(raw, fallback, min, max) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function truncate(value, max) {
  const s = typeof value === 'string' ? value : String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
