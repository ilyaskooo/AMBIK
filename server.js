// AMBIK — сервер без внешних зависимостей (Node.js 20+).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as auth from './lib/auth.js';
import * as ai from './lib/ai.js';
import * as drive from './lib/drive.js';
import * as S from './lib/spectrum.js';
import { store, syncDrive, ensureLoaded, driveReady, saveVenuesDoc, saveNote, createNote, importNotes, noteList, findNote } from './lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
const MAX_BODY = 25 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(buf);
}
const json = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), headers);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('Некорректный JSON'), { status: 400 }); }
}

// ---------- ZIP reader (stored + deflate), без зависимостей ----------
export function unzip(buf) {
  const files = [];
  // найти End of central directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw Object.assign(new Error('Это не ZIP-архив'), { status: 400 });
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtraLen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lNameLen + lExtraLen;
    const data = buf.slice(start, start + csize);
    let content;
    if (method === 0) content = data;
    else if (method === 8) content = zlib.inflateRawSync(data);
    else continue;
    files.push({ path: name, content });
  }
  return files;
}

// ---------- статика ----------
const staticCache = new Map();
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: 'forbidden' });
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const ext = path.extname(file);
  const key = file + ':' + st.mtimeMs;
  let entry = staticCache.get(key);
  if (!entry) {
    const data = fs.readFileSync(file);
    entry = { data, gz: /\.(js|css|json|html|svg|txt|webmanifest)$/.test(ext) && data.length > 1024 ? zlib.gzipSync(data, { level: 6 }) : null, etag: '"' + crypto.createHash('sha1').update(data).digest('hex').slice(0, 16) + '"' };
    if (staticCache.size > 60) staticCache.clear();
    staticCache.set(key, entry);
  }
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', ETag: entry.etag, 'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache' };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
  if (entry.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.end(req.method === 'HEAD' ? undefined : entry.gz);
  }
  res.writeHead(200, headers);
  return res.end(req.method === 'HEAD' ? undefined : entry.data);
}

// ---------- helpers ----------
function venuesPayload() {
  const stats = S.computeStats(store.venuesDoc);
  return {
    doc: store.venuesDoc,
    venues: store.venuesDoc.venues || [],
    stats,
    source: store.venuesSource,
    modifiedTime: store.venuesModifiedTime,
  };
}

function statusPayload(authed) {
  const cfg = drive.driveConfig();
  const ac = auth.authConfig();
  const envSet = (k) => Boolean(process.env[k]);
  return {
    auth: { configured: ac.configured, user: authed ? ac.user : undefined },
    drive: {
      configured: driveReady(),
      oauth: drive.driveConfigured(cfg),
      source: store.notesSource,
      venuesSource: store.venuesSource,
      lastSync: store.lastSync,
      error: store.driveError,
      notesCount: store.notes.filter((n) => /\.md$/i.test(n.path)).length,
      venuesCount: (store.venuesDoc.venues || []).length,
    },
    ai: ai.aiStatus(),
    env: {
      APP_USER: envSet('APP_USER'),
      'APP_PASS / APP_PASS_HASH': envSet('APP_PASS') || envSet('APP_PASS_HASH'),
      SESSION_SECRET: envSet('SESSION_SECRET'),
      GOOGLE_CLIENT_ID: envSet('GOOGLE_CLIENT_ID'),
      GOOGLE_CLIENT_SECRET: envSet('GOOGLE_CLIENT_SECRET'),
      GOOGLE_REFRESH_TOKEN: envSet('GOOGLE_REFRESH_TOKEN'),
      DRIVE_OBSIDIAN_FOLDER_ID: envSet('DRIVE_OBSIDIAN_FOLDER_ID'),
      DRIVE_BASE_DOC_ID: envSet('DRIVE_BASE_DOC_ID'),
      DRIVE_VENUES_FILE_ID: envSet('DRIVE_VENUES_FILE_ID'),
      DRIVE_APP_DATA_FOLDER_ID: envSet('DRIVE_APP_DATA_FOLDER_ID'),
      GEMINI_API_KEY: envSet('GEMINI_API_KEY'),
      GROQ_API_KEY: envSet('GROQ_API_KEY'),
      OPENROUTER_API_KEY: envSet('OPENROUTER_API_KEY'),
    },
    today: S.bakuToday(),
    version: VERSION,
    ephemeralNotice: store.notesSource !== 'drive' || store.venuesSource !== 'drive',
  };
}

function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  const cfg = auth.authConfig();
  const session = cfg.configured ? auth.getSession(req, cfg) : null;
  const devOpen = !cfg.configured && !cfg.production;
  const authed = Boolean(session) || devOpen;

  if (p === '/api/health' && m === 'GET') return json(res, 200, { ok: true, time: new Date().toISOString(), version: VERSION });

  if (p.startsWith('/api/auth/')) {
    if (p === '/api/auth/status' && m === 'GET') {
      return json(res, 200, { configured: cfg.configured, authenticated: authed, devOpen, production: cfg.production, user: session ? session.u : (devOpen ? 'dev' : null) });
    }
    if (p === '/api/auth/login' && m === 'POST') {
      if (!checkSameOrigin(req)) return json(res, 403, { error: 'Недопустимый источник запроса' });
      if (!cfg.configured) return json(res, 503, { error: 'Вход не настроен: задайте APP_PASS (и APP_USER) в переменных окружения.', code: 'auth_not_configured' });
      const ip = auth.clientIp(req);
      const rl = auth.rateLimit(ip);
      if (!rl.ok) return json(res, 429, { error: 'Слишком много попыток входа. Повторите через ' + Math.ceil(rl.retryAfter / 60) + ' мин.', retryAfter: rl.retryAfter }, { 'Retry-After': String(rl.retryAfter) });
      const body = await readJson(req);
      if (!auth.checkCredentials(String(body.user || ''), String(body.pass || ''), cfg)) {
        auth.recordFailure(ip);
        return json(res, 401, { error: 'Неверный логин или пароль' });
      }
      auth.resetFailures(ip);
      const { token, maxAge } = auth.issueToken(cfg, cfg.user);
      return json(res, 200, { ok: true, user: cfg.user }, { 'Set-Cookie': auth.sessionCookie(token, req, maxAge) });
    }
    if (p === '/api/auth/logout' && m === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie(req) });
    return json(res, 404, { error: 'not found' });
  }

  if (!authed) {
    return json(res, 401, { error: cfg.configured ? 'Требуется вход' : 'Вход не настроен: задайте APP_PASS в переменных окружения.', code: cfg.configured ? 'unauthorized' : 'auth_not_configured' });
  }
  if (m !== 'GET' && m !== 'HEAD' && !checkSameOrigin(req)) return json(res, 403, { error: 'Недопустимый источник запроса' });

  if (p === '/api/status' && m === 'GET') { await ensureLoaded(); return json(res, 200, statusPayload(authed)); }

  // ----- venues / stats -----
  if (p === '/api/venues' && m === 'GET') { await ensureLoaded(); return json(res, 200, venuesPayload()); }
  if (p === '/api/venues' && m === 'PUT') {
    const body = await readJson(req);
    const doc = body.doc;
    if (!doc || !Array.isArray(doc.venues)) return json(res, 400, { error: 'Ожидается { doc: { venues: [...] } }' });
    await saveVenuesDoc(doc, body.baseModifiedTime);
    return json(res, 200, venuesPayload());
  }
  if (p === '/api/stats' && m === 'GET') { await ensureLoaded(); return json(res, 200, S.computeStats(store.venuesDoc)); }
  if (p === '/api/plan' && m === 'POST') {
    const body = await readJson(req);
    const ids = Array.isArray(body.ids) ? body.ids : [];
    const list = ids.map((id) => (store.venuesDoc.venues || []).find((v) => v.id === id)).filter(Boolean);
    return json(res, 200, S.planRoute(list, body.start || null));
  }
  if (p === '/api/flavours' && m === 'GET') return json(res, 200, { flavours: S.FLAVOUR_LIST });

  // ----- obsidian -----
  if (p === '/api/obsidian/notes' && m === 'GET') {
    await ensureLoaded();
    return json(res, 200, { notes: noteList(), folders: store.folders, source: store.notesSource, baseDoc: store.baseDoc ? { name: store.baseDoc.name, modifiedTime: store.baseDoc.modifiedTime } : null });
  }
  if (p === '/api/obsidian/note' && m === 'GET') {
    const id = url.searchParams.get('fileId');
    let note = findNote(id);
    if (!note) return json(res, 404, { error: 'Заметка не найдена' });
    if (store.notesSource === 'drive' && url.searchParams.get('fresh') === '1') {
      try {
        const cfg = drive.driveConfig();
        const meta = await drive.getMeta(id, cfg);
        note.content = await drive.readFileText(id, cfg);
        note.modifiedTime = meta.modifiedTime;
      } catch (e) { /* отдаём кэш */ }
    }
    return json(res, 200, { note });
  }
  if (p === '/api/obsidian/note' && m === 'PUT') {
    const body = await readJson(req);
    if (typeof body.content !== 'string') return json(res, 400, { error: 'Нет content' });
    try {
      const note = await saveNote(body.fileId, body.content, body.baseModifiedTime, Boolean(body.force));
      return json(res, 200, { ok: true, note: { fileId: note.fileId, path: note.path, modifiedTime: note.modifiedTime }, storage: store.notesSource });
    } catch (e) {
      if (e.status === 409) return json(res, 409, { error: e.message, code: 'conflict', remoteModifiedTime: e.remoteModifiedTime, remoteContent: e.remoteContent });
      throw e;
    }
  }
  if (p === '/api/obsidian/note' && m === 'POST') {
    const body = await readJson(req);
    const note = await createNote(body.name, body.folder, String(body.content || ''));
    return json(res, 200, { ok: true, note, storage: store.notesSource });
  }
  if (p === '/api/obsidian/base' && m === 'GET') { await ensureLoaded(); return json(res, 200, { baseDoc: store.baseDoc, source: driveReady() && drive.driveConfig().baseDocId ? 'drive' : 'demo' }); }
  if (p === '/api/obsidian/graph' && m === 'GET') { await ensureLoaded(); return json(res, 200, S.buildObsidianGraph(store.notes)); }

  // ----- drive -----
  if (p === '/api/drive/sync' && m === 'POST') {
    const r = await syncDrive(true);
    return json(res, 200, { ...r, status: statusPayload(true) });
  }

  // ----- filing -----
  if (p === '/api/filing/preview' && m === 'POST') {
    await ensureLoaded();
    const body = await readJson(req);
    const report = S.normalizeReport(body.report || {});
    const vres = S.applyVisitToVenues(store.venuesDoc, report);
    const filing = S.previewVisitFiling(report, store.notes);
    return json(res, 200, {
      report,
      venue: { action: vres.action, id: vres.venue.id, name: vres.venue.name, visit: vres.visit, status: vres.venue.status, confidence: vres.venue.confidence },
      countersBefore: S.computeStats(store.venuesDoc).counters,
      countersAfter: S.computeStats(vres.doc).counters,
      filing: { repeat: filing.repeat, edits: filing.edits.map(({ updatedMarkdown, ...e }) => ({ ...e, updatedMarkdown })), warnings: filing.warnings, missingFields: filing.missingFields },
      venuesModifiedTime: store.venuesModifiedTime,
      storage: { venues: store.venuesSource, notes: store.notesSource },
    });
  }
  if (p === '/api/filing/save' && m === 'POST') {
    const body = await readJson(req);
    const report = S.normalizeReport(body.report || {});
    if (!report.name && !report.planned) return json(res, 400, { error: 'Не указано заведение' });
    const results = [];
    // Проверка конфликтов заранее, чтобы не записать половину.
    if (!body.force && store.notesSource === 'drive') {
      const cfg = drive.driveConfig();
      for (const e of body.edits || []) {
        if (!e.include) continue;
        const note = findNote(e.fileId);
        if (!note) continue;
        const meta = await drive.getMeta(e.fileId, cfg);
        if (e.baseModifiedTime && meta.modifiedTime !== e.baseModifiedTime) {
          return json(res, 409, { error: 'Заметка «' + note.path + '» изменилась в Obsidian. Сделайте предпросмотр заново.', code: 'conflict', fileId: e.fileId });
        }
      }
    }
    if (body.saveVenues !== false) {
      const vres = S.applyVisitToVenues(store.venuesDoc, report);
      if (vres.action !== 'duplicate') {
        try { await saveVenuesDoc(vres.doc, body.venuesModifiedTime); results.push({ target: 'venues', ok: true, action: vres.action, id: vres.venue.id }); }
        catch (e) { if (e.status === 409) return json(res, 409, { error: e.message, code: 'conflict' }); throw e; }
      } else results.push({ target: 'venues', ok: true, action: 'duplicate' });
    }
    if (body.saveNotes !== false) {
      for (const e of body.edits || []) {
        if (!e.include || typeof e.updatedMarkdown !== 'string') continue;
        try {
          const note = await saveNote(e.fileId, e.updatedMarkdown, e.baseModifiedTime, Boolean(body.force));
          results.push({ target: note.path, fileId: note.fileId, ok: true });
        } catch (err) {
          results.push({ target: e.path || e.fileId, ok: false, error: err.message });
        }
      }
    }
    return json(res, 200, { ok: results.every((r) => r.ok), results, storage: { venues: store.venuesSource, notes: store.notesSource } });
  }

  // ----- AI -----
  if (p === '/api/ai/parse-visit' && m === 'POST') {
    await ensureLoaded();
    const body = await readJson(req);
    const text = String(body.text || '').trim();
    if (!text) return json(res, 400, { error: 'Пустой отчёт' });
    const venues = store.venuesDoc.venues || [];
    if (!ai.aiStatus().configured || body.heuristic) {
      return json(res, 200, { report: ai.heuristicParse(text, venues), provider: 'heuristic', note: 'ИИ не подключён — использован простой разбор без ИИ. Проверьте поля.' });
    }
    try {
      const r = await ai.parseVisit(text, venues);
      return json(res, 200, r);
    } catch (e) {
      return json(res, e.status || 502, { error: e.message, code: e.code, fallback: ai.heuristicParse(text, venues) });
    }
  }
  if (p === '/api/ai/chat' && m === 'POST') {
    await ensureLoaded();
    const body = await readJson(req);
    const context = ai.buildContext(store.notes, S.computeStats(store.venuesDoc));
    try {
      const r = await ai.chat(body.messages || [], context);
      return json(res, 200, r);
    } catch (e) {
      return json(res, e.status || 502, { error: e.message, code: e.code });
    }
  }
  if (p === '/api/ai/test' && m === 'POST') return json(res, 200, await ai.testAI());
  if (p === '/api/ai/status' && m === 'GET') return json(res, 200, ai.aiStatus());

  // ----- import / export -----
  if (p === '/api/export/venues' && m === 'GET') {
    return send(res, 200, JSON.stringify(store.venuesDoc, null, 2), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="venues.json"' });
  }
  if (p === '/api/import/venues' && m === 'POST') {
    if (driveReady() && store.venuesSource === 'drive') return json(res, 409, { error: 'venues.json хранится в Obsidian — импорт в память отключён, чтобы данные не разошлись.' });
    const body = await readJson(req);
    let doc = body.doc || body;
    if (Array.isArray(doc)) doc = { venues: doc };
    if (!doc || !Array.isArray(doc.venues)) return json(res, 400, { error: 'Ожидается venues.json с массивом venues' });
    store.venuesDoc = doc;
    store.venuesSource = 'import';
    return json(res, 200, venuesPayload());
  }
  if (p === '/api/import/notes' && m === 'POST') {
    if (store.notesSource === 'drive') return json(res, 409, { error: 'Заметки загружаются из Obsidian — импорт в память отключён.' });
    const ct = String(req.headers['content-type'] || '');
    let files;
    if (ct.includes('zip') || ct.includes('octet-stream')) {
      const buf = await readBody(req);
      files = unzip(buf).map((f) => ({ path: f.path, content: f.content.toString('utf8') }));
      // убрать общий корневой каталог, если он один
      const roots = new Set(files.map((f) => f.path.split('/')[0]));
      if (roots.size === 1 && files.every((f) => f.path.includes('/'))) files = files.map((f) => ({ ...f, path: f.path.split('/').slice(1).join('/') }));
    } else {
      const body = await readJson(req);
      files = body.files || [];
    }
    const n = importNotes(files);
    return json(res, 200, { ok: true, imported: n });
  }
  if (p === '/api/import/reset' && m === 'POST') {
    return json(res, 405, { error: 'not allowed' });
  }

  return json(res, 404, { error: 'Не найдено' });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    securityHeaders(res);
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
      const r = serveStatic(req, res, url.pathname);
      if (r === null) {
        // SPA fallback
        if (!path.extname(url.pathname)) return serveStatic(req, res, '/index.html');
        return json(res, 404, { error: 'not found' });
      }
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[error]', req.method, url.pathname, e.message);
      if (!res.headersSent) json(res, status, { error: e.message || 'Внутренняя ошибка', code: e.code });
      else res.end();
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
  const cfg = auth.authConfig();
  if (!cfg.configured) {
    console.warn('⚠️  APP_PASS не задан. ' + (cfg.production ? 'В production все /api/* (кроме health и auth) закрыты.' : 'Режим разработки: вход отключён, задайте APP_PASS для защиты.'));
  }
  if (cfg.secretEphemeral) console.warn('⚠️  SESSION_SECRET не задан — используется временный ключ, вход будет сбрасываться при перезапуске.');
  if (!driveReady()) console.warn('ℹ️  Google Drive не настроен — используются вымышленные демо-данные.');
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    const a = server.address();
    console.log('AMBIK v' + VERSION + ' слушает порт ' + (a && a.port));
  });
}
