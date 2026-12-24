import { api } from './api.js';
import { esc } from './util.js';
import { renderSpec } from './spec-view.js';
import { renderMap } from './map-view.js';
import { openSettings } from './settings-view.js';
import { LOGO } from './logo.js';

export const appState = {
  status: null,
  venues: null,
  pendingVisit: null,
};

const TABS = [
  { id: 'spec', label: 'Spec', ico: '✦' },
  { id: 'map', label: 'Карта', ico: '🗺' },
];

const root = document.getElementById('app');

export async function loadStatus() {
  appState.status = await api('/api/status');
  return appState.status;
}
export async function loadVenues(force) {
  if (!appState.venues || force) appState.venues = await api('/api/venues');
  return appState.venues;
}
export function invalidate() { appState.venues = null; appState.status = null; }

function currentTab() {
  const h = location.hash.replace(/^#\/?/, '').split(/[?&]/)[0];
  return TABS.some((t) => t.id === h) ? h : 'spec';
}

export function go(tab, extra) {
  location.hash = '#/' + tab + (extra || '');
}

export function statusPill(st) {
  const d = st && st.drive;
  if (!d) return '';
  if (d.configured && !d.error && d.source === 'drive') return '<span class="badge green" title="Заметки обновляются автоматически">● Obsidian подключён</span>';
  if (d.configured) return '<span class="badge red" title="Ошибка синхронизации">● Obsidian: ошибка</span>';
  return '<span class="badge gold" title="Данные хранятся только в памяти сервера">● Демо — Obsidian не подключён</span>';
}

export async function refreshPill() {
  try {
    const st = await loadStatus();
    const el = document.getElementById('topStatus');
    if (el) el.innerHTML = statusPill(st);
  } catch { /* ignore */ }
}

let cleanup = null;

async function renderShell() {
  const tab = currentTab();
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  root.innerHTML = '<div class="shell">' +
    '<header class="app-header"><div class="header-inner">' +
    '<div class="brand">' + LOGO + '<div><span class="name">AMBIK</span><span class="sub">Spectrum · Field Assistant</span></div></div>' +
    '<nav class="top-nav">' + TABS.map((t) => '<button data-tab="' + t.id + '" class="' + (t.id === tab ? 'active' : '') + '">' + t.label + '</button>').join('') + '</nav>' +
    '<div class="header-right"><div id="topStatus" class="status-pill"></div><button class="icon-btn" id="hdrSettings" title="Статус и синхронизация" aria-label="Статус и синхронизация">⚙</button></div>' +
    '</div></header>' +
    '<main class="container" id="view"><div class="boot">Загрузка…</div></main>' +
    '<nav class="bottom-nav">' + TABS.map((t) => '<button data-tab="' + t.id + '" class="' + (t.id === tab ? 'active' : '') + '"><span class="ico">' + t.ico + '</span>' + t.label + '</button>').join('') + '</nav>' +
    '</div>';
  root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
  root.querySelector('#hdrSettings').addEventListener('click', () => openSettings(() => { invalidate(); renderShell(); }));
  refreshPill();
  const view = document.getElementById('view');
  try {
    if (tab === 'map') cleanup = await renderMap(view);
    else cleanup = await renderSpec(view);
  } catch (e) {
    if (e.status !== 401) view.innerHTML = '<div class="err">' + esc(e.message) + '</div>';
  }
}

function loginScreen(info) {
  const notConfigured = !info.configured;
  root.innerHTML = '<div class="login"><form class="card" id="loginForm">' +
    '<div class="logo-ring"><div>' + LOGO + '</div></div><div style="text-align:center;margin-bottom:14px"><div class="name" style="font-weight:800;letter-spacing:2px;font-size:20px">AMBIK</div><div class="muted small">Spectrum · Field Assistant</div></div>' +
    (notConfigured
      ? '<div class="warn">Вход не настроен. Задайте переменные окружения <b>APP_USER</b> и <b>APP_PASS</b> (на Render: Environment) и перезапустите сервис.</div>'
      : '<label class="f"><span>Логин</span><input type="text" name="user" autocomplete="username" required></label>' +
        '<label class="f"><span>Пароль</span><input type="password" name="pass" autocomplete="current-password" required></label>' +
        '<button class="btn primary" style="width:100%" type="submit">Войти</button><div id="loginErr"></div>') +
    '</form></div>';
  const f = document.getElementById('loginForm');
  if (!notConfigured) f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(f);
    try {
      await api('/api/auth/login', { body: { user: fd.get('user'), pass: fd.get('pass') } });
      invalidate();
      renderShell();
    } catch (err) {
      document.getElementById('loginErr').innerHTML = '<div class="err">' + esc(err.message) + '</div>';
    }
  });
}

async function boot() {
  try {
    const info = await api('/api/auth/status');
    if (!info.authenticated) return loginScreen(info);
    if (/^#plan=/.test(location.hash)) { history.replaceState(null, '', location.pathname + location.hash); }
    renderShell();
  } catch (e) {
    root.innerHTML = '<div class="boot">Сервер недоступен: ' + esc(e.message) + '</div>';
  }
}

window.addEventListener('hashchange', () => {
  if (/^#plan=/.test(location.hash)) { location.hash = '#/map'; return; }
  if (root.querySelector('.shell')) renderShell();
});
window.addEventListener('sos:unauthorized', async () => {
  const info = await api('/api/auth/status').catch(() => ({ configured: true }));
  loginScreen(info);
});
window.addEventListener('sos:logout', () => boot());
window.addEventListener('sos:saved', () => refreshPill());

boot();
