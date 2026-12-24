import { api } from './api.js';
import { esc, toast, sheet, fmtDateTime, download } from './util.js';
import { loadStatus, invalidate } from './app.js';

export async function openSettings(onChange) {
  let st;
  try { st = await loadStatus(); } catch (e) { return toast(e.message, 'err'); }
  const d = st.drive, ai = st.ai;
  const connected = d.configured && !d.error && d.notesSource === 'drive';
  const statusText = connected ? 'Обновлено в Obsidian' + (d.lastSync ? ' · ' + fmtDateTime(d.lastSync) : '')
    : d.configured ? 'Obsidian: ошибка синхронизации' : 'Демо — Obsidian не подключён';
  const statusCls = connected ? 'green' : d.configured ? 'red' : 'gold';
  sheet('<h2 style="margin-top:0">Статус и синхронизация</h2>' +
    '<div class="card" style="box-shadow:none"><div class="row between"><h3 style="margin:0">Obsidian</h3><span class="badge ' + statusCls + '">● ' + esc(statusText) + '</span></div>' +
    '<div class="small muted" style="margin-top:6px">Записи из Spec и Карты автоматически сохраняются в заметки Obsidian' + (connected ? '.' : ' (сейчас — только в памяти сервера, пропадут при перезапуске).') + '</div>' +
    (d.error ? '<div class="err small">Не удалось синхронизировать. Проверьте настройки подключения.</div>' : '') +
    '<div class="small" style="margin-top:6px">Заведений на карте: <b>' + d.venuesCount + '</b></div>' +
    '<div class="row" style="margin-top:8px"><button class="btn primary sm" id="syncNow">Синхронизировать</button></div><div id="syncMsg"></div></div>' +
    '<div class="card" style="box-shadow:none"><div class="row between"><h3 style="margin:0">ИИ</h3>' + (ai.configured ? '<span class="badge green">' + esc(ai.provider) + '</span>' : '<span class="badge gold">не подключён</span>') + '</div>' +
    (ai.model ? '<div class="small muted">Модель: ' + esc(ai.model) + '</div>' : '<div class="small muted">Без ИИ работает простой разбор и ручной ввод.</div>') +
    '<div class="row" style="margin-top:8px"><button class="btn sm" id="testAi">Проверить ИИ</button></div><div id="aiMsg"></div></div>' +
    (!d.configured ? '<details class="card" style="box-shadow:none"><summary>Данные (демо / импорт)</summary><div class="small muted" style="margin-top:6px">Пока Obsidian не подключён, можно загрузить свои данные для просмотра. Они хранятся в памяти сервера.</div>' +
      '<div class="row" style="margin-top:8px"><label class="btn sm">Импорт venues.json<input type="file" id="impVenues" accept=".json,application/json" hidden></label>' +
      '<button class="btn sm" id="expVenues">Экспорт venues.json</button>' +
      '<label class="btn sm">Импорт заметок .md<input type="file" id="impNotes" accept=".md,text/markdown" multiple hidden></label>' +
      '<label class="btn sm">Импорт .zip<input type="file" id="impZip" accept=".zip,application/zip" hidden></label></div><div id="dataMsg"></div></details>'
      : '<div class="row" style="margin-bottom:12px"><button class="btn sm" id="expVenues">Экспорт venues.json</button></div>') +
    '<details class="card" style="box-shadow:none"><summary>Настройка (переменные окружения)</summary><div class="small muted" style="margin-top:6px">Показано только, задана переменная или нет.</div>' +
    '<table class="tbl" style="margin-top:6px">' + Object.entries(st.env).map(([k, v]) => '<tr><td><code>' + esc(k) + '</code></td><td>' + (v ? '<span class="badge green">задана</span>' : '<span class="badge">нет</span>') + '</td></tr>').join('') + '</table></details>' +
    '<div class="row between"><span class="small muted">AMBIK v' + esc(st.version) + '</span><button class="btn sm danger" id="logout">Выйти</button></div>',
  (el, close) => {
    el.querySelector('#syncNow').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const r = await api('/api/drive/sync', { body: {} });
        invalidate();
        if (r.skipped) el.querySelector('#syncMsg').innerHTML = '<div class="warn small">Obsidian не подключён — демо-режим.</div>';
        else { toast(r.ok ? 'Синхронизировано' : 'Синхронизация с ошибками', r.ok ? '' : 'err'); close(); openSettings(onChange); }
        if (onChange) onChange();
      } catch (err) { toast(err.message, 'err'); }
      e.target.disabled = false;
    });
    el.querySelector('#testAi').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const msg = el.querySelector('#aiMsg');
      msg.innerHTML = '<div class="small muted">Проверяю…</div>';
      try {
        const r = await api('/api/ai/test', { body: {} });
        msg.innerHTML = r.ok ? '<div class="ok small">✓ ' + esc(r.provider) + ' · ' + esc(r.model) + ' · ' + r.latencyMs + ' мс</div>' : '<div class="err small">' + esc(r.error) + '</div>';
      } catch (err) { msg.innerHTML = '<div class="err small">' + esc(err.message) + '</div>'; }
      e.target.disabled = false;
    });
    const dataMsg = el.querySelector('#dataMsg');
    const impV = el.querySelector('#impVenues');
    if (impV) impV.addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const doc = JSON.parse(await f.text()); const r = await api('/api/import/venues', { body: { doc } }); invalidate(); dataMsg.innerHTML = '<div class="ok small">Импортировано заведений: ' + r.venues.length + '</div>'; if (onChange) onChange(); }
      catch (err) { dataMsg.innerHTML = '<div class="err small">' + esc(err.message) + '</div>'; }
    });
    el.querySelector('#expVenues').addEventListener('click', async () => {
      try { const r = await api('/api/venues'); download('venues.json', JSON.stringify(r.doc, null, 2)); } catch (err) { toast(err.message, 'err'); }
    });
    const impN = el.querySelector('#impNotes');
    if (impN) impN.addEventListener('change', async (e) => {
      const files = [...e.target.files]; if (!files.length) return;
      try {
        const payload = await Promise.all(files.map(async (f) => ({ path: f.webkitRelativePath || f.name, content: await f.text() })));
        const r = await api('/api/import/notes', { body: { files: payload } });
        invalidate(); dataMsg.innerHTML = '<div class="ok small">Импортировано заметок: ' + r.imported + '</div>';
      } catch (err) { dataMsg.innerHTML = '<div class="err small">' + esc(err.message) + '</div>'; }
    });
    const impZ = el.querySelector('#impZip');
    if (impZ) impZ.addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await api('/api/import/notes', { raw: await f.arrayBuffer(), contentType: 'application/zip' }); invalidate(); dataMsg.innerHTML = '<div class="ok small">Импортировано заметок: ' + r.imported + '</div>'; }
      catch (err) { dataMsg.innerHTML = '<div class="err small">' + esc(err.message) + '</div>'; }
    });
    el.querySelector('#logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { body: {} }).catch(() => {});
      close();
      invalidate();
      window.dispatchEvent(new CustomEvent('sos:logout'));
    });
  });
}
