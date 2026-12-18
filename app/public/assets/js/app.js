import { api, setCsrf, setUnauthorizedHandler } from './lib/api.js';
import { clear, h, icon } from './lib/dom.js';
import { closeTopLayer, toast } from './lib/ui.js';
import { loginView } from './views/login.js';
import { repositoriesView } from './views/repositories.js';
import { repoView } from './views/repo.js';
import { auditView } from './views/audit.js';
import { gcView } from './views/gc.js';

const root = document.getElementById('app');
const state = { session: null, health: null, cleanup: null, healthTimer: null };

/* ------------------------------------------------------------------ tema */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('rui-theme', theme); } catch { /* storage dinonaktifkan */ }
}
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('rui-theme'); } catch { /* ignore */ }
  applyTheme(saved === 'light' ? 'light' : 'dark'); // default: dark
}
const toggleTheme = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

/* ---------------------------------------------------------------- router */
const REPO_PATH_RE = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;

function parseRoute() {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  if (hash === '/' || hash === '/repositories') return { name: 'repositories' };
  if (hash === '/audit') return { name: 'audit' };
  if (hash === '/gc') return { name: 'gc' };
  if (hash.startsWith('/repo/')) {
    const [pathPart, queryPart] = hash.slice('/repo/'.length).split('?');
    let name = '';
    try { name = decodeURIComponent(pathPart); } catch { /* invalid */ }
    if (name.length <= 255 && REPO_PATH_RE.test(name)) return { name: 'repo', repo: name, params: new URLSearchParams(queryPart || '') };
  }
  return { name: 'notfound' };
}

export const repoHref = (repo) => `#/repo/${repo.split('/').map(encodeURIComponent).join('/')}`;

/* ----------------------------------------------------------------- shell */
function healthPill() {
  const el = h('button', { class: 'pill', type: 'button', id: 'health-pill', title: 'Klik untuk memeriksa ulang', onclick: () => refreshHealth(true) });
  paintHealth(el);
  return el;
}

function paintHealth(el = document.getElementById('health-pill')) {
  if (!el) return;
  const s = state.health;
  const map = { online: ['ok', 'Registry online'], auth_failed: ['warn', 'Auth UI→registry gagal'], degraded: ['warn', 'Registry terdegradasi'], offline: ['danger', 'Registry offline'], unknown: ['', 'Memeriksa…'] };
  const [cls, label] = map[s?.status || 'unknown'];
  clear(el).append(h('span', { class: `dot ${cls}` }), h('span', null, label), s?.latencyMs != null ? h('span', { class: 'faint hide-sm' }, `${s.latencyMs} ms`) : null);
}

async function refreshHealth(force = false) {
  try {
    state.health = await api.health(force);
    paintHealth();
    if (force) toast(state.health.status === 'online' ? 'Registry online' : state.health.message, state.health.status === 'online' ? 'ok' : 'err');
    window.dispatchEvent(new CustomEvent('rui:health'));
  } catch (err) {
    if (err.status !== 401) paintHealth();
  }
}

function navLink(href, iconName, label, active) {
  return h('a', { href, 'aria-current': active ? 'page' : undefined }, icon(iconName), label);
}

function shell(route) {
  const isAdmin = state.session.user.role === 'admin';
  const shellEl = h('div', { class: 'shell' });
  const closeNav = () => shellEl.classList.remove('nav-open');
  const sidebar = h('aside', { class: 'sidebar', 'aria-label': 'Navigasi utama' },
    h('div', { class: 'brand' },
      h('div', { class: 'brand-mark' }, icon('layers', 'lg')),
      h('div', null, h('div', { class: 'brand-name' }, 'Registry'), h('div', { class: 'brand-sub mono truncate' }, state.session.registryHost))),
    h('nav', { class: 'nav', onclick: closeNav },
      h('div', { class: 'nav-label' }, 'Jelajah'),
      navLink('#/repositories', 'box', 'Repositories', route.name === 'repositories' || route.name === 'repo'),
      h('div', { class: 'nav-label' }, 'Operasional'),
      navLink('#/gc', 'recycle', 'Garbage Collection', route.name === 'gc'),
      isAdmin ? navLink('#/audit', 'list', 'Audit Log', route.name === 'audit') : null),
    h('div', { class: 'sidebar-foot' },
      h('div', { class: 'usercard' },
        h('div', { class: 'avatar' }, state.session.user.username.slice(0, 1)),
        h('div', { class: 'meta truncate' }, h('b', { class: 'truncate' }, state.session.user.username), h('span', null, state.session.user.role))),
      h('button', { class: 'btn', type: 'button', onclick: doLogout }, icon('logout'), 'Keluar')));

  const themeBtn = h('button', { class: 'btn ghost icon', type: 'button', 'aria-label': 'Ganti tema', title: 'Ganti tema' });
  const paintTheme = () => clear(themeBtn).append(icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'));
  themeBtn.addEventListener('click', () => { toggleTheme(); paintTheme(); });
  paintTheme();

  const content = h('div', { class: 'content', id: 'content', tabindex: '-1' });
  const main = h('div', { class: 'main' },
    h('header', { class: 'topbar' },
      h('button', { class: 'btn ghost icon menu-btn', type: 'button', 'aria-label': 'Menu', onclick: () => shellEl.classList.toggle('nav-open') }, icon('menu')),
      h('span', { class: 'spacer' }), healthPill(), themeBtn),
    h('main', null, content));
  shellEl.append(sidebar, main);
  return { shellEl, content };
}

/* ---------------------------------------------------------------- render */
async function render() {
  root.classList.remove('boot');
  state.cleanup?.();
  state.cleanup = null;
  closeTopLayer();
  if (!state.session?.authenticated) {
    clear(root).append(loginView({ onSuccess: async () => { await boot(); } }));
    return;
  }
  const route = parseRoute();
  if (route.name === 'audit' && state.session.user.role !== 'admin') { window.location.hash = '#/repositories'; return; }
  const { shellEl, content } = shell(route);
  clear(root).append(shellEl);
  document.title = `${{ repositories: 'Repositories', repo: route.repo, audit: 'Audit Log', gc: 'Garbage Collection', notfound: 'Tidak ditemukan' }[route.name]} · Registry`;
  const ctx = { session: state.session, getHealth: () => state.health, refreshHealth, repoHref };
  const views = { repositories: repositoriesView, repo: repoView, audit: auditView, gc: gcView };
  if (views[route.name]) {
    state.cleanup = views[route.name](content, ctx, route) || null;
  } else {
    content.append(h('div', { class: 'empty' }, h('h3', null, 'Halaman tidak ditemukan'), h('a', { href: '#/repositories' }, 'Kembali ke Repositories')));
  }
  window.scrollTo(0, 0);
}

async function doLogout() {
  try { await api.logout(); } catch { /* sesi mungkin sudah habis */ }
  state.session = null;
  setCsrf('');
  clearInterval(state.healthTimer);
  await render();
}

async function boot() {
  try {
    state.session = await api.session();
  } catch (err) {
    state.session = { authenticated: false };
    if (err.status === 426 || err.status === 421) {
      root.classList.remove('boot');
      clear(root).append(h('div', { class: 'login' }, h('div', { class: 'card card-pad login-card' }, h('h1', null, 'Akses ditolak'), h('p', { class: 'dim' }, err.message))));
      return;
    }
  }
  if (state.session.authenticated) {
    setCsrf(state.session.csrfToken);
    await refreshHealth(false);
    clearInterval(state.healthTimer);
    state.healthTimer = setInterval(() => refreshHealth(false), 30_000);
  }
  await render();
}

setUnauthorizedHandler(() => {
  if (!state.session?.authenticated) return;
  state.session = { authenticated: false };
  setCsrf('');
  clearInterval(state.healthTimer);
  render().then(() => toast('Sesi berakhir, silakan login kembali', 'err'));
});

window.addEventListener('hashchange', () => { if (state.session?.authenticated) render(); });
initTheme();
boot();
