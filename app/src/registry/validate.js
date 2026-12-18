/**
 * Validasi ketat identitas Registry. Semua nilai yang berasal dari klien HARUS
 * lolos fungsi-fungsi ini sebelum dipakai membentuk URL ke Registry (anti
 * SSRF / path traversal / injection).
 *
 * Aturan mengikuti distribution/reference:
 *  - repository : komponen [a-z0-9]+ dipisah ., _, __, atau -, dipisah "/" ; maks 255
 *  - tag        : [A-Za-z0-9_][A-Za-z0-9._-]{0,127}
 *  - digest     : sha256:<64 hex> | sha512:<128 hex>
 */
const COMPONENT = '[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*';
const REPO_RE = new RegExp(`^${COMPONENT}(?:/${COMPONENT})*$`);
const TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const DIGEST_RE = /^(?:sha256:[a-f0-9]{64}|sha512:[a-f0-9]{128})$/;

export const isRepoName = (v) => typeof v === 'string' && v.length <= 255 && REPO_RE.test(v);
export const isTag = (v) => typeof v === 'string' && TAG_RE.test(v);
export const isDigest = (v) => typeof v === 'string' && DIGEST_RE.test(v);
export const isReference = (v) => isTag(v) || isDigest(v);

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
    this.code = 'INVALID_INPUT';
  }
}

export function assertRepo(v) {
  if (!isRepoName(v)) throw new ValidationError('Nama repository tidak valid');
  return v;
}
export function assertTag(v) {
  if (!isTag(v)) throw new ValidationError('Tag tidak valid');
  return v;
}
export function assertDigest(v) {
  if (!isDigest(v)) throw new ValidationError('Digest tidak valid (harus sha256:<64 hex>)');
  return v;
}
export function assertReference(v) {
  if (!isReference(v)) throw new ValidationError('Reference tidak valid (tag atau digest)');
  return v;
}

/** Encode per segmen path; repo sudah divalidasi sehingga "/" hanya pemisah komponen. */
export function encodeRepoPath(repo) {
  return assertRepo(repo).split('/').map(encodeURIComponent).join('/');
}
