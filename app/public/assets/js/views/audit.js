import { api } from '../lib/api.js';
import { absTime } from '../lib/format.js';
import { clear, debounce, h, icon } from '../lib/dom.js';
import { emptyState, errorNotice, pagination, skeletons } from '../lib/ui.js';

const ACTIONS = [['', 'Semua aksi'], ['auth', 'Autentikasi'], ['auth.login', 'Login'], ['auth.logout', 'Logout'], ['tag.delete', 'Hapus tag'], ['manifest.delete', 'Hapus manifest']];
const STATUSES = [['', 'Semua status'], ['success', 'Berhasil'], ['failure', 'Gagal'], ['denied', 'Ditolak']];

export function auditView(content) {
  const q = { q: '', action: '', status: '', user: '', page: 1, pageSize: 50 };
  let ctrl = null;
  const listEl = h('div', { class: 'card' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Cari target / IP / user…', 'aria-label': 'Cari audit', maxLength: 128 });
  const user = h('input', { class: 'input', placeholder: 'User', 'aria-label': 'Filter user', maxLength: 64 });
  const action = h('select', { class: 'select', 'aria-label': 'Aksi' }, ...ACTIONS.map(([v, l]) => h('option', { value: v }, l)));
  const status = h('select', { class: 'select', 'aria-label': 'Status' }, ...STATUSES.map(([v, l]) => h('option', { value: v }, l)));

  content.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Audit Log'), h('p', null, 'Riwayat login dan aksi penghapusan (user, waktu, aksi, target, IP, status).')), h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: () => load() }, icon('refresh'), 'Muat ulang')),
    h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), user, action, status),
    listEl);

  const badge = (s) => h('span', { class: `badge ${s === 'success' ? 'ok' : s === 'failure' ? 'danger' : 'warn'}` }, s);

  async function load() {
    ctrl?.abort();
    ctrl = new AbortController();
    clear(listEl).append(h('div', { class: 'card-pad stack sm' }, ...skeletons(6, '')));
    try {
      const data = await api.audit(q, ctrl.signal);
      clear(listEl);
      if (!data.items.length) { listEl.append(emptyState('list', 'Belum ada catatan', 'Tidak ada entri audit yang cocok dengan filter.')); return; }
      listEl.append(
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ['Waktu', 'User', 'Aksi', 'Target', 'Status', 'IP'].map((t) => h('th', null, t)))),
          h('tbody', null, ...data.items.map((r) => h('tr', null,
            h('td', { class: 'mono', title: r.requestId ? `req ${r.requestId}` : '' }, absTime(r.ts)),
            h('td', null, r.user, ' ', h('span', { class: 'faint' }, r.role !== '-' ? `(${r.role})` : '')),
            h('td', null, h('span', { class: 'badge accent mono' }, r.action)),
            h('td', { class: 'mono' }, r.target, r.detail ? h('div', { class: 'faint' }, r.detail) : null),
            h('td', null, badge(r.status)),
            h('td', { class: 'mono' }, r.ip)))))),
        pagination(data, (p) => { q.page = p; load(); }, data.capped ? 'entri (dibatasi 5000 terbaru)' : 'entri'));
    } catch (err) {
      if (err.name === 'AbortError') return;
      clear(listEl).append(h('div', { class: 'card-pad' }, errorNotice(err, load)));
    }
  }
  const reload = debounce(() => { q.page = 1; load(); }, 250);
  search.addEventListener('input', () => { q.q = search.value.trim(); reload(); });
  user.addEventListener('input', () => { q.user = user.value.trim(); reload(); });
  action.addEventListener('change', () => { q.action = action.value; reload(); });
  status.addEventListener('change', () => { q.status = status.value; reload(); });
  load();
  return () => ctrl?.abort();
}
