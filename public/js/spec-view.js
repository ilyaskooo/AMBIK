import { api } from './api.js';
import { esc, toast, splitList } from './util.js';
import { appState, loadVenues, invalidate } from './app.js';

const TEMPLATES = {
  'Новый визит': 'Заведение: \nДата: \nРайон / адрес: \nКонтакт: \nКто был: ЛПР, КМ\nПонравилось: \nНе понравилось: \nОставил на ознакомление: \nВозражение: \nСледующий шаг: ',
  'Повторный визит': 'Повторный визит: \nДата: \nКто был: \nПонравилось: \nОставил на ознакомление: \nДоговорённость: ',
  'Продажа': 'Продажа: \nДата: \nЧто купили (вкусы): \nОбъём: \nКонтакт: ',
  'Открытая смена': 'Открытая смена: \nДата: \nВремя: \nЧто нужно взять: \nКонтакт: ',
};

const ls = {
  get chat() { try { return JSON.parse(localStorage.getItem('sos-chat') || '[]'); } catch { return []; } },
  set chat(v) { try { localStorage.setItem('sos-chat', JSON.stringify(v.slice(-30))); } catch {} },
};

function joinList(a) { return (a || []).join(', '); }

function previewCard(r, venues) {
  const opts = '<option value="">— новое заведение —</option>' + venues.map((v) => '<option value="' + esc(v.id) + '"' + (v.id === r.matchedVenueId ? ' selected' : '') + '>' + esc(v.name) + (v.status === 'planned' ? ' (в плане)' : '') + '</option>').join('');
  return '<div class="card" id="previewCard"><div class="row between"><h2>Разбор отчёта</h2>' + (r.isRepeat ? '<span class="badge gold">повторный визит</span>' : '<span class="badge green">новый визит</span>') + '</div>' +
    (r.missingFields && r.missingFields.length ? '<div class="warn">Не хватает: ' + esc(r.missingFields.join(', ')) + '</div>' : '') +
    '<div class="grid2">' +
    '<label class="f"><span>Заведение</span><input type="text" data-k="name" value="' + esc(r.name) + '"></label>' +
    '<label class="f"><span>Совпадение с картой (повтор)</span><select data-k="matchedVenueId">' + opts + '</select></label>' +
    '<label class="f"><span>Дата</span><input type="date" data-k="date" value="' + esc(/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : '') + '"></label>' +
    '<label class="f"><span>Район</span><input type="text" data-k="area" value="' + esc(r.area) + '"></label>' +
    '<label class="f"><span>Адрес</span><input type="text" data-k="address" value="' + esc(r.address) + '"></label>' +
    '<label class="f"><span>Контакт</span><input type="text" data-k="phone" value="' + esc(r.phone) + '" placeholder="+994 XX XXX XX XX"></label>' +
    '<label class="f"><span>Кто был</span><input type="text" data-k="whoWasThere" value="' + esc(r.whoWasThere) + '" placeholder="1 ЛПР, 2 КМ"></label>' +
    '<label class="f"><span>Команда Pika</span><input type="text" data-k="team" value="' + esc(r.team) + '"></label>' +
    '<label class="f"><span>Широта (lat)</span><input type="text" data-k="lat" value="' + esc(r.lat ?? '') + '"></label>' +
    '<label class="f"><span>Долгота (lon)</span><input type="text" data-k="lon" value="' + esc(r.lon ?? '') + '"></label>' +
    '<label class="f"><span>Ссылка Google Maps</span><input type="text" data-k="mapsUrl" value="' + esc(r.mapsUrl) + '"></label>' +
    '<label class="f"><span>Точность точки</span><select data-k="confidence"><option value="approximate"' + (r.confidence !== 'exact' ? ' selected' : '') + '>прибл.</option><option value="exact"' + (r.confidence === 'exact' ? ' selected' : '') + '>точно (GPS / ссылка)</option></select></label>' +
    '</div>' +
    '<label class="f"><span>Понравилось (через запятую)</span><input type="text" data-k="tastedLiked" data-list value="' + esc(joinList(r.tastedLiked)) + '"></label>' +
    '<label class="f"><span>Не понравилось</span><input type="text" data-k="tastedDisliked" data-list value="' + esc(joinList(r.tastedDisliked)) + '"></label>' +
    '<label class="f"><span>Оставлено на ознакомление (образцы, не оценка)</span><input type="text" data-k="leftToTry" data-list value="' + esc(joinList(r.leftToTry)) + '"></label>' +
    '<div class="grid2">' +
    '<label class="f"><span>Детали продажи</span><input type="text" data-k="saleDetails" value="' + esc(r.saleDetails) + '"></label>' +
    '<label class="f"><span>Возражение</span><input type="text" data-k="objection" value="' + esc(r.objection) + '"></label>' +
    '</div>' +
    '<label class="f"><span>Новые задачи (через «;»)</span><input type="text" data-k="tasks" data-semi value="' + esc((r.tasks || []).join('; ')) + '"></label>' +
    '<div class="grid2"><label class="f"><span>Дата задачи (если есть)</span><input type="date" data-k="taskDate" value="' + esc(/^\d{4}-\d{2}-\d{2}$/.test(r.taskDate || '') ? r.taskDate : '') + '"></label>' +
    '<label class="f"><span>Закрытые задачи (через «;», уйдут в «решённые»)</span><input type="text" data-k="closedTasks" data-semi value="' + esc((r.closedTasks || []).join('; ')) + '"></label></div>' +
    '<div class="row" style="gap:14px;margin:6px 0 10px">' +
    '<label><input type="checkbox" data-k="isRepeat"' + (r.isRepeat ? ' checked' : '') + '> Повторный визит</label>' +
    '<label><input type="checkbox" data-k="isPika"' + (r.isPika ? ' checked' : '') + '> Pika</label>' +
    '<label><input type="checkbox" data-k="sale"' + (r.sale ? ' checked' : '') + '> Продажа</label>' +
    '<label><input type="checkbox" data-k="planned"' + (r.planned ? ' checked' : '') + '> Только в план</label>' +
    '</div>' +
    '<div class="row"><button class="btn primary" id="btnPreview">Предпросмотр изменений</button><button class="btn ghost" id="btnClearReport">Очистить</button></div>' +
    '</div>';
}

function readCard(card, base) {
  const r = { ...base };
  card.querySelectorAll('[data-k]').forEach((el) => {
    const k = el.dataset.k;
    if (el.type === 'checkbox') r[k] = el.checked;
    else if (el.dataset.list !== undefined) r[k] = splitList(el.value);
    else if (el.dataset.semi !== undefined) r[k] = el.value.split(';').map((s) => s.trim()).filter(Boolean);
    else r[k] = el.value;
  });
  return r;
}

const ACTION_RU = { new: 'новое заведение на карте', repeat: 'повторный визит — добавится к существующему заведению', 'planned-visited': 'запланированное заведение станет посещённым', duplicate: 'такой визит уже есть — карта не изменится', planned: 'добавлено в план' };

function diffHtml(e) {
  if (e.diff && e.diff.length) {
    return '<div class="diff">' + e.diff.map((d) => d.t === 'add' ? '<span class="add">+ ' + esc(d.line) + '</span>' : d.t === 'del' ? '<span class="del">- ' + esc(d.line) + '</span>' : d.t === 'gap' ? '<span class="muted">  …</span>' : '<span>  ' + esc(d.line) + '</span>').join('') + '</div>';
  }
  const lines = [];
  for (const l of e.removedLines || []) lines.push('<span class="del">- ' + esc(l) + '</span>');
  for (const l of e.addedLines || []) lines.push('<span class="add">+ ' + esc(l) + '</span>');
  return '<div class="diff">' + (lines.join('') || '<span class="muted">без изменений</span>') + '</div>';
}

const NOTE_LABEL = (p) => String(p || '').split('/').pop().replace(/\.md$/i, '');
export async function renderSpec(view) {
  const v = await loadVenues();
  const venues = v.venues || [];
  const st = appState.status || {};
  let report = null;
  let preview = null;
  const pending = appState.pendingVisit;
  appState.pendingVisit = null;

  view.innerHTML =
    '<div class="card"><div class="row between"><h2>Отчёт о визите</h2>' + (st.ai && st.ai.configured ? '<span class="badge green">ИИ: ' + esc(st.ai.provider) + ' · ' + esc(st.ai.model) + '</span>' : '<span class="badge gold">ИИ не подключён — простой разбор</span>') + '</div>' +
    '<div class="chips" id="tpl" style="margin-bottom:8px">' + Object.keys(TEMPLATES).map((k) => '<button class="chip" data-tpl="' + esc(k) + '">' + esc(k) + '</button>').join('') + '</div>' +
    '<textarea id="reportText" placeholder="Напишите отчёт свободным текстом: заведение, дата, кто был, что понравилось, что оставили, продажа, договорённости…"></textarea>' +
    '<div class="row" style="margin-top:8px"><button class="btn primary" id="btnParse">Разобрать через ИИ</button><button class="btn" id="btnManual">Заполнить вручную</button></div><div id="parseMsg"></div></div>' +
    '<div id="previewArea"></div><div id="diffArea"></div>' +
    '<div class="card"><div class="row between"><h2>AI-консультант по вкусам и миксам</h2><span class="badge" id="chatProv">' + (st.ai && st.ai.configured ? esc(st.ai.provider) : 'нет ключа') + '</span></div>' +
    '<div class="chat" id="chat"></div>' +
    '<div class="row" style="margin-top:8px"><input type="text" id="chatIn" placeholder="Например: что предложить лаунжу, где любят фруктовые вкусы?" class="grow"><button class="btn primary" id="chatSend">→</button></div>' +
    '<div class="row" style="margin-top:6px"><button class="btn sm ghost" id="chatClear">Очистить чат</button><span class="small muted">Контекст: заметки Spectrum и статистика карты.</span></div></div>';

  const ta = view.querySelector('#reportText');
  view.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => { ta.value = TEMPLATES[b.dataset.tpl]; ta.focus(); }));

  const area = view.querySelector('#previewArea');
  const diffArea = view.querySelector('#diffArea');

  function showPreview(r) {
    report = r;
    area.innerHTML = previewCard(r, venues);
    diffArea.innerHTML = '';
    const card = area.querySelector('#previewCard');
    card.querySelector('#btnPreview').addEventListener('click', () => doPreview(readCard(card, report)));
    card.querySelector('#btnClearReport').addEventListener('click', () => { area.innerHTML = ''; diffArea.innerHTML = ''; report = null; });
    card.querySelector('[data-k=matchedVenueId]').addEventListener('change', (e) => {
      const mv = venues.find((x) => x.id === e.target.value);
      const rep = card.querySelector('[data-k=isRepeat]');
      if (mv && (mv.visits || []).length) rep.checked = true;
    });
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function doPreview(r) {
    if (!r.name) return toast('Укажите заведение', 'err');
    try {
      preview = await api('/api/filing/preview', { body: { report: r } });
      report = { ...r, ...preview.report };
      const f = preview.filing;
      const cb = preview.countersBefore, ca = preview.countersAfter;
      diffArea.innerHTML = '<div class="card"><h2>Предпросмотр изменений</h2>' +
        '<div class="row" style="margin-bottom:6px"><b>Карта:</b> <span>' + esc(preview.venue.name) + ' — ' + esc(ACTION_RU[preview.venue.action] || preview.venue.action) + '</span></div>' +
        '<div class="small muted" style="margin-bottom:8px">Счётчики: визиты ' + cb.visits + ' → ' + ca.visits + ', заведения ' + cb.venues + ' → ' + ca.venues + ', на карте ' + cb.onMap + ' → ' + ca.onMap + ', повторные ' + cb.repeats + ' → ' + ca.repeats + '</div>' +
        (preview.storage.notes !== 'drive' ? '<div class="warn">Демо — Obsidian не подключён: сохранение будет только в памяти сервера и пропадёт при перезапуске.</div>' : '') +
        f.warnings.map((w) => '<div class="warn">' + esc(w) + '</div>').join('') +
        f.edits.map((e, i) => '<details class="edit-block"' + (e.changed ? ' open' : '') + '><summary><input type="checkbox" data-edit="' + i + '"' + (e.changed ? ' checked' : ' disabled') + '> <b>' + esc(NOTE_LABEL(e.path)) + '</b> ' + (e.changed ? '<span class="badge gold">изменится</span>' : '<span class="badge">без изменений</span>') + (e.duplicate ? ' <span class="badge red">дубль</span>' : '') + '</summary><div>' + diffHtml(e) + '</div></details>').join('') +
        '<div class="row" style="margin-top:10px"><label><input type="checkbox" id="saveVenues" checked> сохранить в карту</label><button class="btn success" id="btnSave">Сохранить</button></div><div id="saveMsg"></div></div>';
      diffArea.querySelector('#btnSave').addEventListener('click', () => doSave(false));
      diffArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { toast(e.message, 'err'); }
  }

  async function doSave(force) {
    const btn = diffArea.querySelector('#btnSave');
    btn.disabled = true;
    const edits = preview.filing.edits.map((e, i) => {
      const cb = diffArea.querySelector('[data-edit="' + i + '"]');
      return { fileId: e.fileId, path: e.path, updatedMarkdown: e.updatedMarkdown, baseModifiedTime: e.baseModifiedTime, include: Boolean(cb && cb.checked && e.changed) };
    });
    try {
      const res = await api('/api/filing/save', { body: { report, edits, saveVenues: diffArea.querySelector('#saveVenues').checked, venuesModifiedTime: preview.venuesModifiedTime, force } });
      const where = res.storage.notes === 'drive' ? 'в Obsidian' : 'в памяти сервера (демо-режим)';
      diffArea.querySelector('#saveMsg').innerHTML = (res.ok ? '<div class="ok">Сохранено ' + where + '.</div>' : '<div class="err">Часть изменений не сохранена.</div>') +
        '<ul class="small">' + res.results.map((x) => '<li>' + (x.ok ? '✓ ' : '✗ ') + esc(x.target === 'venues' ? 'Карта' : NOTE_LABEL(x.target)) + (x.action ? ' — ' + esc(ACTION_RU[x.action] || x.action) : '') + (x.error ? ': ' + esc(x.error) : '') + '</li>').join('') + '</ul>';
      invalidate();
      toast(res.ok ? (res.storage.notes === 'drive' ? 'Обновлено в Obsidian' : 'Сохранено (демо-режим)') : 'Есть ошибки сохранения', res.ok ? '' : 'err');
      window.dispatchEvent(new CustomEvent('sos:saved'));
    } catch (e) {
      if (e.status === 409) {
        diffArea.querySelector('#saveMsg').innerHTML = '<div class="err">' + esc(e.message) + '</div><button class="btn" id="btnForce">Сохранить поверх (осторожно)</button>';
        diffArea.querySelector('#btnForce').addEventListener('click', () => doSave(true));
      } else toast(e.message, 'err');
    } finally { btn.disabled = false; }
  }

  view.querySelector('#btnParse').addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) return toast('Введите отчёт', 'err');
    const btn = view.querySelector('#btnParse');
    btn.disabled = true; btn.textContent = 'Разбираю…';
    try {
      const res = await api('/api/ai/parse-visit', { body: { text } });
      view.querySelector('#parseMsg').innerHTML = '<div class="small muted">Разбор: ' + esc(res.provider) + (res.model ? ' · ' + esc(res.model) : '') + (res.note ? ' — ' + esc(res.note) : '') + '</div>';
      showPreview(res.report);
    } catch (e) {
      const fb = e.data && e.data.fallback;
      view.querySelector('#parseMsg').innerHTML = '<div class="err">' + esc(e.message) + (fb ? ' Показан простой разбор без ИИ — проверьте поля.' : '') + '</div>';
      if (fb) showPreview(fb);
    } finally { btn.disabled = false; btn.textContent = 'Разобрать через ИИ'; }
  });
  view.querySelector('#btnManual').addEventListener('click', () => showPreview({ name: '', date: new Date().toISOString().slice(0, 10), tastedLiked: [], tastedDisliked: [], leftToTry: [], tasks: [], closedTasks: [], missingFields: [] }));

  if (pending) {
    showPreview({ tastedLiked: [], tastedDisliked: [], leftToTry: [], tasks: [], closedTasks: [], date: new Date().toISOString().slice(0, 10), ...pending });
  }

  // chat
  const chatBox = view.querySelector('#chat');
  let history = ls.chat;
  function drawChat() {
    chatBox.innerHTML = history.length ? history.map((m) => '<div class="msg ' + (m.role === 'user' ? 'user' : 'ai') + '">' + esc(m.content) + '</div>').join('') : '<div class="muted small">Спросите про вкусы, миксы, возражения или кого дожать.</div>';
    chatBox.scrollTop = chatBox.scrollHeight;
  }
  drawChat();
  async function sendChat() {
    const inp = view.querySelector('#chatIn');
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    history.push({ role: 'user', content: text });
    history.push({ role: 'assistant', content: '…' });
    drawChat();
    try {
      const res = await api('/api/ai/chat', { body: { messages: history.slice(0, -1) } });
      history[history.length - 1] = { role: 'assistant', content: res.reply || '(пустой ответ)' };
      view.querySelector('#chatProv').textContent = res.provider + ' · ' + res.model;
    } catch (e) {
      history[history.length - 1] = { role: 'assistant', content: '⚠ ' + e.message };
    }
    ls.chat = history;
    drawChat();
  }
  view.querySelector('#chatSend').addEventListener('click', sendChat);
  view.querySelector('#chatIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  view.querySelector('#chatClear').addEventListener('click', () => { history = []; ls.chat = []; drawChat(); });
  return null;
}
