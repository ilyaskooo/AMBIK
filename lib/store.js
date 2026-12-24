// Хранилище данных в памяти процесса: Google Drive (источник правды) или демо/импорт.
// Локальный диск Render Free эфемерный, поэтому ничего постоянного на диск не пишем.
import * as drive from './drive.js';
import { DEMO_VENUES, DEMO_NOTES, DEMO_BASE_DOC } from './demo-data.js';

const clone = (x) => JSON.parse(JSON.stringify(x));

export const store = {
  venuesDoc: clone(DEMO_VENUES),
  venuesSource: 'demo', // demo | drive | import
  venuesFileId: null,
  venuesCreatedId: null,
  venuesModifiedTime: null,
  notes: clone(DEMO_NOTES),
  notesSource: 'demo', // demo | drive | import
  folders: [],
  baseDoc: clone(DEMO_BASE_DOC),
  lastSync: null,
  driveError: null,
  loading: null,
};

export function resetStore() {
  store.venuesDoc = clone(DEMO_VENUES);
  store.venuesSource = 'demo';
  store.venuesFileId = null;
  store.venuesCreatedId = null;
  store.venuesModifiedTime = null;
  store.notes = clone(DEMO_NOTES);
  store.notesSource = 'demo';
  store.folders = [];
  store.baseDoc = clone(DEMO_BASE_DOC);
  store.lastSync = null;
  store.driveError = null;
}

export function driveReady() {
  const cfg = drive.driveConfig();
  return drive.driveConfigured(cfg) && Boolean(cfg.obsidianFolderId || cfg.venuesFileId || cfg.appDataFolderId);
}

async function loadFromDrive() {
  const cfg = drive.driveConfig();
  const errors = [];
  if (cfg.obsidianFolderId) {
    try {
      const { files, folders } = await drive.listVault(cfg.obsidianFolderId, cfg);
      const md = files.filter((f) => /\.md$/i.test(f.name) && !/\(conflict/i.test(f.name) ? true : /\.md$/i.test(f.name));
      const notes = [];
      // читаем содержимое пачками по 6, чтобы не упереться в лимиты
      for (let i = 0; i < md.length; i += 6) {
        const batch = md.slice(i, i + 6);
        const res = await Promise.all(batch.map(async (f) => {
          try { return { ...f, content: await drive.readFileText(f.fileId, cfg) }; }
          catch (e) { return { ...f, content: '', readError: e.message }; }
        }));
        notes.push(...res);
      }
      store.notes = notes;
      store.folders = folders;
      store.notesSource = 'drive';
    } catch (e) { errors.push('Vault: ' + e.message); }
  }
  if (cfg.baseDocId) {
    try {
      const { content, meta } = await drive.exportDocText(cfg.baseDocId, cfg);
      store.baseDoc = { fileId: cfg.baseDocId, name: meta.name, content, modifiedTime: meta.modifiedTime };
    } catch (e) { errors.push('БАЗА: ' + e.message); }
  }
  if (cfg.venuesFileId || cfg.appDataFolderId || drive.driveConfigured(cfg)) {
    try {
      const initial = { comment: 'venues.json для AMBIK (создан автоматически)', updated: new Date().toISOString().slice(0, 10), timezone: 'Asia/Baku', venues: [] };
      const { fileId, created } = await drive.resolveVenuesFile(cfg, initial);
      store.venuesFileId = fileId;
      if (created || !cfg.venuesFileId) store.venuesCreatedId = cfg.venuesFileId ? null : fileId;
      const meta = await drive.getMeta(fileId, cfg);
      const text = await drive.readFileText(fileId, cfg);
      const doc = JSON.parse(text.replace(/^\uFEFF/, '') || '{}');
      if (!Array.isArray(doc.venues)) throw new Error('в файле venues нет массива venues');
      store.venuesDoc = doc;
      store.venuesModifiedTime = meta.modifiedTime;
      store.venuesSource = 'drive';
    } catch (e) { errors.push('venues.json: ' + e.message); }
  }
  store.lastSync = new Date().toISOString();
  store.driveError = errors.length ? errors.join(' | ') : null;
  return { ok: !errors.length, errors };
}

export async function syncDrive(force = false) {
  if (!driveReady()) return { ok: false, skipped: true, reason: 'drive_not_configured' };
  const ttl = drive.driveConfig().ttlMs;
  if (!force && store.lastSync && Date.now() - Date.parse(store.lastSync) < ttl) return { ok: !store.driveError, cached: true };
  if (store.loading) return store.loading;
  store.loading = loadFromDrive().finally(() => { store.loading = null; });
  return store.loading;
}

export async function ensureLoaded() {
  if (driveReady() && !store.lastSync) await syncDrive(true);
  else if (driveReady()) syncDrive(false).catch(() => {});
}

export function venuesWritable() {
  return !(driveReady() && store.venuesSource === 'drive' && !store.venuesFileId);
}

export async function saveVenuesDoc(doc, baseModifiedTime) {
  if (driveReady() && store.venuesFileId) {
    const cfg = drive.driveConfig();
    const meta = await drive.getMeta(store.venuesFileId, cfg);
    if (baseModifiedTime && meta.modifiedTime && meta.modifiedTime !== baseModifiedTime) {
      const err = new Error('venues.json в Obsidian изменился с момента загрузки. Синхронизируйте и повторите.');
      err.status = 409; err.code = 'conflict'; err.remoteModifiedTime = meta.modifiedTime;
      throw err;
    }
    const res = await drive.updateFileText(store.venuesFileId, JSON.stringify(doc, null, 2) + '\n', 'application/json; charset=UTF-8', cfg);
    store.venuesModifiedTime = res.modifiedTime;
  } else if (driveReady()) {
    const err = new Error('Файл venues.json в Obsidian недоступен: ' + (store.driveError || 'не загружен'));
    err.status = 503;
    throw err;
  }
  store.venuesDoc = doc;
  if (store.venuesSource === 'demo') store.venuesSource = 'memory';
  return { modifiedTime: store.venuesModifiedTime };
}

export function findNote(fileId) {
  return store.notes.find((n) => n.fileId === fileId) || null;
}

export async function saveNote(fileId, content, baseModifiedTime, force = false) {
  const note = findNote(fileId);
  if (!note) { const e = new Error('Заметка не найдена'); e.status = 404; throw e; }
  if (store.notesSource === 'drive') {
    const cfg = drive.driveConfig();
    const meta = await drive.getMeta(fileId, cfg);
    if (!force && baseModifiedTime && meta.modifiedTime && meta.modifiedTime !== baseModifiedTime) {
      const e = new Error('Заметка в Obsidian изменилась с момента открытия (возможно, правка с телефона). Обновите заметку и повторите, либо сохраните принудительно.');
      e.status = 409; e.code = 'conflict'; e.remoteModifiedTime = meta.modifiedTime; e.remoteContent = await drive.readFileText(fileId, cfg);
      throw e;
    }
    const res = await drive.updateFileText(fileId, content, 'text/markdown; charset=UTF-8', cfg);
    note.content = content;
    note.modifiedTime = res.modifiedTime;
  } else {
    note.content = content;
    note.modifiedTime = new Date().toISOString();
  }
  return note;
}

export async function createNote(name, folderPath, content) {
  let fileName = String(name || '').trim().replace(/[\\/:*?"<>|]/g, '-');
  if (!fileName) { const e = new Error('Укажите имя заметки'); e.status = 400; throw e; }
  if (!/\.md$/i.test(fileName)) fileName += '.md';
  const folder = String(folderPath || '').replace(/^\/+|\/+$/g, '');
  const path = folder ? folder + '/' + fileName : fileName;
  if (store.notes.some((n) => n.path === path)) { const e = new Error('Заметка с таким именем уже есть в этой папке'); e.status = 409; throw e; }
  let note;
  if (store.notesSource === 'drive') {
    const cfg = drive.driveConfig();
    const f = store.folders.find((x) => x.path === folder);
    const parentId = folder ? (f && f.id) : cfg.obsidianFolderId;
    if (!parentId) { const e = new Error('Папка не найдена: ' + folder); e.status = 404; throw e; }
    const res = await drive.createTextFile(fileName, content, parentId, 'text/markdown', cfg);
    note = { fileId: res.id, name: fileName, path, content, modifiedTime: res.modifiedTime, parentId };
  } else {
    note = { fileId: 'local-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: fileName, path, content, modifiedTime: new Date().toISOString() };
  }
  store.notes.push(note);
  return note;
}

export function importNotes(files) {
  const notes = [];
  let i = 0;
  for (const f of files || []) {
    const path = String(f.path || f.name || '').replace(/^\/+/, '');
    if (!/\.md$/i.test(path) || /(^|\/)\.obsidian\//.test(path)) continue;
    notes.push({ fileId: 'import-' + (++i), name: path.split('/').pop(), path, content: String(f.content || ''), modifiedTime: new Date().toISOString() });
  }
  if (!notes.length) { const e = new Error('В импорте нет .md файлов'); e.status = 400; throw e; }
  store.notes = notes;
  store.notesSource = 'import';
  const set = new Set(notes.map((n) => (n.path.includes('/') ? n.path.split('/').slice(0, -1).join('/') : '')).filter(Boolean));
  store.folders = [...set].map((p) => ({ id: null, path: p }));
  return notes.length;
}

export function noteList() {
  return store.notes.map((n) => ({ fileId: n.fileId, path: n.path, name: n.name, modifiedTime: n.modifiedTime, size: (n.content || '').length, folder: n.path.includes('/') ? n.path.split('/').slice(0, -1).join('/') : '' }));
}
