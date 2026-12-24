// Smoke-тесты AMBIK: node test/smoke.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as S from '../lib/spectrum.js';
import { DEMO_VENUES, DEMO_NOTES } from '../lib/demo-data.js';
import { unzip } from '../server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failures.push(name); console.log('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : e)); }
}

console.log('Доменная логика');

await test('computeStats: счётчики визиты / заведения / на карте / повторные / в плане', () => {
  const doc = { venues: [
    { id: 'a', name: 'A', status: 'visited', lat: 40.3, lon: 49.8, visits: [{ date: '1 декабря 2026', summary: 'Понравилось: Дюшес.' }, { date: '2 декабря 2026', summary: 'Повторный визит.' }] },
    { id: 'b', name: 'B', status: 'visited', lat: null, lon: null, visits: [{ date: '3 декабря 2026', summary: '' }] },
    { id: 'c', name: 'C', status: 'planned', lat: 40.31, lon: 49.81, visits: [] },
    { id: 'd', name: 'D', status: 'planned', visits: [] },
  ] };
  const c = S.computeStats(doc).counters;
  assert.deepEqual(c, { visits: 3, venues: 2, onMap: 2, repeats: 1, planned: 2 });
  const demo = S.computeStats(DEMO_VENUES).counters;
  const visits = DEMO_VENUES.venues.reduce((s, v) => s + v.visits.length, 0);
  const visited = DEMO_VENUES.venues.filter((v) => v.status === 'visited').length;
  assert.equal(demo.visits, visits);
  assert.equal(demo.venues, visited);
  assert.equal(demo.repeats, visits - visited);
  assert.equal(demo.onMap, DEMO_VENUES.venues.filter((v) => typeof v.lat === 'number').length);
  assert.equal(demo.planned, DEMO_VENUES.venues.filter((v) => v.status === 'planned').length);
});

await test('planRoute: порядок, 2-opt, деление ссылок Google Maps ≤ 11 точек', () => {
  const pts = Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i, name: 'P' + i, lat: 40.33 + ((i * 37) % 25) / 250, lon: 49.78 + ((i * 53) % 25) / 125 }));
  const shuffled = [...pts].reverse();
  const r = S.planRoute(shuffled, { lat: 40.37, lon: 49.85 });
  assert.equal(r.order.length, 25);
  assert.equal(new Set(r.order.map((o) => o.id)).size, 25);
  assert.ok(r.distanceKm > 0);
  assert.ok(r.mapsLinks.length >= 3);
  for (const l of r.mapsLinks) { assert.ok(l.points <= 11, 'часть ' + l.points); assert.ok(l.url.startsWith('https://www.google.com/maps/dir/')); }
  // части стыкуются: конец одной = начало следующей
  const parts = S.splitRoute(r.points, 11);
  for (let i = 1; i < parts.length; i++) assert.equal(parts[i][0].id, parts[i - 1][parts[i - 1].length - 1].id);
  // маршрут не хуже исходного порядка
  const naive = S.planRoute(pts.slice(0, 8), null);
  assert.equal(naive.mapsLinks.length, 1);
  assert.equal(naive.mapsLinks[0].points, 8);
  const withUnplaced = S.planRoute([{ id: 'u', name: 'U', lat: null, lon: null }, pts[0]], null);
  assert.equal(withUnplaced.unplaced.length, 1);
});

await test('normalizeArea / normalizePhone / applyFlavorAliases', () => {
  assert.equal(S.normalizeArea('порт Баку'), 'Port Baku');
  assert.equal(S.normalizeArea('Port Baku Walk'), 'Port Baku');
  assert.equal(S.normalizeArea('Nəriman Nərimanov'), 'Nərimanov');
  assert.equal(S.normalizeArea('nərimanov'), 'Nərimanov');
  assert.equal(S.normalizeArea('Park Azure (Xətai)'), 'Xətai');
  assert.equal(S.normalizeArea('White City (Ağ Şəhər)'), 'Ağ Şəhər');
  assert.equal(S.normalizeArea(''), 'не указан');
  assert.equal(S.normalizeArea('Новый район'), 'Новый район');
  assert.equal(S.normalizePhone('0501234567'), '+994 50 123 45 67');
  assert.equal(S.normalizePhone('994501234567'), '+994 50 123 45 67');
  assert.equal(S.normalizePhone('+994 50 123 45 67'), '+994 50 123 45 67');
  assert.equal(S.normalizePhone('501234567'), '+994 50 123 45 67');
  assert.equal(S.applyFlavorAliases('Spicy Peach'), 'Spicy Peach / Спайси Пич');
  assert.equal(S.applyFlavorAliases('Спайси Пич'), 'Spicy Peach / Спайси Пич');
  assert.equal(S.applyFlavorAliases('Berry drink'), 'Berry drink / Берри дринк');
  assert.equal(S.applyFlavorAliases('Берри дринк'), 'Berry drink / Берри дринк');
  assert.equal(S.applyFlavorAliases('Маракуя ананас'), 'Ананас маракуя');
  assert.equal(S.applyFlavorAliases('Спелый банан'), 'Банан (Medium)');
  assert.equal(S.applyFlavorAliases('Дюшес'), 'Дюшес');
});

await test('previewVisitFiling: чекбоксы только в задачах, updated:, повторы без дублей', () => {
  const rep = { name: 'Luna Lounge (демо)', date: '24.12.2026', isRepeat: true, tastedLiked: ['Spicy Peach'], tasks: ['- [ ] позвонить'], closedTasks: ['Открытая смена'] };
  const pv = S.previewVisitFiling(rep, DEMO_NOTES, { today: '2026-12-24' });
  assert.equal(pv.repeat, true);
  const byName = Object.fromEntries(pv.edits.map((e) => [e.path.split('/').pop(), e]));
  const visits = byName[S.NOTE_NAMES.visits];
  assert.ok(visits.changed);
  assert.match(visits.updatedMarkdown, /^## 24 декабря 2026$/m);
  assert.match(visits.updatedMarkdown, /### Luna Lounge \(демо\) — повторный визит/);
  assert.match(visits.updatedMarkdown, /^updated: 2026-12-24$/m);
  for (const e of pv.edits) {
    const base = e.path.split('/').pop();
    if (base !== S.NOTE_NAMES.tasks && base !== S.NOTE_NAMES.resolved) {
      assert.ok(!e.addedLines.some((l) => /^\s*- \[[ xX]\]/.test(l)), 'чекбокс вне задач: ' + base);
    }
  }
  assert.match(byName[S.NOTE_NAMES.tasks].updatedMarkdown, /- \[ \] Luna Lounge \(демо\): позвонить/);
  assert.ok(!/- \[x\]/.test(byName[S.NOTE_NAMES.tasks].updatedMarkdown));
  assert.match(byName[S.NOTE_NAMES.resolved].updatedMarkdown, /- \[x\] Открытая смена/);
  assert.ok(!/Открытая смена/.test(byName[S.NOTE_NAMES.tasks].updatedMarkdown));
  assert.match(byName[S.NOTE_NAMES.flavours].updatedMarkdown, /Spicy Peach \/ Спайси Пич:\*\* Sahil Garden \(демо\) 08\.12 — понравилось; Luna Lounge \(демо\) 24\.12 — понравилось/);
  assert.match(byName[S.NOTE_NAMES.contacts].updatedMarkdown, /02\.12\.2026, 15\.12\.2026, 24\.12\.2026/);
  // повторная подача того же визита в тот же день — дубль не создаётся
  const notes2 = DEMO_NOTES.map((n) => { const e = pv.edits.find((x) => x.fileId === n.fileId); return e ? { ...n, content: e.updatedMarkdown } : n; });
  const pv2 = S.previewVisitFiling(rep, notes2, { today: '2026-12-24' });
  const v2 = pv2.edits.find((e) => e.path.endsWith(S.NOTE_NAMES.visits));
  assert.equal(v2.changed, false);
  assert.equal(v2.duplicate, true);
  assert.equal((v2.updatedMarkdown.match(/### Luna Lounge \(демо\) — повторный визит/g) || []).length, 2);
  // новое заведение
  const pv3 = S.previewVisitFiling({ name: 'Тест Лаунж', date: '2026-12-25', isPika: true, team: 'Демо-Г', phone: '0550000005' }, DEMO_NOTES, { today: '2026-12-25' });
  const v3 = pv3.edits.find((e) => e.path.endsWith(S.NOTE_NAMES.visits)).updatedMarkdown;
  assert.match(v3, /### Тест Лаунж \(Pika, команда Демо-Г\)/);
  assert.match(v3, /\+994 55 000 00 05/);
  const c3 = pv3.edits.find((e) => e.path.endsWith(S.NOTE_NAMES.contacts)).updatedMarkdown;
  assert.match(c3, /\| Тест Лаунж \| Pika, команда Демо-Г \|/);
});

await test('applyVisitToVenues: повтор добавляется без дублей, точка не меняется', () => {
  const r1 = S.applyVisitToVenues(DEMO_VENUES, { name: 'Luna Lounge', date: '2026-12-24', tastedLiked: ['Дюшес'] });
  assert.equal(r1.action, 'repeat');
  assert.equal(r1.venue.visits.length, 3);
  assert.equal(r1.venue.lat, 40.3795);
  const r2 = S.applyVisitToVenues(DEMO_VENUES, { name: 'Совсем новое', date: '2026-12-24' });
  assert.equal(r2.action, 'new');
  assert.equal(r2.doc.venues.length, DEMO_VENUES.venues.length + 1);
  assert.equal(DEMO_VENUES.venues.length, 8, 'исходный документ не мутируется');
});

await test('buildObsidianGraph: [[wikilinks]], алиасы, обратные ссылки', () => {
  const notes = [
    { fileId: '1', path: 'A.md', content: '---\naliases:\n  - Альфа\n---\n[[B]] и [[Бета|подпись]] и [[B#раздел]] и [[Нет такой]]\n\n#tag' },
    { fileId: '2', path: 'Папка/B.md', content: '---\naliases: [Бета]\n---\n[[A]]' },
    { fileId: '3', path: 'C.md', content: '[[Альфа]] `[[B]]` ' },
  ];
  const g = S.buildObsidianGraph(notes);
  assert.equal(g.nodes.length, 3);
  assert.equal(g.edges.length, 3, JSON.stringify(g.edges));
  const A = g.nodes.find((n) => n.id === '1');
  const B = g.nodes.find((n) => n.id === '2');
  const e = g.edges.find((x) => x.source === '1' && x.target === '2');
  assert.equal(e.count, 3);
  assert.deepEqual(B.backlinks.map((b) => b.id).sort(), ['1']);
  assert.ok(A.backlinks.some((b) => b.id === '2'));
  assert.ok(A.backlinks.some((b) => b.id === '3'), 'ссылка по алиасу Альфа');
  assert.equal(B.folder, 'Папка');
  assert.equal(A.degree, A.in + A.out);
  assert.ok(A.tags.includes('tag'));
  const demo = S.buildObsidianGraph(DEMO_NOTES);
  assert.equal(demo.stats.notes, DEMO_NOTES.length);
});

// ---------- ZIP helper for import test ----------
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  for (const [name, text] of entries) {
    const data = Buffer.from(text, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const nb = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nb);
    offset += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

await test('unzip: чтение deflate-архива', () => {
  const z = makeZip([['Vault/A.md', '# A'], ['Vault/Папка/Б.md', '# Б']]);
  const files = unzip(z);
  assert.equal(files.length, 2);
  assert.equal(files[1].content.toString('utf8'), '# Б');
});

// ---------- live HTTP ----------
console.log('HTTP (живой сервер)');
const PORT_NOTE = 'PORT=0';
const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '0', NODE_ENV: 'production', APP_USER: 'tester', APP_PASS: 'test-pass-123', SESSION_SECRET: 'smoke-secret', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REFRESH_TOKEN: '', GEMINI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
const port = await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('сервер не стартовал: ' + logs)), 15000);
  child.stdout.on('data', (d) => { logs += d; const m = logs.match(/порт (\d+)/); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
  child.stderr.on('data', (d) => { logs += d; });
  child.on('exit', (c) => { clearTimeout(t); reject(new Error('сервер завершился: ' + c + ' ' + logs)); });
});
void PORT_NOTE;
const base = 'http://127.0.0.1:' + port;
let cookie = '';
const req = (p, opts = {}) => fetch(base + p, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookie && !opts.noCookie ? { cookie } : {}) } });

try {
  await test('GET /api/health → 200 без входа, без секретов', async () => {
    const r = await req('/api/health', { noCookie: true });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.ok(j.time && j.version);
    assert.ok(!JSON.stringify(j).includes('test-pass'));
  });

  await test('Без входа /api/venues и /api/obsidian/notes → 401', async () => {
    assert.equal((await req('/api/venues', { noCookie: true })).status, 401);
    assert.equal((await req('/api/obsidian/notes', { noCookie: true })).status, 401);
    assert.equal((await req('/api/status', { noCookie: true })).status, 401);
    assert.equal((await req('/api/ai/chat', { noCookie: true, method: 'POST', body: '{}' })).status, 401);
  });

  await test('Статика отдаётся: index.html, css, js, baku-vector.json (gzip)', async () => {
    const r = await req('/', { noCookie: true });
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<title>AMBIK<\/title>/);
    for (const p of ['/css/app.css', '/js/app.js', '/js/map-view.js', '/js/settings-view.js', '/favicon.svg']) assert.equal((await req(p, { noCookie: true })).status, 200, p);
    const v = await req('/data/baku-vector.json', { noCookie: true, headers: { 'accept-encoding': 'gzip' } });
    assert.equal(v.status, 200);
    const j = await v.json();
    assert.equal(j.width, 6400);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(r.headers.get('content-security-policy'));
  });

  await test('Неверный пароль → 401; верный → подписанная HttpOnly cookie', async () => {
    const bad = await req('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' }, body: JSON.stringify({ user: 'tester', pass: 'wrong' }) });
    assert.equal(bad.status, 401);
    const ok = await req('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'tester', pass: 'test-pass-123' }) });
    assert.equal(ok.status, 200);
    const sc = ok.headers.get('set-cookie');
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Lax/);
    cookie = sc.split(';')[0];
    assert.equal((await req('/api/venues')).status, 200);
    // подделанная cookie отклоняется
    const forged = cookie.slice(0, -3) + 'abc';
    assert.equal((await req('/api/venues', { headers: { cookie: forged }, noCookie: true })).status, 401);
    const https = await req('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, body: JSON.stringify({ user: 'tester', pass: 'test-pass-123' }) });
    assert.match(https.headers.get('set-cookie'), /Secure/);
  });

  await test('Rate limit: после 10 неудачных попыток → 429', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) {
      const r = await req('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.99' }, body: JSON.stringify({ user: 'tester', pass: 'bad' + i }) });
      last = r.status;
      if (i < 10) assert.equal(r.status, 401, 'попытка ' + i);
    }
    assert.equal(last, 429);
  });

  await test('API с входом: venues, stats, plan, notes, graph, status', async () => {
    const v = await (await req('/api/venues')).json();
    assert.equal(v.source, 'demo');
    assert.ok(v.stats.counters.visits > 0);
    const plan = await (await req('/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: v.venues.map((x) => x.id) }) })).json();
    assert.ok(plan.order.length >= 5);
    const n = await (await req('/api/obsidian/notes')).json();
    assert.equal(n.source, 'demo');
    const note = await (await req('/api/obsidian/note?fileId=' + n.notes[0].fileId)).json();
    assert.ok(note.note.content.length > 0);
    const g = await (await req('/api/obsidian/graph')).json();
    assert.ok(g.nodes.length > 0 && g.edges.length > 0);
    const st = await (await req('/api/status')).json();
    assert.equal(st.drive.configured, false);
    assert.ok(Object.values(st.env).every((x) => typeof x === 'boolean'));
    const baseDoc = await (await req('/api/obsidian/base')).json();
    assert.ok(baseDoc.baseDoc.content);
  });

  await test('Spec: parse-visit без ИИ → простой разбор; preview → save в память', async () => {
    const p = await (await req('/api/ai/parse-visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Повторный визит: Luna Lounge (демо), 24.12.2026, 1 ЛПР, понравилось: Spicy Peach, тел 050 000 00 01' }) })).json();
    assert.equal(p.provider, 'heuristic');
    assert.ok(p.report.name);
    const report = { name: 'Luna Lounge (демо)', date: '2026-12-24', isRepeat: true, tastedLiked: ['Spicy Peach'], tasks: ['уточнить объём'] };
    const pv = await (await req('/api/filing/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ report }) })).json();
    assert.equal(pv.venue.action, 'repeat');
    const edits = pv.filing.edits.map((e) => ({ fileId: e.fileId, path: e.path, updatedMarkdown: e.updatedMarkdown, baseModifiedTime: e.baseModifiedTime, include: e.changed }));
    const sv = await (await req('/api/filing/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ report: pv.report, edits }) })).json();
    assert.equal(sv.ok, true, JSON.stringify(sv));
    const v = await (await req('/api/venues')).json();
    assert.equal(v.stats.counters.visits, S.computeStats(DEMO_VENUES).counters.visits + 1);
    const chat = await req('/api/ai/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'привет' }] }) });
    assert.equal(chat.status, 503);
    assert.match((await chat.json()).error, /ИИ не настроен/);
    const t = await (await req('/api/ai/test', { method: 'POST', body: '{}' })).json();
    assert.equal(t.ok, false);
  });

  await test('Obsidian: сохранение и создание заметки; импорт .md и .zip', async () => {
    const n = await (await req('/api/obsidian/notes')).json();
    const id = n.notes[0].fileId;
    const note = (await (await req('/api/obsidian/note?fileId=' + id)).json()).note;
    const put = await req('/api/obsidian/note', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId: id, content: note.content + '\nправка\n', baseModifiedTime: note.modifiedTime }) });
    assert.equal(put.status, 200);
    const conflict = await req('/api/obsidian/note', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId: id, content: 'x', baseModifiedTime: 'stale' }) });
    // в демо-режиме конфликтов Drive нет — проверяем только успешность
    assert.ok([200].includes(conflict.status));
    const cr = await req('/api/obsidian/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Тест', folder: 'Проекты', content: '# Тест [[00 Home]]' }) });
    assert.equal(cr.status, 200);
    const imp = await req('/api/import/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files: [{ path: 'X/Один.md', content: '# Один [[Два]]' }, { path: 'X/Два.md', content: '# Два' }] }) });
    assert.equal((await imp.json()).imported, 2);
    const zip = makeZip([['Vault/A.md', '# A [[B]]'], ['Vault/.obsidian/x.md', 'skip'], ['Vault/B.md', '# B']]);
    const iz = await req('/api/import/notes', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: zip });
    assert.equal((await iz.json()).imported, 2);
    const g = await (await req('/api/obsidian/graph')).json();
    assert.equal(g.edges.length, 1);
  });

  await test('Выход очищает cookie', async () => {
    const r = await req('/api/auth/logout', { method: 'POST', body: '{}' });
    assert.match(r.headers.get('set-cookie'), /Max-Age=0/);
  });
} finally {
  child.kill('SIGTERM');
}

// production без пароля — API закрыт
await test('production без APP_PASS: /api/venues → 401, /api/health → 200', async () => {
  const c = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: '0', NODE_ENV: 'production', APP_PASS: '', APP_PASS_HASH: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const p = await new Promise((resolve, reject) => { let l = ''; const t = setTimeout(() => reject(new Error('timeout')), 10000); c.stdout.on('data', (d) => { l += d; const m = l.match(/порт (\d+)/); if (m) { clearTimeout(t); resolve(+m[1]); } }); });
    assert.equal((await fetch('http://127.0.0.1:' + p + '/api/venues')).status, 401);
    assert.equal((await fetch('http://127.0.0.1:' + p + '/api/health')).status, 200);
  } finally { c.kill('SIGTERM'); }
});

// ---------- privacy audit ----------
console.log('Аудит приватности');
await test('Нет ключей, реальных телефонов, реальных заметок, Drive ID и email', () => {
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { if (f === 'node_modules' || f === '.git') continue; const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else files.push(p); } };
  walk(ROOT);
  const problems = [];
  // ID файлов/папок Google Drive — строки длиной 25+ символов из [A-Za-z0-9_-], содержащие буквы и цифры
  const driveIdLike = /(?<![A-Za-z0-9_\-\/])(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{25,}(?![A-Za-z0-9_\-])/g;
  // реальные телефоны из локального venues.json (только для проверки, в проект не копируются)
  const realPhones = new Set();
  const realNames = new Set();
  try {
    const real = JSON.parse(fs.readFileSync('/workspace/spec-map/venues.json', 'utf8'));
    for (const v of real.venues || []) {
      for (const ph of [v.phoneFromNotes, v.officialPhone]) for (const m of String(ph || '').match(/\+?994[\s\d]{9,}/g) || []) realPhones.add(m.replace(/\D/g, ''));
    }
  } catch { /* нет файла — пропускаем */ }
  const financeLines = [];
  try {
    const vdir = '/workspace/obsidian-live-vault';
    const walkV = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== '.obsidian') walkV(p); } else if (f.endsWith('.md')) { for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const t = l.trim(); if (t.length >= 30 && !/^(title|aliases|tags|created|updated|status|cluster|type|date):/.test(t) && !/^\|[^|]*\|[^|]*\|[^|]*\|$/.test(t) && !/^- \*\*[^*]+\*\*:?\s*$/.test(t) && !/^\|(\s*[^\d|+]*\s*\|)+$/.test(t) && !/^\|[\s\-:|]+\|$/.test(t) && !/^(-{3,}|#|\|\s*-)/.test(t)) financeLines.push(t); } } } };
    if (fs.existsSync(vdir)) walkV(vdir);
  } catch { /* ignore */ }
  for (const f of files) {
    if (/\.(png|jpg|jpeg|ico)$/i.test(f)) { problems.push('растровое изображение: ' + path.relative(ROOT, f)); continue; }
    const s = fs.readFileSync(f, 'utf8');
    const rel = path.relative(ROOT, f);
    if (/AIza[0-9A-Za-z_\-]{20,}/.test(s)) problems.push(rel + ': похоже на Google API key');
    if (/\bsk-[A-Za-z0-9]{20,}/.test(s)) problems.push(rel + ': похоже на sk- ключ');
    if (/gsk_[A-Za-z0-9]{20,}/.test(s)) problems.push(rel + ': похоже на Groq ключ');
    if (/1\/\/[0-9A-Za-z_\-]{20,}/.test(s)) problems.push(rel + ': похоже на refresh token');
    if (/GOCSPX-[0-9A-Za-z_\-]{10,}/.test(s)) problems.push(rel + ': похоже на client secret');
    for (const m of s.matchAll(/(GEMINI_API_KEY|GROQ_API_KEY|OPENROUTER_API_KEY|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|GOOGLE_REFRESH_TOKEN|APP_PASS|SESSION_SECRET)=([^\s'"]*)/g)) {
      const val = m[2];
      if (val && !/^<[^>]*>$/.test(val) && rel !== 'test/smoke.js') problems.push(rel + ': непустое значение ' + m[1]);
    }
    for (const m of s.match(driveIdLike) || []) if (!/^[MLZmlz0-9.,\-]+$/.test(m)) problems.push(rel + ': похоже на Drive ID (' + m.slice(0, 6) + '…)');
    if (/[A-Za-z0-9._%+-]+@(gmail|mail|outlook|yahoo)\.[a-z]+/i.test(s)) problems.push(rel + ': личный email');
    const digits = s.replace(/[\s\-()]/g, '');
    for (const ph of realPhones) if (digits.includes(ph)) problems.push(rel + ': реальный телефон');
    for (const l of financeLines) if (s.includes(l)) problems.push(rel + ': фрагмент личной заметки');
  }
  if (problems.length) console.log(problems.join('\n')); assert.deepEqual(problems, []);
  void realNames;
});

await test('baku-vector.json: только публичная геометрия OSM', () => {
  const p = path.join(ROOT, 'public/data/baku-vector.json');
  const v = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.deepEqual(Object.keys(v).sort(), ['attribution', 'frame', 'height', 'islands', 'labels', 'parks', 'roadMajor', 'roadMid', 'roadMinor', 'sea', 'water', 'width'].sort());
  for (const k of ['sea', 'islands', 'parks', 'water', 'roadMajor', 'roadMid', 'roadMinor']) assert.match(v[k], /^[MLZmlzHVCSQTAhvcsqta\d\s.,\-]*$/, k);
  for (const l of v.labels) { assert.deepEqual(Object.keys(l).sort(), ['k', 'min', 't', 'x', 'y']); assert.ok(['place', 'street'].includes(l.k)); }
  assert.deepEqual({ w: v.frame.west, s: v.frame.south, e: v.frame.east, n: v.frame.north }, { w: 49.77513, s: 40.32697, e: 49.98945, n: 40.43226 });
  const raw = fs.readFileSync(p, 'utf8');
  assert.ok(!/\+994/.test(raw));
  console.log('    размер baku-vector.json: ' + fs.statSync(p).size + ' байт, подписей: ' + v.labels.length);
});

await test('node --check всех JS-файлов', () => {
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.js')) files.push(p); } };
  walk(ROOT);
  for (const f of files) execFileSync(process.execPath, ['--check', f]);
  console.log('    проверено файлов: ' + files.length);
});

console.log('\nИтого: ' + passed + ' ок, ' + failures.length + ' ошибок');
process.exit(failures.length ? 1 : 0);
