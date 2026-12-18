import fs from 'node:fs';
import { parseHash, verifyPassword, verifyDummy } from './passwords.js';

export const ROLES = Object.freeze(['admin', 'viewer']);
const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;

/**
 * File users: satu baris per pengguna -> username:role:hash   ('#' = komentar)
 * Dibuat dengan: node src/tools/hash-password.js <username> <role>
 * File dibaca ulang otomatis bila mtime berubah (tanpa restart).
 */
export function parseUsers(text) {
  const users = new Map();
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const first = trimmed.indexOf(':');
    const second = trimmed.indexOf(':', first + 1);
    if (first < 1 || second < 0) throw new Error(`users file baris ${idx + 1}: format harus username:role:hash`);
    const username = trimmed.slice(0, first);
    const role = trimmed.slice(first + 1, second);
    const hash = trimmed.slice(second + 1);
    if (!USERNAME_RE.test(username)) throw new Error(`users file baris ${idx + 1}: username tidak valid`);
    if (!ROLES.includes(role)) throw new Error(`users file baris ${idx + 1}: role harus ${ROLES.join('|')}`);
    if (!parseHash(hash)) throw new Error(`users file baris ${idx + 1}: hash tidak valid`);
    if (users.has(username)) throw new Error(`users file baris ${idx + 1}: username duplikat`);
    users.set(username, { username, role, hash });
  });
  if (users.size === 0) throw new Error('users file tidak berisi pengguna');
  return users;
}

export function createUserStore(file) {
  let users = new Map();
  let mtimeMs = -1;

  function refresh() {
    const stat = fs.statSync(file);
    if (stat.mtimeMs === mtimeMs) return;
    users = parseUsers(fs.readFileSync(file, 'utf8'));
    mtimeMs = stat.mtimeMs;
  }

  refresh(); // gagal cepat saat start bila file salah

  return {
    get size() {
      return users.size;
    },
    /** @returns {Promise<{username:string, role:string}|null>} */
    async authenticate(username, password) {
      try {
        refresh();
      } catch {
        /* pertahankan daftar sebelumnya bila file sedang diganti */
      }
      const user = users.get(username);
      if (!user) {
        await verifyDummy(password);
        return null;
      }
      const ok = await verifyPassword(password, user.hash);
      return ok ? { username: user.username, role: user.role } : null;
    },
  };
}
