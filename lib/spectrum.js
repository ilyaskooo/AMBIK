// Доменная логика Spectrum: нормализация, статистика, маршруты, разнесение визита по заметкам, граф Obsidian.
// Порт ключевой логики visit_stats.py (AREA_GROUP, словарь вкусов, шкала спроса, правила подсчёта).

export const MONTHS_RU = {
  января: 1, февраля: 2, марта: 3, апреля: 4, мая: 5, июня: 6,
  июля: 7, августа: 8, сентября: 9, октября: 10, ноября: 11, декабря: 12,
};
export const MONTHS_RU_LIST = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
export const WEEKDAYS_RU = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];

export const NOTE_NAMES = {
  visits: 'Spectrum — визиты и дегустации.md',
  flavours: 'Spectrum — вкусы и обратная связь.md',
  contacts: 'Spectrum — заведения и контакты.md',
  tasks: 'Spectrum — задачи.md',
  resolved: 'Spectrum — решённые задачи.md',
};

// ---------- даты ----------
export function isoDate(text) {
  if (!text) return null;
  const t = String(text).trim().toLowerCase();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return m[3] + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0');
  m = t.match(/^(\d{1,2})\s+([а-яё]+)\s+(\d{4})$/);
  if (m && MONTHS_RU[m[2]]) return m[3] + '-' + String(MONTHS_RU[m[2]]).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0');
  return null;
}
export function ruDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return d + ' ' + MONTHS_RU_LIST[m - 1] + ' ' + y;
}
export function ddmmyyyy(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d + '.' + m + '.' + y;
}
export function ddmm(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return d + '.' + m;
}
export function weekdayHeading(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAYS_RU[wd] + ', ' + ddmmyyyy(iso);
}
export function bakuToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

// ---------- районы ----------
export const AREA_GROUP = {
  'White City (Ağ Şəhər)': 'Ağ Şəhər',
  'Ağ Şəhər': 'Ağ Şəhər',
  'Sahil, Tərgovu': 'Sahil / Tərgovu',
  'Sahil, Tərgovaya': 'Sahil / Tərgovu',
  'Renaissance Plaza, Yasamal': 'Yasamal',
  'Yasamal, Парк Мусабекова': 'Yasamal',
  'Yasamal': 'Yasamal',
  'Gənclik': 'Gənclik',
  'Genclik, inqlab': 'Gənclik',
  'Bayıl, у Bayraq meydanı': 'Bayıl',
  'Nərimanov, Əhməd Rəcəbli': 'Nərimanov',
  '2a Vungtau Street / Ukrayna dairəsi': 'Ukrayna dairəsi',
  'Nəriman Nərimanov': 'Nərimanov',
  'Nərimanov': 'Nərimanov',
  'Park Azure (Xətai)': 'Xətai',
  'Xətai': 'Xətai',
  'Port Baku Walk': 'Port Baku',
  'порт Баку': 'Port Baku',
};
function areaKey(text) {
  const t = String(text).normalize('NFD').toLowerCase().replace(/ə/g, 'e').replace(/ı/g, 'i');
  return t.replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
}
const AREA_BY_KEY = Object.fromEntries(Object.entries(AREA_GROUP).map(([k, v]) => [areaKey(k), v]));
export function normalizeArea(raw) {
  if (!raw || !String(raw).trim()) return 'не указан';
  const s = String(raw).trim();
  return AREA_GROUP[s] || AREA_BY_KEY[areaKey(s)] || s;
}

// ---------- телефоны ----------
export function normalizePhone(phone) {
  if (phone == null) return '';
  const s = String(phone).trim();
  if (!s) return '';
  const parts = s.split(/\s*(?:[,;/]|или)\s*/).filter(Boolean);
  if (parts.length > 1) return parts.map(normalizePhone).join(', ');
  let d = s.replace(/\D/g, '');
  if (d.startsWith('00994')) d = d.slice(2);
  if (d.length === 10 && d.startsWith('0')) d = '994' + d.slice(1);
  if (d.length === 9) d = '994' + d;
  if (d.length === 12 && d.startsWith('994')) {
    const n = d.slice(3);
    return '+994 ' + n.slice(0, 2) + ' ' + n.slice(2, 5) + ' ' + n.slice(5, 7) + ' ' + n.slice(7, 9);
  }
  return s;
}

// ---------- вкусы ----------
const CANON = new Map();
function addCanon(name, ...aliases) {
  for (const a of [name, ...aliases]) CANON.set(a.toLowerCase(), name);
}
addCanon('Садовое яблоко', 'яблоко');
addCanon('Садовое яблоко МД', 'md садовое яблоко', 'садовое яблоко мд', 'садовое яблоко md');
addCanon('Сочный апельсин', 'апельсин');
addCanon('Сочный апельсин МД', 'md сочный апельсин', 'сочный апельсин мд', 'сочный апельсин md');
addCanon('Драгон микс', 'dragon mix');
addCanon('Вишнёвый сок', 'вишневый сок');
addCanon('Вишнёвый сок МД', 'medium вишнёвый сок', 'вишнёвый сок мд', 'medium вишневый сок', 'вишневый сок мд');
addCanon('Jungle mix');
addCanon('Грейп сода', 'grape soda');
addCanon('Грейп сода КЛ', 'classic грейп сода', 'грейп сода кл', 'cl грейп сода');
addCanon('Грейп сода МД', 'грейп сода мд', 'md грейп сода');
addCanon('Currant crush');
addCanon('Берри дринк', 'berry drink');
addCanon('Берри дринк КЛ', 'берри дринк кл', 'berry drink кл', 'berry drink cl');
addCanon('Бразильский чай');
addCanon('Бразильский чай МД');
addCanon('Карибский ром');
addCanon('Карибский ром КЛ');
addCanon('Сладкая мята');
addCanon('Сладкая мята МД');
addCanon('Ягодный сорбет');
addCanon('Сорбет');
addCanon('Сорбет КЛ', 'сорбет cl');
addCanon('Сливочный йогурт МД', 'md сливочный йогурт');
addCanon('Дюшес');
addCanon('Дюшес КЛ', 'cl дюшес');
addCanon('Спелый банан МД', 'md банан', 'банан мд');
addCanon('Персик КЛ', 'cl персик');
addCanon('Куки милк КЛ', 'cookie & milk cl', 'cookie & milk кл', 'куки милк кл');
addCanon('Цитрусовый микс');
addCanon('Цитрусовый микс КЛ');
addCanon('Ананас маракуйя', 'ананас маракуя', 'маракуйя ананас', 'маракуя ананас');
addCanon('Ананас маракуйя МД', 'ананас маракуйя мд', 'ананас маракуя мд', 'маракуйя ананас мд');
addCanon('Папайя', 'папая');
addCanon('Папайя КЛ', 'папая кл');
addCanon('Алое сплэш', 'алоэ сплэш');
addCanon('Чёрная смородина КЛ', 'черная смородина кл');
addCanon('Энергетик');
addCanon('Ягодный морс');
addCanon('Энергетик КЛ');
addCanon('Лесные ягоды МД');
addCanon('Фруктовая жвачка МД');
addCanon('Базилик клубника КЛ');
addCanon('Спайси Пич КЛ');
addCanon('Спайси Пич', 'spicy peach');

const ALIASES = [...CANON.entries()].sort((a, b) => {
  const spec = (s) => (/мд|кл/.test(s) || /^(md |cl |medium |classic )/.test(s) ? 1 : 0);
  return b[0].length - a[0].length || spec(b[0]) - spec(a[0]);
});

export const FLAVOUR_LIST = [...new Set(CANON.values())].sort((a, b) => a.localeCompare(b, 'ru'));

// Имена для заметок Obsidian (оба написания, как принято в заметках).
const NOTE_FLAVOUR_NAMES = [
  [/^(спайси пич|spicy peach)(\s+(кл|classic|cl))?$/i, 'Spicy Peach / Спайси Пич'],
  [/^(берри дринк|berry drink)(\s+(кл|classic|cl))?$/i, 'Berry drink / Берри дринк'],
  [/^(ананас мараку[й]?я|мараку[й]?я ананас)(\s+(мд|md|medium))?$/i, 'Ананас маракуя'],
  [/^(спелый банан|банан)(\s*\(?(мд|md|medium)\)?)?$/i, 'Банан (Medium)'],
];
export function applyFlavorAliases(name) {
  if (!name) return '';
  const s = String(name).trim().replace(/\s+/g, ' ');
  for (const [re, canon] of NOTE_FLAVOUR_NAMES) {
    const m = s.match(re);
    if (m) {
      if (canon === 'Spicy Peach / Спайси Пич' && m[2]) return canon + ' (Classic)';
      if (canon === 'Berry drink / Берри дринк' && m[2]) return canon + ' (Classic)';
      if (canon === 'Ананас маракуя' && m[2]) return canon + ' (Medium)';
      return canon;
    }
  }
  return s;
}

const isAlnum = (ch) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
export function findFlavours(text) {
  if (!text) return [];
  text = String(text).replace(/[^.;]*50\s*\/\s*50[^.;]*/g, ' ');
  const low = text.toLowerCase();
  const found = [];
  const used = new Array(low.length).fill(false);
  for (const [alias, canon] of ALIASES) {
    let start = 0;
    for (;;) {
      const i = low.indexOf(alias, start);
      if (i < 0) break;
      const j = i + alias.length;
      const leftOk = i === 0 || !isAlnum(low[i - 1]);
      const rightOk = j === low.length || !isAlnum(low[j]);
      let overlap = false;
      for (let k = i; k < j; k++) if (used[k]) overlap = true;
      if (leftOk && rightOk && !overlap) {
        for (let k = i; k < j; k++) used[k] = true;
        if (!found.includes(canon)) found.push(canon);
      }
      start = i + 1;
    }
  }
  return found;
}
const dedupe = (arr) => [...new Set(arr)];

export function extractVisit(summary) {
  const liked = [], disliked = [], left = [];
  summary = String(summary || '');
  if (/не могу давать вердикт/i.test(summary)) return { liked, disliked, left };
  const parts = summary.trim().split(/(?<=[.;])\s+/).map((p) => p.trim()).filter(Boolean);
  for (const sent of parts) {
    const low = sent.toLowerCase();
    if (/50\s*\/\s*50/.test(sent)) continue;
    if (low.includes('под запрос')) continue;
    if (low.includes('не раскрылся')) continue;
    if (/не понравил/.test(low) && !low.includes('вердикт')) { disliked.push(...findFlavours(sent)); continue; }
    if (/оставлен/.test(low) && !low.includes('углях')) { left.push(...findFlavours(sent)); continue; }
    if (/понравил|легендарно|без слов|всё понравилось|все понравилось|курили:/.test(low)) liked.push(...findFlavours(sent));
  }
  return { liked: dedupe(liked), disliked: dedupe(disliked), left: dedupe(left) };
}

function visitResult(summary, liked, explicit) {
  if (['liked', 'neutral', 'disliked'].includes(explicit)) return explicit;
  const low = String(summary || '').toLowerCase();
  if (low.includes('нейтрал')) return 'neutral';
  if (liked.length || /(?<!не )понравил|легендарн|без слов|всё понравилось|все понравилось/.test(low)) return 'liked';
  if (/не понравил/.test(low)) return 'disliked';
  return null;
}
const RESULT_RANK = { liked: 3, neutral: 2, disliked: 1 };

export function venueTeam(venue) {
  const note = venue.note || '';
  let isPika;
  if (typeof venue.pika === 'boolean') isPika = venue.pika;
  else isPika = /(?<![Нн]е )Pika/.test((venue.name || '') + ' ' + note);
  let team = venue.team || '';
  if (!team && isPika) {
    const m = note.match(/команда\s+([^.;,]+)/);
    team = m ? m[1].trim() : '';
  }
  return { isPika: Boolean(isPika), team };
}

export function demandLevel(visits, likedMentions) {
  const score = 2 * visits + likedMentions;
  if (score < 3) return null;
  if (score <= 5) return 1;
  if (score <= 8) return 2;
  if (score <= 11) return 3;
  if (score <= 15) return 4;
  return 5;
}
export const DEMAND_RULE = 'Шкала спроса от 1 до 5: 2 балла за каждый визит плюс 1 балл за каждый понравившийся вкус в отчётах; это не продажи. Меньше 3 баллов — «мало данных».';

const truthySale = (s) => s === true || (typeof s === 'string' && s.trim() !== '' && !/^(нет|no|false)$/i.test(s.trim()));

export function venueStats(venue) {
  const likedAll = [], dislikedAll = [], leftAll = [];
  const visits = Array.isArray(venue.visits) ? venue.visits : [];
  const results = [], dates = [], timeline = [];
  let hasSale = truthySale(venue.sale);
  for (const vis of visits) {
    const summary = vis.summary || '';
    let { liked, disliked, left } = extractVisit(summary);
    if (Array.isArray(vis.liked)) liked = dedupe([...liked, ...vis.liked]);
    if (Array.isArray(vis.disliked)) disliked = dedupe([...disliked, ...vis.disliked]);
    if (Array.isArray(vis.left)) left = dedupe([...left, ...vis.left]);
    timeline.push({ d: isoDate(vis.date) || '', date: vis.date || '', summary, liked, disliked, left, result: vis.result || null, sale: vis.sale || null });
    likedAll.push(...liked); dislikedAll.push(...disliked); leftAll.push(...left);
    const res = visitResult(summary, liked, vis.result);
    if (res) results.push(res);
    const d = isoDate(vis.date);
    if (d) dates.push(d);
    if (truthySale(vis.sale)) hasSale = true;
  }
  const best = results.length ? results.reduce((a, b) => (RESULT_RANK[b] > RESULT_RANK[a] ? b : a)) : null;
  const { isPika, team } = venueTeam(venue);
  const counts = new Map();
  for (const n of likedAll) counts.set(n, (counts.get(n) || 0) + 1);
  const visited = venue.status === 'visited';
  const nvis = visited ? visits.length : 0;
  return {
    likedFlavours: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    likedMentions: likedAll.length,
    dislikedFlavours: dedupe(dislikedAll),
    leftFlavours: dedupe(leftAll),
    demandScore: visited ? 2 * nvis + likedAll.length : null,
    demandLevel: visited ? demandLevel(nvis, likedAll.length) : null,
    areaGroup: normalizeArea(venue.areaFromNotes),
    isPika, team,
    result: visited ? best : null,
    hasSale,
    visitDates: visited ? [...dates].sort() : [],
    timeline: visited ? timeline : [],
  };
}

export function hasPoint(v) {
  return typeof v.lat === 'number' && typeof v.lon === 'number' && Number.isFinite(v.lat) && Number.isFinite(v.lon);
}

export function computeStats(venues, today = bakuToday()) {
  const list = Array.isArray(venues) ? venues : (venues && venues.venues) || [];
  let visits = 0, visitedCount = 0, onMap = 0, planned = 0, sales = 0;
  const byDay = new Map(), byTeam = new Map(), byDistrict = new Map(), flav = new Map(), flavDis = new Map(), flavLeft = new Map();
  const extras = {};
  const follow = [];
  for (const v of list) {
    const st = venueStats(v);
    extras[v.id] = st;
    const vs = Array.isArray(v.visits) ? v.visits : [];
    visits += vs.length;
    if (v.status === 'visited') visitedCount++;
    if (v.status === 'planned') planned++;
    if (hasPoint(v)) onMap++;
    if (st.hasSale) sales++;
    for (const d of st.visitDates) byDay.set(d, (byDay.get(d) || 0) + 1);
    if (v.status === 'visited') {
      const tk = st.isPika ? ('Pika' + (st.team ? ' · ' + st.team : '')) : 'Не Pika';
      const t = byTeam.get(tk) || { team: tk, venues: 0, visits: 0, sales: 0 };
      t.venues++; t.visits += vs.length; if (st.hasSale) t.sales++;
      byTeam.set(tk, t);
      const dk = st.areaGroup;
      const dd = byDistrict.get(dk) || { district: dk, venues: 0, visits: 0 };
      dd.venues++; dd.visits += vs.length;
      byDistrict.set(dk, dd);
      for (const f of st.likedFlavours) flav.set(f.name, (flav.get(f.name) || 0) + f.count);
      for (const f of st.dislikedFlavours) flavDis.set(f, (flavDis.get(f) || 0) + 1);
      for (const f of st.leftFlavours) flavLeft.set(f, (flavLeft.get(f) || 0) + 1);
      const last = st.visitDates.length ? st.visitDates[st.visitDates.length - 1] : null;
      if (!st.hasSale && (st.result === 'liked' || st.leftFlavours.length)) {
        follow.push({
          id: v.id, name: v.name, demandScore: st.demandScore || 0, demandLevel: st.demandLevel,
          lastVisit: last, daysSince: last ? daysBetween(last, today) : null,
          liked: st.likedFlavours.map((x) => x.name), left: st.leftFlavours, result: st.result,
          isPika: st.isPika, team: st.team, phone: normalizePhone(v.phoneFromNotes || v.officialPhone || ''),
          bring: bringFor(st),
        });
      }
    }
  }
  follow.sort((a, b) => (b.demandScore - a.demandScore) || String(a.lastVisit || '9999').localeCompare(String(b.lastVisit || '9999')));
  const rank = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru')).map(([name, count]) => ({ name, count }));
  const flavourRanking = rank(flav);
  const top = flavourRanking.slice(0, 5).map((x) => x.name);
  return {
    counters: { visits, venues: visitedCount, onMap, repeats: visits - visitedCount, planned },
    extras: { sales, total: list.length, demandRule: DEMAND_RULE, today, venues: extras },
    byDay: [...byDay.entries()].sort().map(([date, count]) => ({ date, count })),
    byTeam: [...byTeam.values()].sort((a, b) => b.visits - a.visits),
    byDistrict: [...byDistrict.values()].sort((a, b) => b.venues - a.venues || a.district.localeCompare(b.district)),
    flavourRanking,
    dislikedRanking: rank(flavDis),
    leftRanking: rank(flavLeft),
    followUpQueue: follow,
    bringSuggestions: top,
  };
}

function bringFor(st) {
  const out = [];
  for (const f of st.likedFlavours) out.push(f.name);
  for (const f of st.leftFlavours) if (!out.includes(f)) out.push(f);
  return out.slice(0, 6);
}

// ---------- маршруты ----------
export function haversineKm(a, b) {
  const R = 6371.0088;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function pathLen(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += haversineKm(pts[i - 1], pts[i]);
  return s;
}

// Открытый маршрут: старт фиксирован, если задан. 2-opt по сегментам.
function twoOpt(points, fixedStart) {
  let best = points.slice();
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 200) {
    improved = false;
    for (let i = fixedStart ? 1 : 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = best.slice(0, i).concat(best.slice(i, k + 1).reverse(), best.slice(k + 1));
        if (pathLen(cand) + 1e-9 < pathLen(best)) { best = cand; improved = true; }
      }
    }
  }
  return best;
}

export function googleMapsUrl(points) {
  if (!points.length) return '';
  const fmt = (p) => p.lat.toFixed(6) + ',' + p.lon.toFixed(6);
  if (points.length === 1) return 'https://www.google.com/maps/search/?api=1&query=' + fmt(points[0]);
  const origin = fmt(points[0]);
  const dest = fmt(points[points.length - 1]);
  const wp = points.slice(1, -1).map(fmt);
  let url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + origin + '&destination=' + dest;
  if (wp.length) url += '&waypoints=' + wp.join('|');
  return url;
}

export function splitRoute(points, maxPoints = 11) {
  const parts = [];
  if (points.length <= maxPoints) return points.length ? [points.slice()] : [];
  let i = 0;
  while (i < points.length - 1) {
    const chunk = points.slice(i, i + maxPoints);
    parts.push(chunk);
    i += maxPoints - 1; // конец части = начало следующей
  }
  return parts;
}

/**
 * planRoute(venues, startPoint)
 * venues — выбранные точки (объекты с lat/lon) или их id; startPoint — {lat, lon} или null.
 */
export function planRoute(venues, startPoint = null) {
  const stops = (venues || []).filter(hasPoint).map((v) => ({ id: v.id, name: v.name, lat: v.lat, lon: v.lon }));
  const unplaced = (venues || []).filter((v) => !hasPoint(v)).map((v) => ({ id: v.id, name: v.name }));
  const start = startPoint && hasPoint(startPoint) ? { id: '__start__', name: startPoint.name || 'Старт', lat: startPoint.lat, lon: startPoint.lon } : null;
  let order = [];
  const pool = stops.slice();
  let cur = start || pool.shift();
  if (cur && !start) order.push(cur);
  while (pool.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const d = haversineKm(cur, pool[i]);
      if (d < bd) { bd = d; bi = i; }
    }
    cur = pool.splice(bi, 1)[0];
    order.push(cur);
  }
  const full = start ? [start, ...order] : order;
  const optimized = twoOpt(full, Boolean(start));
  const legs = [];
  for (let i = 1; i < optimized.length; i++) legs.push(Math.round(haversineKm(optimized[i - 1], optimized[i]) * 100) / 100);
  const distanceKm = Math.round(legs.reduce((a, b) => a + b, 0) * 100) / 100;
  const parts = splitRoute(optimized, 11);
  return {
    start: start ? { lat: start.lat, lon: start.lon, name: start.name } : null,
    order: optimized.filter((p) => p.id !== '__start__'),
    points: optimized,
    legsKm: legs,
    distanceKm,
    unplaced,
    mapsLinks: parts.map((p, idx) => ({ part: idx + 1, points: p.length, url: googleMapsUrl(p), names: p.map((x) => x.name) })),
  };
}

// ---------- сопоставление заведений ----------
export function normName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .replace(/\(.*?\)/g, ' ')
    .replace(/—.*$/, ' ')
    .replace(/[«»"'\x60]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
export function slugify(s) {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ə: 'e', ı: 'i', ş: 's', ç: 'c', ğ: 'g', ö: 'o', ü: 'u' };
  const base = String(s || '').toLowerCase().replace(/\(.*?\)/g, '').split('').map((ch) => (map[ch] !== undefined ? map[ch] : ch)).join('');
  return base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'venue';
}
export function matchVenue(name, venues) {
  const n = normName(name);
  if (!n) return null;
  let best = null, bestScore = 0;
  for (const v of venues || []) {
    for (const cand of [v.name, v.shortName]) {
      const c = normName(cand);
      if (!c) continue;
      let score = 0;
      if (c === n) score = 1;
      else if (c.length >= 3 && n.length >= 3 && (c.includes(n) || n.includes(c))) score = 0.8;
      else {
        const aw = new Set(c.split(' ')), bw = new Set(n.split(' '));
        const inter = [...aw].filter((w) => bw.has(w) && w.length > 2).length;
        if (inter) score = (0.6 * inter) / Math.max(aw.size, bw.size) + 0.1;
      }
      if (score > bestScore) { bestScore = score; best = v; }
    }
  }
  return bestScore >= 0.6 ? { venue: best, score: bestScore } : null;
}

// ---------- добавление визита в venues.json ----------
export function buildVisitSummary(r) {
  const bits = [];
  if (r.isRepeat) bits.push('Повторный визит.');
  if (r.whoWasThere) bits.push(String(r.whoWasThere).replace(/\.$/, '') + '.');
  if (r.tastedLiked && r.tastedLiked.length) bits.push('Понравилось: ' + r.tastedLiked.join(', ') + '.');
  if (r.tastedDisliked && r.tastedDisliked.length) bits.push('Не понравилось: ' + r.tastedDisliked.join(', ') + '.');
  if (r.leftToTry && r.leftToTry.length) bits.push('Оставлен на ознакомление: ' + r.leftToTry.join(', ') + '.');
  if (r.objection) bits.push('Возражение: ' + String(r.objection).replace(/\.$/, '') + '.');
  if (r.summary && !bits.length) bits.push(String(r.summary));
  return bits.join(' ').trim();
}

export function applyVisitToVenues(doc, report) {
  const out = JSON.parse(JSON.stringify(doc && Array.isArray(doc.venues) ? doc : { venues: [] }));
  const r = normalizeReport(report);
  const iso = r.dateIso;
  const dateText = iso ? ruDate(iso) : (r.dateUnknownNote || 'дата уточняется');
  let venue = null;
  if (r.matchedVenueId) venue = out.venues.find((v) => v.id === r.matchedVenueId) || null;
  if (!venue) { const m = matchVenue(r.name, out.venues); if (m) venue = m.venue; }
  const visit = { date: dateText, summary: buildVisitSummary(r) };
  if (r.result) visit.result = r.result;
  if (r.sale) visit.sale = r.saleDetails || true;
  let action;
  if (venue) {
    if (!venue.visits) venue.visits = [];
    const dup = venue.visits.some((x) => (isoDate(x.date) || x.date) === (iso || dateText) && String(x.summary || '').trim() === visit.summary);
    if (dup) action = 'duplicate';
    else {
      if (!r.planned) venue.visits.push(visit);
      action = venue.status === 'planned' ? 'planned-visited' : 'repeat';
    }
    if (venue.status === 'planned' && !dup && !r.planned) venue.status = 'visited';
    if (r.phone && !venue.phoneFromNotes) venue.phoneFromNotes = r.phone;
    if (r.sale) venue.sale = true;
    // Повтор не двигает существующую точку; координаты ставим только если точки не было.
    if (!hasPoint(venue) && r.lat != null && r.lon != null) {
      venue.lat = r.lat; venue.lon = r.lon;
      venue.confidence = r.confidence || 'approximate';
      venue.accuracyLabel = venue.confidence === 'exact' ? 'точно' : 'прибл.';
    }
  } else {
    let id = slugify(r.name), n = 2;
    while (out.venues.some((v) => v.id === id)) id = slugify(r.name) + '-' + n++;
    const pt = r.lat != null && r.lon != null;
    venue = {
      id, name: r.name, shortName: r.name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), kind: r.kind || 'лаунж', status: r.planned ? 'planned' : 'visited',
      areaFromNotes: r.area || '', address: r.address || '',
      lat: pt ? r.lat : null, lon: pt ? r.lon : null,
      confidence: pt ? (r.confidence || 'approximate') : null,
      coordSource: pt ? (r.mapsUrl ? 'link' : 'report') : null,
      accuracyLabel: pt ? ((r.confidence || 'approximate') === 'exact' ? 'точно' : 'прибл.') : 'точка не найдена',
      positionNote: '', mapsUrl: r.mapsUrl || '', mapsQuery: '',
      phoneFromNotes: r.phone || null, officialPhone: null, contactName: null,
      visits: r.planned ? [] : [visit],
      note: r.isPika ? ('Pika' + (r.team ? ', команда ' + r.team : '')) : '',
    };
    if (r.isPika) venue.pika = true;
    if (r.team) venue.team = r.team;
    if (r.sale) venue.sale = true;
    out.venues.push(venue);
    action = r.planned ? 'planned' : 'new';
  }
  out.updated = bakuToday();
  return { doc: out, venue, action, visit };
}

// ---------- нормализация отчёта ----------
const arr = (x) => (Array.isArray(x) ? x : (x ? [x] : [])).map((s) => String(s).trim()).filter(Boolean);
export function normalizeReport(rep) {
  const r = { ...(rep || {}) };
  r.name = String(r.name || '').trim();
  r.dateIso = isoDate(r.date) || null;
  r.phone = r.phone ? normalizePhone(r.phone) : '';
  r.tastedLiked = arr(r.tastedLiked).map(applyFlavorAliases);
  r.tastedDisliked = arr(r.tastedDisliked).map(applyFlavorAliases);
  r.leftToTry = arr(r.leftToTry).map(applyFlavorAliases);
  r.tasks = arr(r.tasks).map((t) => t.replace(/^- \[[ x]\]\s*/i, ''));
  r.closedTasks = arr(r.closedTasks).map((t) => t.replace(/^- \[[ x]\]\s*/i, ''));
  r.lat = r.lat === '' || r.lat == null || !Number.isFinite(Number(r.lat)) ? null : Number(r.lat);
  r.lon = r.lon === '' || r.lon == null || !Number.isFinite(Number(r.lon)) ? null : Number(r.lon);
  if (r.lat != null && (r.lat < -90 || r.lat > 90)) r.lat = null;
  if (r.lon != null && (r.lon < -180 || r.lon > 180)) r.lon = null;
  r.isPika = Boolean(r.isPika);
  r.sale = Boolean(r.sale);
  r.isRepeat = Boolean(r.isRepeat);
  r.planned = Boolean(r.planned);
  r.objection = r.objection ? String(r.objection).trim() : '';
  r.whoWasThere = r.whoWasThere ? String(r.whoWasThere).trim() : '';
  return r;
}

// ---------- markdown helpers ----------
export function setUpdated(md, today) {
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(md)) {
    const end = md.indexOf('\n---', 4);
    const head = md.slice(0, end);
    const rest = md.slice(end);
    if (/^updated:.*$/m.test(head)) return head.replace(/^updated:.*$/m, 'updated: ' + today) + rest;
    return head + '\nupdated: ' + today + rest;
  }
  return md;
}

function findNote(notes, fileName) {
  return (notes || []).find((n) => (n.path || n.name || '').split('/').pop() === fileName) || null;
}

function sectionRange(lines, heading) {
  const start = lines.findIndex((l) => l.trim() === '## ' + heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break; }
  return { start, end };
}
function h2Sections(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) if (/^## /.test(lines[i])) out.push({ i, title: lines[i].replace(/^## /, '').trim() });
  return out;
}
function trimTrailingBlank(lines, from, to) {
  let e = to;
  while (e > from && lines[e - 1].trim() === '') e--;
  return e;
}

function venueHeadingMatches(h, name) {
  const a = normName(h.replace(/^### /, ''));
  const b = normName(name);
  return Boolean(a && b && (a === b || a.startsWith(b + ' ') || a.includes(b)));
}

function visitBlock(r, repeat) {
  let head = '### ' + r.name;
  if (r.isPika) head += ' (Pika' + (r.team ? ', команда ' + r.team : '') + ')';
  if (repeat) head += ' — повторный визит';
  else if (r.sale && !r.tastedLiked.length && !r.tastedDisliked.length) head += ' — продажа';
  if (!r.dateIso) head += ' (дата уточняется)';
  const L = [head, ''];
  L.push('- **Тип:** ' + (r.isPika ? 'заведение (кальянный сервис — аутсорс-сеть Pika' + (r.team ? ', команда ' + r.team : '') + ')' : (r.kind || 'заведение')));
  if (r.address || r.area) L.push('- **Адрес:** ' + [r.address, r.area && !(r.address || '').includes(r.area) ? r.area : ''].filter(Boolean).join(', '));
  L.push('- **Контакт:** ' + (r.phone || 'не указан'));
  if (r.whoWasThere) L.push('- **Кто был:** ' + r.whoWasThere);
  if (r.lat != null && r.lon != null) L.push('- **Точка входа:** ' + r.lat + ', ' + r.lon + (r.accuracyM ? ' (±' + r.accuracyM + ' м)' : ''));
  const taste = [];
  for (const f of r.tastedLiked) taste.push('  - ' + f + ' — понравилось');
  for (const f of r.tastedDisliked) taste.push('  - ' + f + ' — не понравилось');
  if (taste.length) { L.push('- **Дегустация:**'); L.push(...taste); }
  if (r.leftToTry.length) L.push('- **Оставил на ознакомление:** ' + r.leftToTry.join(', '));
  if (r.sale) L.push('- **Продажа:** ' + (r.saleDetails || 'да') + (/объ[её]м/i.test(r.saleDetails || '') ? '' : ' Объём уточняется.'));
  if (r.objection) L.push('- **Возражение:** ' + r.objection + (r.objectionAnswer ? ' Ответ: ' + r.objectionAnswer : ''));
  if (r.mapsUrl) L.push('- **Карта:** [Google Maps](' + r.mapsUrl + ')');
  if (r.noteExtra) L.push('- **Пометка:** ' + r.noteExtra);
  return L;
}

function editVisits(md, r, warnings) {
  const lines = md.split('\n');
  const iso = r.dateIso;
  const dayHeading = iso ? ruDate(iso) : 'Дата уточняется';
  const range = sectionRange(lines, dayHeading);
  let repeat = Boolean(r.isRepeat);
  if (!repeat) repeat = lines.some((l) => /^### /.test(l) && venueHeadingMatches(l, r.name));
  if (range) {
    for (let i = range.start + 1; i < range.end; i++) {
      if (/^### /.test(lines[i]) && venueHeadingMatches(lines[i], r.name)) {
        warnings.push('В «визитах» уже есть блок «' + lines[i].replace(/^### /, '') + '» за ' + dayHeading + ' — дубль не создаётся. Если это дополнение к визиту, допишите его в редакторе Obsidian.');
        return { md, changed: false, duplicate: true, repeat };
      }
    }
  }
  const block = visitBlock(r, repeat);
  if (range) {
    const at = trimTrailingBlank(lines, range.start, range.end);
    lines.splice(at, 0, '', ...block);
  } else {
    const secs = h2Sections(lines);
    let insertAt = lines.length;
    const unknown = secs.find((s) => s.title === 'Дата уточняется');
    const nextStep = secs.find((s) => s.title === 'Следующий шаг');
    if (iso) {
      const dated = secs.filter((s) => isoDate(s.title));
      const later = dated.find((s) => isoDate(s.title) > iso);
      if (later) insertAt = later.i;
      else if (unknown) insertAt = unknown.i;
      else if (nextStep) insertAt = nextStep.i;
      else if (dated.length) {
        const last = dated[dated.length - 1];
        const next = secs.find((s) => s.i > last.i);
        insertAt = next ? next.i : lines.length;
      }
    } else if (unknown) {
      const nx = secs.find((s) => s.i > unknown.i);
      insertAt = nx ? nx.i : lines.length;
    } else if (nextStep) insertAt = nextStep.i;
    const before = trimTrailingBlank(lines, 0, insertAt);
    lines.splice(before, insertAt - before, '', '## ' + dayHeading, '', ...block, '');
  }
  return { md: lines.join('\n'), changed: true, repeat };
}

function flavourMatches(line, flavour) {
  const m = line.match(/^- \*\*(.+?)\*\*/);
  if (!m) return false;
  const head = m[1].toLowerCase();
  const keys = [];
  const base = flavour.replace(/\s*\(.*?\)\s*/g, '').toLowerCase();
  for (const part of base.split('/')) if (part.trim().length > 2) keys.push(part.trim());
  return keys.some((k) => head.includes(k));
}

function editFlavours(md, r) {
  const lines = md.split('\n');
  let changed = false;
  const venue = r.name;
  const dd = r.dateIso ? ddmm(r.dateIso) : 'дата уточняется';
  const addEntry = (flavour, text) => {
    const idx = lines.findIndex((l) => /^- \*\*/.test(l) && flavourMatches(l, flavour));
    const entry = venue + ' ' + dd + ' — ' + text;
    if (idx >= 0) {
      if (lines[idx].includes(entry)) return;
      lines[idx] = lines[idx].replace(/[;\s]*$/, '') + '; ' + entry;
      changed = true;
      return;
    }
    const sec = sectionRange(lines, 'Остальные вкусы');
    const line = '- **' + flavour + ':** ' + entry;
    if (sec) lines.splice(trimTrailingBlank(lines, sec.start, sec.end), 0, line);
    else lines.push('', '## Остальные вкусы', '', line);
    changed = true;
  };
  for (const f of r.tastedLiked) addEntry(f, 'понравилось');
  for (const f of r.tastedDisliked) addEntry(f, 'не понравилось');
  for (const f of r.leftToTry) addEntry(f, 'оставлен на ознакомление');
  if (r.objection) {
    const line = '- **' + venue + ' (' + dd + ').** Возражение: ' + r.objection + (r.objectionAnswer ? ' Ответ: ' + r.objectionAnswer : '');
    if (!lines.some((l) => l.trim() === line)) {
      const sec = sectionRange(lines, 'Возражения и выводы');
      if (sec) lines.splice(trimTrailingBlank(lines, sec.start, sec.end), 0, line);
      else lines.push('', '## Возражения и выводы', '', line);
      changed = true;
    }
  }
  if (r.dateIso) {
    const i = lines.findIndex((l) => /Сводка по вкусам из отчётов/.test(l));
    if (i >= 0) {
      const m = lines[i].match(/(\d{2}\.\d{2})[–-](\d{2}\.\d{2})\.(\d{4})/);
      if (m) {
        const toIso = (dm, y) => y + '-' + dm.slice(3) + '-' + dm.slice(0, 2);
        if (r.dateIso > toIso(m[2], m[3])) {
          lines[i] = lines[i].replace(m[0], m[1] + '–' + ddmm(r.dateIso) + '.' + r.dateIso.slice(0, 4));
          changed = true;
        }
      }
    }
  }
  return { md: lines.join('\n'), changed };
}

function editContacts(md, r, repeat) {
  const lines = md.split('\n');
  let changed = false;
  const sec = sectionRange(lines, 'Где уже был');
  const dateCell = r.dateIso ? ddmmyyyy(r.dateIso) : 'уточняется';
  const type = r.isPika ? ('Pika' + (r.team ? ', команда ' + r.team : '')) : (r.kind || 'заведение');
  const who = [r.whoWasThere, r.sale ? 'продажа' : ''].filter(Boolean).join('; ');
  if (sec) {
    let rowIdx = -1;
    for (let i = sec.start + 1; i < sec.end; i++) {
      if (!/^\|/.test(lines[i]) || /^\|\s*-/.test(lines[i])) continue;
      const cells = lines[i].split('|').map((c) => c.trim());
      if (cells[1] && !/^Заведение$/.test(cells[1]) && venueHeadingMatches('### ' + cells[1], r.name)) { rowIdx = i; break; }
    }
    if (rowIdx >= 0) {
      const cells = lines[rowIdx].split('|');
      const visitCell = (cells[5] || '').trim();
      if (!visitCell.split(/,\s*/).includes(dateCell)) {
        cells[5] = ' ' + (visitCell ? visitCell + ', ' + dateCell : dateCell) + ' ';
        if (r.phone && /не указан/.test(cells[4] || '')) cells[4] = ' ' + r.phone + ' ';
        if (who) cells[6] = ' ' + ((cells[6] || '').trim() ? (cells[6] || '').trim() + '; ' + (repeat ? dateCell + ': ' : '') + who : who) + ' ';
        lines[rowIdx] = cells.join('|');
        changed = true;
      }
    } else if (!r.planned) {
      let last = sec.start;
      for (let i = sec.start + 1; i < sec.end; i++) if (/^\|/.test(lines[i])) last = i;
      const row = '| ' + [r.name, type, [r.address, r.area].filter(Boolean).join(', ') || 'не указан', r.phone || 'не указан', dateCell, who || ''].join(' | ') + ' |';
      if (last === sec.start) lines.splice(sec.start + 1, 0, '| Заведение | Тип | Адрес | Контакт | Визит | Кто был / заметки |', '| --- | --- | --- | --- | --- | --- |', row);
      else lines.splice(last + 1, 0, row);
      changed = true;
    }
  }
  if (r.isPika && !repeat) {
    const p = lines.findIndex((l) => /^## Pika/.test(l));
    if (p >= 0) {
      let end = lines.length;
      for (let i = p + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break; }
      const exists = lines.slice(p, end).some((l) => normName(l).includes(normName(r.name)));
      if (!exists) {
        lines.splice(trimTrailingBlank(lines, p, end), 0, '- ' + r.name + (r.team ? ' — команда ' + r.team : '') + (r.phone ? ' — ' + r.phone : ''));
        changed = true;
      }
    }
  }
  if (r.tasks.length) {
    const p = lines.findIndex((l) => /^## С кем связаться/.test(l));
    if (p >= 0) {
      let end = lines.length;
      for (let i = p + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break; }
      let last = p;
      for (let i = p + 1; i < end; i++) if (/^\|/.test(lines[i])) last = i;
      const exists = lines.slice(p, end).some((l) => /^\|/.test(l) && normName(l.split('|')[1]).includes(normName(r.name)));
      if (!exists && last > p + 1) {
        lines.splice(last + 1, 0, '| ' + [r.name, r.phone || 'не указан', r.taskDate ? ddmmyyyy(isoDate(r.taskDate)) : 'без даты', r.tasks.join('; ')].join(' | ') + ' |');
        changed = true;
      }
    }
  }
  return { md: lines.join('\n'), changed };
}

function headingIso(heading) {
  const m = heading.match(/(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? m[3] + '-' + m[2] + '-' + m[1] : null;
}

function insertUnderDayHeading(lines, heading, item) {
  const range = sectionRange(lines, heading);
  if (range) {
    lines.splice(trimTrailingBlank(lines, range.start, range.end), 0, item);
    return;
  }
  const iso = headingIso(heading);
  const secs = h2Sections(lines);
  let at = lines.length;
  if (iso) {
    const later = secs.find((s) => { const h = headingIso(s.title); return h && h > iso; });
    const nodate = secs.find((s) => s.title === 'Без даты');
    if (later) at = later.i; else if (nodate) at = nodate.i;
  }
  const before = trimTrailingBlank(lines, 0, at);
  lines.splice(before, at - before, '', '## ' + heading, '', item, '');
}

function editTasks(md, r) {
  const lines = md.split('\n');
  let changed = false;
  for (const t of r.tasks) {
    const text = r.name && !t.toLowerCase().includes(r.name.toLowerCase()) ? r.name + ': ' + t : t;
    if (lines.some((l) => /^- \[ \]/.test(l) && normName(l.replace(/^- \[ \]/, '')) === normName(text))) continue;
    const taskIso = isoDate(r.taskDate) || null;
    insertUnderDayHeading(lines, taskIso ? weekdayHeading(taskIso) : 'Без даты', '- [ ] ' + text);
    changed = true;
  }
  return { md: lines.join('\n'), changed };
}

function editResolved(tasksMd, resolvedMd, r, today) {
  const tLines = tasksMd.split('\n');
  const rLines = resolvedMd.split('\n');
  let tChanged = false, rChanged = false;
  for (const c of r.closedTasks) {
    const key = normName(c);
    const idx = tLines.findIndex((l) => /^- \[ \]/.test(l) && key && normName(l.replace(/^- \[ \]/, '')).includes(key));
    let text = c;
    if (idx >= 0) {
      text = tLines[idx].replace(/^- \[ \]\s*/, '');
      tLines.splice(idx, 1);
      tChanged = true;
    }
    const doneIso = isoDate(r.doneDate) || r.dateIso || today;
    const note = r.dateIso && doneIso !== r.dateIso ? ' (выполнено ' + ddmm(doneIso) + ', сообщено ' + ddmm(r.dateIso) + ')' : '';
    insertUnderDayHeading(rLines, weekdayHeading(doneIso), '- [x] ' + text + note);
    rChanged = true;
  }
  if (tChanged) {
    for (let i = tLines.length - 1; i >= 0; i--) {
      if (/^## /.test(tLines[i])) {
        let j = i + 1;
        while (j < tLines.length && tLines[j].trim() === '') j++;
        if (j >= tLines.length || /^## /.test(tLines[j])) {
          let k = i;
          while (k > 0 && tLines[k - 1].trim() === '') k--;
          tLines.splice(k, j - k);
        }
      }
    }
  }
  return { tasksMd: tLines.join('\n'), resolvedMd: rLines.join('\n'), tChanged, rChanged };
}

function snippetDiff(oldMd, newMd) {
  const a = oldMd.split('\n'), b = newMd.split('\n');
  const n = a.length, m = b.length;
  // LCS по строкам (заметки небольшие)
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const added = [], removed = [], view = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { view.push({ t: 'ctx', line: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { removed.push(a[i]); view.push({ t: 'del', line: a[i] }); i++; }
    else { added.push(b[j]); view.push({ t: 'add', line: b[j] }); j++; }
  }
  while (i < n) { removed.push(a[i]); view.push({ t: 'del', line: a[i] }); i++; }
  while (j < m) { added.push(b[j]); view.push({ t: 'add', line: b[j] }); j++; }
  // компактный вид: только изменённые строки с 1 строкой контекста
  const keep = new Array(view.length).fill(false);
  view.forEach((v, k) => { if (v.t !== 'ctx') { keep[k] = true; if (k > 0) keep[k - 1] = true; if (k < view.length - 1) keep[k + 1] = true; } });
  const compact = [];
  let gap = false;
  view.forEach((v, k) => {
    if (keep[k]) { compact.push(v); gap = false; }
    else if (!gap) { compact.push({ t: 'gap', line: '…' }); gap = true; }
  });
  return {
    oldSnippet: removed.join('\n'),
    newSnippet: added.join('\n'),
    addedLines: added,
    removedLines: removed,
    diff: compact.filter((v, k) => !(v.t === 'gap' && (k === 0 || k === compact.length - 1))),
  };
}

/**
 * previewVisitFiling(parsedReport, existingNotes, opts)
 * existingNotes: [{ fileId, path, content, modifiedTime }]
 */
export function previewVisitFiling(parsedReport, existingNotes, opts = {}) {
  const today = opts.today || bakuToday();
  const r = normalizeReport(parsedReport);
  const warnings = [];
  const edits = [];
  if (!r.name) warnings.push('Не указано название заведения.');
  const notes = existingNotes || [];
  const nVisits = findNote(notes, NOTE_NAMES.visits);
  const nFlav = findNote(notes, NOTE_NAMES.flavours);
  const nCont = findNote(notes, NOTE_NAMES.contacts);
  const nTasks = findNote(notes, NOTE_NAMES.tasks);
  const nRes = findNote(notes, NOTE_NAMES.resolved);
  const push = (note, oldMd, newMd, extra = {}) => {
    const changed = oldMd !== newMd;
    const finalMd = changed ? setUpdated(newMd, today) : newMd;
    edits.push({ fileId: note.fileId, path: note.path || note.name, baseModifiedTime: note.modifiedTime || null, changed, updatedMarkdown: finalMd, ...snippetDiff(oldMd, finalMd), ...extra });
  };
  let repeat = Boolean(r.isRepeat);
  if (nVisits) {
    const res = editVisits(nVisits.content || '', r, warnings);
    if (res.repeat) repeat = true;
    push(nVisits, nVisits.content || '', res.md, { duplicate: Boolean(res.duplicate) });
  } else warnings.push('Не найдена заметка «' + NOTE_NAMES.visits + '».');
  if (nFlav) { const res = editFlavours(nFlav.content || '', r); push(nFlav, nFlav.content || '', res.md); }
  else warnings.push('Не найдена заметка «' + NOTE_NAMES.flavours + '».');
  if (nCont) { const res = editContacts(nCont.content || '', r, repeat); push(nCont, nCont.content || '', res.md); }
  else warnings.push('Не найдена заметка «' + NOTE_NAMES.contacts + '».');
  if (nTasks) {
    let tMd = nTasks.content || '';
    tMd = editTasks(tMd, r).md;
    let resMd = nRes ? (nRes.content || '') : '';
    let rChanged = false;
    if (r.closedTasks.length && nRes) {
      const e = editResolved(tMd, resMd, r, today);
      tMd = e.tasksMd; resMd = e.resolvedMd; rChanged = e.rChanged;
    } else if (r.closedTasks.length) warnings.push('Не найдена заметка «' + NOTE_NAMES.resolved + '» — закрытые задачи не перенесены.');
    push(nTasks, nTasks.content || '', tMd);
    if (nRes) push(nRes, nRes.content || '', rChanged ? resMd : (nRes.content || ''));
  } else if (r.tasks.length || r.closedTasks.length) warnings.push('Не найдена заметка «' + NOTE_NAMES.tasks + '».');

  for (const e of edits) {
    const base = e.path.split('/').pop();
    if (base !== NOTE_NAMES.tasks && base !== NOTE_NAMES.resolved && e.addedLines.some((l) => /^\s*- \[[ xX]\]/.test(l))) {
      warnings.push('Обнаружен чекбокс вне задач в ' + base);
    }
  }
  const missing = [];
  if (!r.name) missing.push('заведение');
  if (!r.dateIso) missing.push('дата');
  if (!r.phone) missing.push('контакт');
  if (!r.whoWasThere) missing.push('кто был');
  if (!r.tastedLiked.length && !r.tastedDisliked.length && !r.leftToTry.length && !r.sale) missing.push('вкусы / дегустация');
  return { report: r, repeat, edits, warnings, missingFields: missing, today };
}

// ---------- граф Obsidian ----------
const FENCE = /\x60\x60\x60[^]*?\x60\x60\x60/g;
const INLINE = /\x60[^\x60\\n]*\x60/g;

export function parseFrontmatter(md) {
  const src = String(md || '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { data: {}, body: src };
  const data = {};
  let curKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) {
      curKey = kv[1];
      const val = kv[2].trim();
      if (val === '') data[curKey] = [];
      else if (/^\[.*\]$/.test(val)) data[curKey] = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      else data[curKey] = val.replace(/^['"]|['"]$/g, '');
    } else {
      const li = line.match(/^\s*-\s+(.*)$/);
      if (li && curKey) {
        if (!Array.isArray(data[curKey])) data[curKey] = data[curKey] ? [data[curKey]] : [];
        data[curKey].push(li[1].trim().replace(/^['"]|['"]$/g, ''));
      }
    }
  }
  return { data, body: src.slice(m[0].length) };
}

export function extractWikilinks(md) {
  const out = [];
  const body = String(md || '').replace(FENCE, ' ').replace(INLINE, ' ');
  const re = /!?\[\[([^\]\n]+?)\]\]/g;
  let m;
  while ((m = re.exec(body))) {
    let target = m[1];
    let alias = null;
    const bar = target.indexOf('|');
    if (bar >= 0) { alias = target.slice(bar + 1).trim(); target = target.slice(0, bar); }
    target = target.split('#')[0].trim();
    if (target) out.push({ target, alias });
  }
  return out;
}

export function extractTags(md) {
  const { data, body } = parseFrontmatter(md);
  const tags = new Set();
  const ft = data.tags;
  for (const t of Array.isArray(ft) ? ft : (ft ? String(ft).split(',') : [])) if (String(t).trim()) tags.add(String(t).trim().replace(/^#/, ''));
  const clean = body.replace(FENCE, ' ').replace(INLINE, ' ');
  const re = /(^|\s)#([\p{L}\p{N}_\/-]*\p{L}[\p{L}\p{N}_\/-]*)/gu;
  let m;
  while ((m = re.exec(clean))) tags.add(m[2]);
  return [...tags];
}

const baseName = (p) => String(p || '').split('/').pop().replace(/\.md$/i, '');

export function buildObsidianGraph(notes, opts = {}) {
  const list = (notes || []).filter((n) => /\.md$/i.test(n.path || n.name || ''));
  const nodes = [];
  const byKey = new Map();
  for (const n of list) {
    const path = n.path || n.name;
    const folder = path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
    const { data } = parseFrontmatter(n.content || '');
    const node = {
      id: n.fileId || path, fileId: n.fileId || null, path, label: baseName(path), folder: folder || '(корень)',
      group: folder ? folder.split('/')[0] : '(корень)',
      tags: extractTags(n.content || ''), aliases: Array.isArray(data.aliases) ? data.aliases : (data.aliases ? [data.aliases] : []),
      updated: data.updated || null, out: 0, in: 0, degree: 0, backlinks: [], links: [],
    };
    nodes.push(node);
    const keys = [baseName(path).toLowerCase(), path.replace(/\.md$/i, '').toLowerCase(), ...node.aliases.map((a) => String(a).toLowerCase())];
    for (const k of keys) if (!byKey.has(k)) byKey.set(k, node);
  }
  const edgeMap = new Map();
  const unresolved = new Map();
  for (const n of list) {
    const srcId = n.fileId || (n.path || n.name);
    const src = nodes.find((x) => x.id === srcId);
    for (const l of extractWikilinks(n.content || '')) {
      const key = l.target.replace(/\.md$/i, '').toLowerCase();
      let tgt = byKey.get(key) || byKey.get(key.split('/').pop());
      if (!tgt) {
        if (!opts.includeUnresolved) continue;
        if (!unresolved.has(key)) unresolved.set(key, { id: 'unresolved:' + key, label: l.target, folder: '(нет заметки)', group: '(нет заметки)', unresolved: true, tags: [], out: 0, in: 0, degree: 0, backlinks: [], links: [] });
        tgt = unresolved.get(key);
      }
      if (tgt === src) continue;
      const ek = src.id + '→' + tgt.id;
      if (!edgeMap.has(ek)) edgeMap.set(ek, { source: src.id, target: tgt.id, alias: l.alias || null, count: 0 });
      edgeMap.get(ek).count++;
    }
  }
  const all = [...nodes, ...unresolved.values()];
  const idx = new Map(all.map((n) => [n.id, n]));
  for (const e of edgeMap.values()) {
    const s = idx.get(e.source), t = idx.get(e.target);
    s.out++; t.in++;
    s.links.push(t.id);
    t.backlinks.push({ id: s.id, label: s.label });
  }
  for (const n of all) n.degree = n.in + n.out;
  const groups = [...new Set(all.map((n) => n.group))].map((g) => ({ name: g, count: all.filter((n) => n.group === g).length }));
  return { nodes: all, edges: [...edgeMap.values()], groups, stats: { notes: nodes.length, links: edgeMap.size } };
}
