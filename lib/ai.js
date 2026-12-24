// Мультипровайдерный ИИ-движок: Gemini / Groq / OpenRouter (бесплатные тарифы).
// Ключи берутся только из переменных окружения и никогда не возвращаются клиенту.
import { applyFlavorAliases, normalizePhone, matchVenue, isoDate, bakuToday, FLAVOUR_LIST } from './spectrum.js';

const DEFAULTS = {
  gemini: 'gemini-2.5-flash',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
};

export function aiConfig(env = process.env) {
  return {
    provider: (env.AI_PROVIDER || 'auto').toLowerCase(),
    gemini: { key: env.GEMINI_API_KEY || '', model: env.GEMINI_MODEL || DEFAULTS.gemini },
    groq: { key: env.GROQ_API_KEY || '', model: env.GROQ_MODEL || DEFAULTS.groq },
    openrouter: { key: env.OPENROUTER_API_KEY || '', model: env.OPENROUTER_MODEL || DEFAULTS.openrouter },
  };
}

export function providerChain(cfg = aiConfig()) {
  const order = ['gemini', 'groq', 'openrouter'];
  if (cfg.provider !== 'auto' && order.includes(cfg.provider)) {
    return [cfg.provider, ...order.filter((p) => p !== cfg.provider)].filter((p) => cfg[p].key);
  }
  return order.filter((p) => cfg[p].key);
}

export function aiStatus(cfg = aiConfig()) {
  const chain = providerChain(cfg);
  return {
    configured: chain.length > 0,
    provider: chain[0] || null,
    model: chain[0] ? cfg[chain[0]].model : null,
    mode: cfg.provider,
    available: chain.map((p) => ({ provider: p, model: cfg[p].model })),
    keys: { gemini: Boolean(cfg.gemini.key), groq: Boolean(cfg.groq.key), openrouter: Boolean(cfg.openrouter.key) },
  };
}

export class AIError extends Error {
  constructor(message, status = 502, code = 'ai_error') { super(message); this.status = status; this.code = code; }
}

async function callGemini(p, { system, messages, json, maxTokens }) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(p.model) + ':generateContent';
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const body = {
    contents,
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    generationConfig: { temperature: json ? 0.1 : 0.6, maxOutputTokens: maxTokens || 2048, ...(json ? { responseMimeType: 'application/json' } : {}) },
  };
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': p.key }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw providerError('gemini', res.status, data.error && data.error.message);
  const cand = data.candidates && data.candidates[0];
  const text = cand && cand.content && cand.content.parts ? cand.content.parts.map((x) => x.text || '').join('') : '';
  return text;
}

async function callOpenAICompat(provider, p, { system, messages, json, maxTokens }) {
  const url = provider === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const msgs = system ? [{ role: 'system', content: system }, ...messages] : messages;
  const body = { model: p.model, messages: msgs, temperature: json ? 0.1 : 0.6, max_tokens: maxTokens || 2048 };
  if (json) body.response_format = { type: 'json_object' };
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key };
  if (provider === 'openrouter') { headers['X-Title'] = 'AMBIK'; }
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw providerError(provider, res.status, data.error && (data.error.message || data.error));
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
}

function providerError(provider, status, msg) {
  if (status === 429) return new AIError('Лимит бесплатного тарифа ' + provider + ' исчерпан (429). Попробуйте позже или подключите запасной провайдер (Groq / OpenRouter).', 429, 'ai_quota');
  if (status === 401 || status === 403) return new AIError('Ключ ' + provider + ' отклонён (' + status + '). Проверьте переменную окружения.', 502, 'ai_auth');
  if (status === 404) return new AIError('Модель ' + provider + ' не найдена (404). Укажите другую модель в переменной окружения.', 502, 'ai_model');
  return new AIError('Ошибка ' + provider + ' (' + status + ')' + (msg ? ': ' + String(msg).slice(0, 200) : ''), 502, 'ai_provider');
}

async function callProvider(provider, cfg, opts) {
  const p = cfg[provider];
  if (provider === 'gemini') return callGemini(p, opts);
  return callOpenAICompat(provider, p, opts);
}

/** Вызов с переходом на запасной провайдер при 429/ошибке. */
export async function generate(opts, cfg = aiConfig()) {
  const chain = providerChain(cfg);
  if (!chain.length) throw new AIError('ИИ не настроен: задайте GEMINI_API_KEY (или GROQ_API_KEY / OPENROUTER_API_KEY) в переменных окружения. Ручной ввод визита работает и без ИИ.', 503, 'ai_not_configured');
  let lastErr = null;
  for (const provider of chain) {
    const t0 = Date.now();
    try {
      const text = await callProvider(provider, cfg, opts);
      return { text, provider, model: cfg[provider].model, latencyMs: Date.now() - t0 };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export function extractJson(text) {
  if (!text) return null;
  let s = String(text).trim();
  s = s.replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\x60\x60\x60\s*$/, '');
  try { return JSON.parse(s); } catch { /* fallthrough */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* ignore */ } }
  return null;
}

const PARSE_SYSTEM = 'Ты — ассистент амбассадора кальянного табака Spectrum в Баку. Разбери свободный отчёт о визите/дегустации/продаже/открытой смене в строгий JSON. ' +
  'Ничего не выдумывай: если поля нет в отчёте — null или пустой массив. Координаты указывай только если они есть в отчёте. ' +
  'Образец «оставлен на ознакомление» — это НЕ оценка, он идёт в leftToTry. Линейку вкуса пиши только если она указана (КЛ/Classic, МД/Medium). ' +
  'Ответ — только JSON-объект со схемой: {"name":string,"isRepeat":boolean,"matchedVenueId":string|null,"date":string|null (YYYY-MM-DD),"area":string|null,"address":string|null,' +
  '"lat":number|null,"lon":number|null,"mapsUrl":string|null,"phone":string|null,"team":string|null,"isPika":boolean,"whoWasThere":string|null,' +
  '"tastedLiked":string[],"tastedDisliked":string[],"leftToTry":string[],"sale":boolean,"saleDetails":string|null,"objection":string|null,"objectionAnswer":string|null,' +
  '"tasks":string[],"closedTasks":string[],"taskDate":string|null,"result":"liked"|"neutral"|"disliked"|null,"planned":boolean,"summary":string,"missingFields":string[]}. ' +
  'Если заведение совпадает с одним из известных (другое написание, латиница/кириллица, филиал) — укажи matchedVenueId и isRepeat=true, если там уже были визиты. ' +
  'Дата: если в отчёте нет даты, используй дату сообщения. closedTasks — только если отчёт явно говорит, что задача выполнена.';

export async function parseVisit(text, venues, opts = {}) {
  const today = opts.today || bakuToday();
  const venueList = (venues || []).map((v) => ({ id: v.id, name: v.name, area: v.areaFromNotes || '', visits: (v.visits || []).length }));
  const user = 'Дата сообщения (Asia/Baku): ' + today + '\n\nИзвестные заведения (id — name — район — визитов):\n' +
    venueList.slice(0, 200).map((v) => v.id + ' — ' + v.name + ' — ' + v.area + ' — ' + v.visits).join('\n') +
    '\n\nИзвестные вкусы: ' + FLAVOUR_LIST.join(', ') + '\n\nОтчёт:\n' + String(text || '').slice(0, 6000);
  const out = await generate({ system: PARSE_SYSTEM, messages: [{ role: 'user', content: user }], json: true, maxTokens: 2048 });
  const parsed = extractJson(out.text);
  if (!parsed || typeof parsed !== 'object') throw new AIError('ИИ вернул ответ не в формате JSON. Попробуйте ещё раз или заполните визит вручную.', 502, 'ai_bad_json');
  return { report: postProcessReport(parsed, venues, today), provider: out.provider, model: out.model, latencyMs: out.latencyMs };
}

const toArr = (x) => (Array.isArray(x) ? x : (x ? [x] : [])).map((s) => String(s).trim()).filter(Boolean);

export function postProcessReport(p, venues, today) {
  const r = {
    name: String(p.name || '').trim(),
    isRepeat: Boolean(p.isRepeat),
    matchedVenueId: p.matchedVenueId || null,
    date: p.date || null,
    area: p.area || '',
    address: p.address || '',
    lat: p.lat ?? null, lon: p.lon ?? null,
    mapsUrl: p.mapsUrl || '',
    phone: p.phone ? normalizePhone(p.phone) : '',
    team: p.team || '',
    isPika: Boolean(p.isPika),
    whoWasThere: p.whoWasThere || '',
    tastedLiked: toArr(p.tastedLiked).map(applyFlavorAliases),
    tastedDisliked: toArr(p.tastedDisliked).map(applyFlavorAliases),
    leftToTry: toArr(p.leftToTry).map(applyFlavorAliases),
    sale: Boolean(p.sale),
    saleDetails: p.saleDetails || '',
    objection: p.objection || '',
    objectionAnswer: p.objectionAnswer || '',
    tasks: toArr(p.tasks),
    closedTasks: toArr(p.closedTasks),
    taskDate: p.taskDate || null,
    result: ['liked', 'neutral', 'disliked'].includes(p.result) ? p.result : null,
    planned: Boolean(p.planned),
    summary: p.summary || '',
    missingFields: toArr(p.missingFields),
  };
  const list = venues || [];
  let matched = r.matchedVenueId ? list.find((v) => v.id === r.matchedVenueId) : null;
  if (!matched && r.name) { const m = matchVenue(r.name, list); if (m) matched = m.venue; }
  if (matched) {
    r.matchedVenueId = matched.id;
    r.matchedVenueName = matched.name;
    if ((matched.visits || []).length && !r.planned) r.isRepeat = true;
  } else r.matchedVenueId = null;
  if (!isoDate(r.date)) { r.date = today; r.dateAssumed = true; }
  else r.date = isoDate(r.date);
  const missing = new Set(r.missingFields);
  if (!r.name) missing.add('заведение');
  if (r.dateAssumed) missing.add('дата (подставлена дата сообщения)');
  if (!r.phone) missing.add('контакт');
  if (!r.whoWasThere) missing.add('кто был');
  r.missingFields = [...missing];
  return r;
}

// Простой разбор без ИИ (запасной вариант): эвристики по ключевым словам.
export function heuristicParse(text, venues, today = bakuToday()) {
  const t = String(text || '');
  const lines = t.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const p = { tastedLiked: [], tastedDisliked: [], leftToTry: [], tasks: [], closedTasks: [] };
  const nameM = t.match(/(?:заведени[еи]|лаунж|в)\s*[:\-—]?\s*[«"]?([\p{L}\p{N}&.'\- ]{2,40}?)[»"]?(?:[,.\n(]|$)/iu);
  p.name = nameM ? nameM[1].trim() : (lines[0] || '').slice(0, 40);
  const dateM = t.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}\s+[а-я]+\s+\d{4})\b/i);
  p.date = dateM ? dateM[1] : null;
  const phoneM = t.match(/(?:\+?994|0)\s*\(?\d{2}\)?[\s\-]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}/);
  p.phone = phoneM ? phoneM[0] : null;
  const who = t.match(/(\d+\s*ЛПР)?[,\s]*(\d+\s*(?:СКМ|КМ))?/i);
  p.whoWasThere = who && (who[1] || who[2]) ? [who[1], who[2]].filter(Boolean).join(', ') : null;
  p.isPika = /pika|пика/i.test(t);
  const teamM = t.match(/команда\s+([\p{L}\d\-]+)/iu);
  p.team = teamM ? teamM[1] : null;
  p.isRepeat = /повторн/i.test(t);
  for (const sent of t.split(/(?<=[.;\n])\s*/)) {
    const low = sent.toLowerCase();
    const fl = sent.replace(/^[^:]*:\s*/, '').split(/,| и /).map((s) => s.trim().replace(/[.]$/, '')).filter((s) => s && s.length < 40);
    if (/оставлен|оставил/.test(low)) p.leftToTry.push(...fl);
    else if (/не понравил/.test(low)) p.tastedDisliked.push(...fl);
    else if (/понравил|легендарн/.test(low)) p.tastedLiked.push(...fl);
  }
  p.sale = /продаж|закуп|купил/i.test(t);
  const obj = t.match(/возражени[ея][:\s]+([^\n.]+)/i);
  p.objection = obj ? obj[1].trim() : null;
  const maps = t.match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps)\S*/i);
  p.mapsUrl = maps ? maps[0] : null;
  const gps = t.match(/\b(40\.\d{3,})\s*[, ]\s*(49\.\d{3,})\b/);
  if (gps) { p.lat = Number(gps[1]); p.lon = Number(gps[2]); }
  return postProcessReport(p, venues, today);
}

const CHAT_SYSTEM = 'Ты — Spec, личный ИИ-консультант Ильяса, амбассадора Spectrum Tobacco (кальянный табак) в Баку. ' +
  'Помогаешь с визитами в лаунжи, вкусами и миксами, работой с возражениями, планом follow-up. Отвечай по-русски, кратко и по делу. ' +
  'Опирайся на контекст ниже; если данных нет — скажи об этом, не выдумывай факты, объёмы продаж и линейки.';

export function buildContext(notes, stats, maxChars = 9000) {
  const parts = [];
  if (stats) {
    const c = stats.counters;
    parts.push('Счётчики: визитов ' + c.visits + ', заведений ' + c.venues + ', на карте ' + c.onMap + ', повторных ' + c.repeats + ', в плане ' + c.planned + '.');
    if (stats.flavourRanking && stats.flavourRanking.length) parts.push('Рейтинг вкусов (понравилось): ' + stats.flavourRanking.slice(0, 12).map((f) => f.name + ' ×' + f.count).join(', ') + '.');
    if (stats.followUpQueue && stats.followUpQueue.length) parts.push('Кого дожать: ' + stats.followUpQueue.slice(0, 8).map((f) => f.name + (f.left.length ? ' (оставлено: ' + f.left.join(', ') + ')' : '')).join('; ') + '.');
  }
  const prio = (n) => {
    const p = (n.path || n.name || '').toLowerCase();
    if (/вкус/.test(p)) return 0;
    if (/плейбук|дашборд|хаб/.test(p)) return 1;
    if (/задач|контакт|район/.test(p)) return 2;
    if (/spectrum/.test(p)) return 3;
    return 5;
  };
  const sorted = [...(notes || [])].sort((a, b) => prio(a) - prio(b));
  let size = parts.join('\n').length;
  for (const n of sorted) {
    if (prio(n) >= 5) continue;
    const chunk = '\n### ' + (n.path || n.name) + '\n' + String(n.content || '').replace(/^---[\s\S]*?---\s*/, '');
    if (size + chunk.length > maxChars) {
      const room = maxChars - size;
      if (room > 400) { parts.push(chunk.slice(0, room) + '…'); size = maxChars; }
      break;
    }
    parts.push(chunk);
    size += chunk.length;
  }
  return parts.join('\n');
}

export async function chat(messages, context) {
  const msgs = (messages || []).slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 4000) }));
  if (!msgs.length) throw new AIError('Пустое сообщение.', 400, 'ai_empty');
  const system = CHAT_SYSTEM + (context ? '\n\nКонтекст (заметки и статистика):\n' + context : '');
  const out = await generate({ system, messages: msgs, json: false, maxTokens: 1500 });
  return { reply: out.text.trim(), provider: out.provider, model: out.model, latencyMs: out.latencyMs };
}

export async function testAI() {
  const st = aiStatus();
  if (!st.configured) return { ok: false, ...st, error: 'ИИ не настроен: нет ключей GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY.' };
  try {
    const out = await generate({ system: 'Отвечай одним словом.', messages: [{ role: 'user', content: 'Ответь: ок' }], maxTokens: 20 });
    return { ok: true, provider: out.provider, model: out.model, latencyMs: out.latencyMs };
  } catch (e) {
    return { ok: false, provider: st.provider, model: st.model, error: e.message, code: e.code };
  }
}
