import { api } from '../lib/api.js';
import { clear, debounce, h, icon } from '../lib/dom.js';
import { commandBlock, emptyState, errorNotice, pagination, skeletons } from '../lib/ui.js';

export function repositoriesView(content, ctx) {
  const q = { q: '', order: 'asc', page: 1, pageSize: 24 };
  let ctrl = null;
  let lastData = null;

  const statsEl = h('div', { class: 'stats' });
  const listEl = h('div');
  const searchInput = h('input', { class: 'input', type: 'search', placeholder: 'Cari repository…', 'aria-label': 'Cari repository', maxLength: 128, autocomplete: 'off' });
  const orderSel = h('select', { class: 'select', 'aria-label': 'Urutan' },
    h('option', { value: 'asc' }, 'Nama A → Z'), h('option', { value: 'desc' }, 'Nama Z → A'));
  const sizeSel = h('select', { class: 'select', 'aria-label': 'Jumlah per halaman' },
    ...[12, 24, 48, 96].map((n) => h('option', { value: n, selected: n === q.pageSize }, `${n} / hal.`)));
  const host = ctx.session.registryHost;

  content.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Repositories'), h('p', null, 'Telusuri image yang tersimpan di registry privat Anda.'))),
    statsEl,
    h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), searchInput), h('span', { class: 'spacer' }), orderSel, sizeSel),
    listEl,
    h('div', { class: 'stack sm' }, h('h3', null, 'Mulai cepat'),
      commandBlock('Login & push image', `docker login ${host}\ndocker tag my-app:latest ${host}/team/my-app:1.0.0\ndocker push ${host}/team/my-app:1.0.0`)));

  const stat = (label, value, hint, cls = '') => h('div', { class: 'card stat' }, h('div', { class: 'label' }, label), h('div', { class: `value ${cls}` }, value), h('div', { class: 'hint truncate' }, hint));

  function paintStats() {
    const hl = ctx.getHealth();
    const statusText = { online: 'Online', offline: 'Offline', degraded: 'Terdegradasi', auth_failed: 'Auth gagal', unknown: '…' }[hl?.status || 'unknown'];
    const statusCls = { online: 'ok', offline: 'danger', degraded: 'warn', auth_failed: 'warn' }[hl?.status] || '';
    const del = hl?.deleteEnabled;
    clear(statsEl).append(
      stat('Repositories', lastData ? String(lastData.totalRepositories) : '…', lastData?.truncated ? 'Daftar dipotong (MAX_REPOS)' : 'Total di katalog'),
      stat('Status registry', statusText, hl?.latencyMs != null ? `Latensi ${hl.latencyMs} ms` : hl?.message || '', statusCls),
      stat('API', hl?.apiVersion || '—', 'Docker-Distribution-Api-Version'),
      stat('Penghapusan', del === true ? 'Aktif' : del === false ? 'Nonaktif' : 'Tidak diketahui', del === false ? 'Set REGISTRY_STORAGE_DELETE_ENABLED=true' : 'Delete API registry', del === false ? 'warn' : ''));
  }

  async function load() {
    ctrl?.abort();
    ctrl = new AbortController();
    clear(listEl).append(h('div', { class: 'repo-grid' }, ...skeletons(6)));
    try {
      const data = await api.repositories(q, ctrl.signal);
      lastData = data;
      paintStats();
      clear(listEl);
      if (data.items.length === 0) {
        listEl.append(h('div', { class: 'card' }, q.q
          ? emptyState('search', 'Tidak ada hasil', `Tidak ada repository yang cocok dengan “${q.q}”.`)
          : emptyState('box', 'Registry masih kosong', 'Push image pertama Anda — lihat contoh perintah di bawah.')));
        return;
      }
      listEl.append(
        h('div', { class: 'repo-grid' }, ...data.items.map((r) => {
          const slash = r.name.lastIndexOf('/');
          return h('a', { class: 'card repo-card', href: ctx.repoHref(r.name) },
            h('div', { class: 'repo-ico' }, icon('box', 'lg')),
            h('div', { class: 'body' },
              h('div', { class: 'name truncate', title: r.name }, slash >= 0 ? h('span', { class: 'ns' }, r.name.slice(0, slash + 1)) : null, r.name.slice(slash + 1)),
              h('div', { class: 'sub' }, r.tagCount == null ? 'Tag tidak dapat dimuat' : `${r.tagCount} tag`)),
            icon('chevR'));
        })),
        h('div', { class: 'card' }, pagination(data, (p) => { q.page = p; load(); }, 'repository')));
    } catch (err) {
      if (err.name === 'AbortError') return;
      clear(listEl).append(errorNotice(err, load));
    }
  }

  searchInput.addEventListener('input', debounce(() => { q.q = searchInput.value.trim(); q.page = 1; load(); }, 250));
  orderSel.addEventListener('change', () => { q.order = orderSel.value; q.page = 1; load(); });
  sizeSel.addEventListener('change', () => { q.pageSize = Number(sizeSel.value); q.page = 1; load(); });
  window.addEventListener('rui:health', paintStats);
  paintStats();
  load();
  return () => { ctrl?.abort(); window.removeEventListener('rui:health', paintStats); };
}
