import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

const N = 1 << 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 128 * 1024 * 1024;

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/** Format: scrypt$N$r$p$salt$hash (base64url) */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${b64u(salt)}$${b64u(key)}`;
}

export function parseHash(encoded) {
  const parts = String(encoded).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [, n, r, p, salt, hash] = parts;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  if (![params.N, params.r, params.p].every(Number.isInteger)) return null;
  // batas wajar agar file users tidak bisa dipakai untuk DoS memori
  if (params.N < 1024 || params.N > 1 << 20 || (params.N & (params.N - 1)) !== 0) return null;
  if (params.r < 1 || params.r > 32 || params.p < 1 || params.p > 16) return null;
  try {
    return { params, salt: Buffer.from(salt, 'base64url'), hash: Buffer.from(hash, 'base64url') };
  } catch {
    return null;
  }
}

export async function verifyPassword(password, encoded) {
  const parsed = parseHash(encoded);
  if (!parsed || parsed.hash.length === 0) return false;
  const key = await scrypt(password.normalize('NFKC'), parsed.salt, parsed.hash.length, {
    ...parsed.params,
    maxmem: MAXMEM,
  });
  return key.length === parsed.hash.length && crypto.timingSafeEqual(key, parsed.hash);
}

let dummyHash;
/** Dipakai untuk menyamakan waktu respons saat username tidak ada. */
export async function verifyDummy(password) {
  dummyHash ??= await hashPassword(crypto.randomBytes(12).toString('hex'));
  await verifyPassword(password, dummyHash);
  return false;
}
