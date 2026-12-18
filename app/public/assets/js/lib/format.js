export function bytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export function relTime(iso) {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  const f = new Intl.RelativeTimeFormat('id', { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 60) return f.format(-s, 'second');
  if (abs < 3600) return f.format(-Math.round(s / 60), 'minute');
  if (abs < 86400) return f.format(-Math.round(s / 3600), 'hour');
  if (abs < 86400 * 30) return f.format(-Math.round(s / 86400), 'day');
  if (abs < 86400 * 365) return f.format(-Math.round(s / (86400 * 30)), 'month');
  return f.format(-Math.round(s / (86400 * 365)), 'year');
}

export function absTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'medium' });
}

export const shortDigest = (d) => (d ? `${d.slice(0, 7 + 12)}` : '—');

export function platformLabel(p) {
  if (!p) return '';
  return `${p.os}/${p.architecture}${p.variant ? `/${p.variant}` : ''}`;
}

export function mediaTypeLabel(mt) {
  const map = {
    'application/vnd.oci.image.index.v1+json': 'OCI Index',
    'application/vnd.oci.image.manifest.v1+json': 'OCI Manifest',
    'application/vnd.docker.distribution.manifest.list.v2+json': 'Docker Manifest List',
    'application/vnd.docker.distribution.manifest.v2+json': 'Docker Manifest v2',
  };
  return map[mt] || mt || 'unknown';
}
