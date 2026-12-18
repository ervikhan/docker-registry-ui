import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

/**
 * Seluruh aset publik dimuat ke memori saat start dan dilayani dari peta
 * path->berkas. Tidak ada akses filesystem per-request => tidak ada path traversal.
 */
export function loadStatic(rootDir) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && !entry.name.startsWith('.')) {
        const rel = `/${path.relative(rootDir, full).split(path.sep).join('/')}`;
        const body = fs.readFileSync(full);
        const type = TYPES[path.extname(entry.name).toLowerCase()];
        if (!type) continue;
        files.set(rel, {
          body,
          type,
          etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
        });
      }
    }
  };
  walk(rootDir);
  if (!files.has('/index.html')) throw new Error(`index.html tidak ditemukan di ${rootDir}`);

  return {
    size: files.size,
    serve(req, res, pathname) {
      let key = pathname === '/' ? '/index.html' : pathname;
      let file = files.get(key);
      if (!file) return false;
      const headers = {
        'content-type': file.type,
        'content-length': file.body.length,
        etag: file.etag,
        'cache-control': key === '/index.html' ? 'no-cache' : 'public, max-age=300, must-revalidate',
      };
      if (req.headers['if-none-match'] === file.etag) {
        res.writeHead(304, { etag: file.etag, 'cache-control': headers['cache-control'] });
        res.end();
        return true;
      }
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : file.body);
      return true;
    },
  };
}
