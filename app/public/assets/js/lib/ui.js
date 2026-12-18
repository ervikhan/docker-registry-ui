import { append, clear, h, icon } from './dom.js';

export function toast(message, kind = 'ok') {
  const root = document.getElementById('toasts');
  const el = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, icon(kind === 'ok' ? 'check' : 'alert'), h('div', null, message));
  root.append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3200);
}

export async function copyText(text, label = 'Disalin ke clipboard') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { value: text, readOnly: true });
    ta.className = 'sr-only';
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { toast('Gagal menyalin', 'err'); ta.remove(); return false; }
    ta.remove();
  }
  toast(label);
  return true;
}

/** Blok perintah dengan tombol salin satu-klik. `text` adalah yang disalin (tanpa prompt). */
export function commandBlock(title, text) {
  const btn = h('button', { class: 'btn sm', type: 'button', 'aria-label': `Salin perintah ${title}` }, icon('copy'), 'Salin');
  const box = h('div', { class: 'cmd' },
    h('div', { class: 'cmd-head' }, icon('terminal'), h('span', null, title), btn),
    h('pre', null, ...text.split('\n').map((line, i, arr) => [h('span', { class: 'prompt' }, '$ '), line, i < arr.length - 1 ? '\n' : ''])),
  );
  btn.addEventListener('click', async () => {
    if (await copyText(text)) {
      box.classList.add('copied');
      setTimeout(() => box.classList.remove('copied'), 1200);
    }
  });
  return box;
}

export function digestChip(digest, full = false) {
  if (!digest) return h('span', { class: 'faint' }, '—');
  const label = full ? digest : digest.slice(0, 19);
  return h('button', { class: 'digest', type: 'button', title: `${digest} — klik untuk menyalin`, onclick: () => copyText(digest, 'Digest disalin') }, label, icon('copy'));
}

export function pagination(data, onPage, unit = 'item') {
  const prev = h('button', { class: 'btn sm', type: 'button', disabled: data.page <= 1, onclick: () => onPage(data.page - 1), 'aria-label': 'Halaman sebelumnya' }, icon('chevL'));
  const next = h('button', { class: 'btn sm', type: 'button', disabled: data.page >= data.pages, onclick: () => onPage(data.page + 1), 'aria-label': 'Halaman berikutnya' }, icon('chevR'));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  return h('div', { class: 'pagination' },
    h('span', null, `${from}–${to} dari ${data.total} ${unit}`),
    h('div', { class: 'pages' }, prev, h('span', null, `Hal. ${data.page} / ${data.pages}`), next),
  );
}

export function emptyState(iconName, title, text) {
  return h('div', { class: 'empty' }, h('div', { class: 'ico' }, icon(iconName, 'lg')), h('h3', null, title), h('p', null, text));
}

export function skeletons(n = 6, cls = 'block') {
  return Array.from({ length: n }, () => h('div', { class: `skeleton ${cls}` }));
}

export function errorNotice(err, retry) {
  return h('div', { class: 'notice danger', role: 'alert' }, icon('alert'),
    h('div', { class: 'body' }, h('b', null, 'Gagal memuat data. '), err.message, err.requestId ? h('span', { class: 'faint' }, ` (ref: ${err.requestId})`) : null,
      retry ? h('div', null, h('button', { class: 'btn sm', type: 'button', onclick: retry }, icon('refresh'), 'Coba lagi')) : null));
}

let trap = null;
function focusables(root) {
  return [...root.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), summary, [tabindex]:not([tabindex="-1"])')];
}

/** Dialog/drawer dengan focus-trap, Esc untuk menutup, dan pengembalian fokus. */
export function openLayer({ title, body, footer, variant = 'modal', onClose }) {
  const previous = document.activeElement;
  const closeBtn = h('button', { class: 'btn ghost icon sm', type: 'button', 'aria-label': 'Tutup' }, icon('x'));
  const panel = h('div', { class: variant === 'drawer' ? 'drawer' : 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'panel-head' }, h('h2', { class: 'truncate' }, title), h('span', { class: 'spacer' }), closeBtn),
    h('div', { class: 'panel-body' }, body),
    footer ? h('div', { class: 'panel-foot' }, footer) : null,
  );
  const overlay = h('div', { class: variant === 'drawer' ? 'overlay' : 'overlay center' }, panel);
  const root = document.getElementById('app');
  root.setAttribute('inert', '');
  document.body.append(overlay);
  document.body.classList.add('modal-open');

  function close() {
    overlay.remove();
    root.removeAttribute('inert');
    document.removeEventListener('keydown', onKey, true);
    if (trap === close) trap = null;
    previous?.focus?.();
    onClose?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = focusables(panel);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  closeBtn.addEventListener('click', close);
  trap = close;
  (focusables(panel).find((x) => x !== closeBtn) || closeBtn).focus();
  return { close, panel, setBody: (...n) => append(clear(panel.querySelector('.panel-body')), n) };
}

export const closeTopLayer = () => trap?.();
