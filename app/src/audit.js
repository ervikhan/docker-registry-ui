import fs from 'node:fs';
import path from 'node:path';

const FILE = 'audit.log';
const SCAN_CAP = 5000;

const clean = (v, max = 300) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : v ?? null;

/**
 * Audit log append-only (JSON Lines) di DATA_DIR/audit.log + salinan ke stdout.
 * Rotasi berdasarkan ukuran. File dibuat dengan mode 0600.
 */
export function createAuditLog({ dir, maxBytes, keepFiles, logger }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, FILE);
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    /* belum ada */
  }
  let chain = Promise.resolve();

  function rotate() {
    for (let i = keepFiles - 1; i >= 1; i--) {
      const from = `${file}.${i}`;
      const to = `${file}.${i + 1}`;
      if (!fs.existsSync(from)) continue;
      if (i + 1 > keepFiles) fs.rmSync(from, { force: true });
      else fs.renameSync(from, to);
    }
    if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
    // buang yang melebihi keepFiles
    const extra = `${file}.${keepFiles + 1}`;
    if (fs.existsSync(extra)) fs.rmSync(extra, { force: true });
    size = 0;
  }

  /** status: success | failure | denied */
  function record(entry) {
    const rec = {
      ts: new Date().toISOString(),
      user: clean(entry.user, 64) || '-',
      role: clean(entry.role, 16) || '-',
      action: clean(entry.action, 64),
      target: clean(entry.target, 400) || '-',
      status: clean(entry.status, 16) || 'success',
      ip: clean(entry.ip, 64) || '-',
      detail: clean(entry.detail, 400) || undefined,
      requestId: clean(entry.requestId, 64) || undefined,
    };
    const line = `${JSON.stringify(rec)}\n`;
    logger?.info('audit', rec);
    chain = chain
      .then(async () => {
        if (size + line.length > maxBytes) rotate();
        await fs.promises.appendFile(file, line, { mode: 0o600 });
        size += line.length;
      })
      .catch((err) => logger?.error('audit write failed', { error: err.message }));
    return chain;
  }

  async function readLines(f) {
    try {
      return (await fs.promises.readFile(f, 'utf8')).split('\n');
    } catch {
      return [];
    }
  }

  async function query({ user, action, status, q, from, to, page = 1, pageSize = 50 }) {
    const needle = q ? q.toLowerCase() : '';
    const fromMs = from ? Date.parse(from) : null;
    const toMs = to ? Date.parse(to) : null;
    const matches = [];
    const files = [file, ...Array.from({ length: keepFiles }, (_, i) => `${file}.${i + 1}`)];
    outer: for (const f of files) {
      const lines = await readLines(f);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        let rec;
        try {
          rec = JSON.parse(lines[i]);
        } catch {
          continue;
        }
        if (user && rec.user !== user) continue;
        if (action && !String(rec.action).startsWith(action)) continue;
        if (status && rec.status !== status) continue;
        const t = Date.parse(rec.ts);
        if (fromMs && t < fromMs) continue;
        if (toMs && t > toMs) continue;
        if (needle && !`${rec.target} ${rec.user} ${rec.ip} ${rec.detail ?? ''}`.toLowerCase().includes(needle)) continue;
        matches.push(rec);
        if (matches.length >= SCAN_CAP) break outer;
      }
    }
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    const p = Math.min(Math.max(1, page), pages);
    return {
      total: matches.length,
      capped: matches.length >= SCAN_CAP,
      page: p,
      pages,
      pageSize,
      items: matches.slice((p - 1) * pageSize, p * pageSize),
    };
  }

  return { record, query, flush: () => chain };
}
