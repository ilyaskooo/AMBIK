// Google Drive API v3 через OAuth2 refresh token, только встроенный fetch.
// Обновление файлов — строго на месте по fileId (совместимо с Autosync на телефоне).

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export class DriveError extends Error {
  constructor(message, status = 500, code = 'drive_error') { super(message); this.status = status; this.code = code; }
}

export function driveConfig(env = process.env) {
  return {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    refreshToken: env.GOOGLE_REFRESH_TOKEN || '',
    obsidianFolderId: env.DRIVE_OBSIDIAN_FOLDER_ID || '',
    baseDocId: env.DRIVE_BASE_DOC_ID || '',
    venuesFileId: env.DRIVE_VENUES_FILE_ID || '',
    appDataFolderId: env.DRIVE_APP_DATA_FOLDER_ID || '',
    ttlMs: Math.max(10, Number(env.DRIVE_CACHE_TTL) || 120) * 1000,
  };
}

export function driveConfigured(cfg = driveConfig()) {
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.refreshToken);
}

let tokenCache = { token: null, exp: 0 };

export function _resetTokenCache() { tokenCache = { token: null, exp: 0 }; }

export async function getAccessToken(cfg = driveConfig()) {
  if (!driveConfigured(cfg)) throw new DriveError('Google Drive не настроен (нет GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN).', 503, 'drive_not_configured');
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  const body = new URLSearchParams({
    client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken, grant_type: 'refresh_token',
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new DriveError('Не удалось обновить токен Google Drive: ' + (data.error_description || data.error || res.status) + '. Проверьте GOOGLE_REFRESH_TOKEN.', 502, 'drive_auth');
  }
  tokenCache = { token: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return tokenCache.token;
}

async function gfetch(url, opts = {}, cfg = driveConfig(), retry = true) {
  const token = await getAccessToken(cfg);
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
  if (res.status === 401 && retry) { _resetTokenCache(); return gfetch(url, opts, cfg, false); }
  if (!res.ok) {
    let msg = '';
    try { const j = await res.json(); msg = j.error && (j.error.message || j.error); } catch { /* ignore */ }
    const status = res.status === 404 ? 404 : res.status === 403 ? 403 : 502;
    throw new DriveError('Google Drive ответил ' + res.status + (msg ? ': ' + msg : ''), status, 'drive_http_' + res.status);
  }
  return res;
}

const q = (s) => encodeURIComponent(s);
const FIELDS = 'nextPageToken, files(id, name, mimeType, modifiedTime, parents, size, trashed)';

export async function listChildren(folderId, cfg = driveConfig()) {
  const out = [];
  let pageToken = '';
  do {
    const url = API + '/files?q=' + q("'" + folderId + "' in parents and trashed = false") + '&fields=' + q(FIELDS) + '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true' + (pageToken ? '&pageToken=' + q(pageToken) : '');
    const data = await (await gfetch(url, {}, cfg)).json();
    out.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

export async function getMeta(fileId, cfg = driveConfig()) {
  const url = API + '/files/' + q(fileId) + '?fields=' + q('id, name, mimeType, modifiedTime, parents, trashed') + '&supportsAllDrives=true';
  return (await gfetch(url, {}, cfg)).json();
}

/** Рекурсивный список vault. Папка .obsidian пропускается. */
export async function listVault(folderId, cfg = driveConfig()) {
  const files = [];
  const folders = [{ id: folderId, path: '' }];
  const queue = [{ id: folderId, path: '' }];
  while (queue.length) {
    const cur = queue.shift();
    const children = await listChildren(cur.id, cfg);
    for (const f of children) {
      const path = cur.path ? cur.path + '/' + f.name : f.name;
      if (f.mimeType === 'application/vnd.google-apps.folder') {
        if (f.name === '.obsidian' || f.name.startsWith('.trash')) continue;
        folders.push({ id: f.id, path });
        queue.push({ id: f.id, path });
      } else {
        files.push({ fileId: f.id, name: f.name, path, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: f.size ? Number(f.size) : null, parentId: cur.id });
      }
    }
  }
  return { files, folders };
}

export async function readFileText(fileId, cfg = driveConfig()) {
  const res = await gfetch(API + '/files/' + q(fileId) + '?alt=media&supportsAllDrives=true', {}, cfg);
  return res.text();
}

export async function exportDocText(fileId, cfg = driveConfig()) {
  const meta = await getMeta(fileId, cfg);
  if (meta.mimeType === 'application/vnd.google-apps.document') {
    const res = await gfetch(API + '/files/' + q(fileId) + '/export?mimeType=' + q('text/plain'), {}, cfg);
    return { content: (await res.text()).replace(/^\uFEFF/, ''), meta };
  }
  return { content: await readFileText(fileId, cfg), meta };
}

/** Обновить содержимое существующего файла НА МЕСТЕ (fileId не меняется). */
export async function updateFileText(fileId, content, mime = 'text/markdown; charset=UTF-8', cfg = driveConfig()) {
  const res = await gfetch(UPLOAD + '/files/' + q(fileId) + '?uploadType=media&supportsAllDrives=true&fields=' + q('id, name, modifiedTime'), {
    method: 'PATCH', headers: { 'Content-Type': mime }, body: content,
  }, cfg);
  return res.json();
}

export async function createTextFile(name, content, parentId, mime = 'text/markdown', cfg = driveConfig()) {
  const boundary = 'sos_' + Math.random().toString(36).slice(2);
  const meta = { name, mimeType: mime };
  if (parentId) meta.parents = [parentId];
  const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
    '\r\n--' + boundary + '\r\nContent-Type: ' + mime + '; charset=UTF-8\r\n\r\n' + content + '\r\n--' + boundary + '--';
  const res = await gfetch(UPLOAD + '/files?uploadType=multipart&supportsAllDrives=true&fields=' + q('id, name, modifiedTime, parents'), {
    method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body,
  }, cfg);
  return res.json();
}

export async function findFileByName(name, parentId, cfg = driveConfig()) {
  let query = "name = '" + name.replace(/'/g, "\\'") + "' and trashed = false";
  if (parentId) query += " and '" + parentId + "' in parents";
  const data = await (await gfetch(API + '/files?q=' + q(query) + '&fields=' + q(FIELDS) + '&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true', {}, cfg)).json();
  return (data.files || [])[0] || null;
}

export const VENUES_FILE_NAME = 'spectrum-map-venues.json';

/** Определить fileId venues.json: из env, иначе найти/создать spectrum-map-venues.json. */
export async function resolveVenuesFile(cfg, initialDoc) {
  if (cfg.venuesFileId) return { fileId: cfg.venuesFileId, created: false };
  // По умолчанию — внутри папки vault, чтобы Autosync синхронизировал файл на телефон.
  const parent = cfg.appDataFolderId || cfg.obsidianFolderId || null;
  const found = await findFileByName(VENUES_FILE_NAME, parent, cfg);
  if (found) return { fileId: found.id, created: false };
  const created = await createTextFile(VENUES_FILE_NAME, JSON.stringify(initialDoc, null, 2) + '\n', parent, 'application/json', cfg);
  return { fileId: created.id, created: true };
}
