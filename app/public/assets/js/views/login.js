import { api } from '../lib/api.js';
import { h, icon } from '../lib/dom.js';

export function loginView({ onSuccess }) {
  const err = h('div', { class: 'err-text', role: 'alert' });
  const user = h('input', { class: 'input', id: 'u', name: 'username', autocomplete: 'username', required: true, maxLength: 64, autocapitalize: 'none', spellcheck: false });
  const pass = h('input', { class: 'input', id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxLength: 256 });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Masuk');
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Username'), user),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Password'), pass),
    err, btn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!user.value || !pass.value) { err.textContent = 'Username dan password wajib diisi'; return; }
    btn.disabled = true;
    btn.textContent = 'Memeriksa…';
    try {
      await api.login(user.value, pass.value);
      pass.value = '';
      await onSuccess();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = 'Masuk';
      pass.value = '';
      pass.focus();
    }
  });

  const wrap = h('div', { class: 'login' },
    h('div', { class: 'card login-card' },
      h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, icon('layers', 'lg')), h('div', null, h('div', { class: 'brand-name' }, 'Private Registry'), h('div', { class: 'brand-sub' }, 'Docker Distribution 3.x'))),
      h('h1', null, 'Masuk'),
      h('p', { class: 'dim', }, 'Gunakan akun pengelola registry Anda.'),
      h('div', { class: 'stack' }, h('span'), form)));
  queueMicrotask(() => user.focus());
  return wrap;
}
