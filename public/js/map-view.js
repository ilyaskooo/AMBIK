import { api } from './api.js';
import { esc, toast, sheet, fmtDate, venueColor, mapsLink, STATUS_COLORS, STATUS_LABELS, DEMAND_COLORS, debounce } from './util.js';
import { appState, loadVenues, invalidate, go } from './app.js';

const PLAN_KEY = 'spectrum-map-plan-v1';
let vectorPromise = null;
const loadVector = () => (vectorPromise ||= fetch('/data/baku-vector.json').then((r) => r.json()));

function mercY(lat) { return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)); }
export function project(lat, lon, frame, W, H) {
  const x = ((lon - frame.west) / (frame.east - frame.west)) * W;
  const y = ((mercY(frame.north) - mercY(lat)) / (mercY(frame.north) - mercY(frame.south))) * H;
  return { x, y };
}
export function unproject(x, y, frame, W, H) {
  const lon = frame.west + (x / W) * (frame.east - frame.west);
  const my = mercY(frame.north) - (y / H) * (mercY(frame.north) - mercY(frame.south));
  const lat = (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180 / Math.PI;
  return { lat, lon };
}

function planLoad() { try { return JSON.parse(localStorage.getItem(PLAN_KEY) || '{}'); } catch { return {}; } }
function planSave(p) { try { localStorage.setItem(PLAN_KEY, JSON.stringify(p)); } catch {} }

const hasPoint = (v) => typeof v.lat === 'number' && typeof v.lon === 'number';
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '');

export async function renderMap(view) {
  const data = await loadVenues();
  const vec = await loadVector();
  const frame = vec.frame || { west: 49.77513, south: 40.32697, east: 49.98945, north: 40.43226 };
  const VW = vec.width, VH = vec.height;
  let venues = data.venues || [];
  let stats = data.stats;
  let ex = stats.extras.venues;
  const numbers = new Map();
  venues.filter(hasPoint).forEach((v, i) => numbers.set(v.id, i + 1));

  const ui = { sub: 'map', q: '', chip: 'all', from: '', to: '', colorMode: 'status', heat: false, selected: null };
  const plan = Object.assign({ ids: [], start: null, startId: '' }, planLoad());
  const hashPlan = (location.hash.match(/plan=([^&]+)/) || [])[1];
  if (hashPlan) { plan.ids = decodeURIComponent(hashPlan).split(',').filter(Boolean); planSave(plan); history.replaceState(null, '', '#/map'); }

  view.innerHTML =
    '<div class="row between" style="margin-bottom:10px"><div class="seg" id="subTabs">' +
    [['map', 'Карта'], ['follow', 'Кого дожать'], ['plan', 'План на день'], ['stats', 'Аналитика']].map(([k, l]) => '<button data-sub="' + k + '">' + l + '</button>').join('') +
    '</div><button class="btn sm primary" id="btnAddVisit">+ Визит</button></div>' +
    (data.source !== 'drive' ? '<div class="warn small">Демо — Obsidian не подключён' + (data.source === 'demo' ? ': показаны вымышленные демо-данные' : ': данные импортированы в память') + '.</div>' : '') +
    '<div id="subView"></div>';

  view.querySelector('#btnAddVisit').addEventListener('click', () => visitModal());
  const sub = view.querySelector('#subView');
  const setSub = (s) => { ui.sub = s; view.querySelectorAll('#subTabs button').forEach((b) => b.classList.toggle('on', b.dataset.sub === s)); draw(); };
  view.querySelectorAll('#subTabs button').forEach((b) => b.addEventListener('click', () => setSub(b.dataset.sub)));

  async function reload() {
    const d = await loadVenues(true);
    venues = d.venues || [];
    stats = d.stats;
    ex = stats.extras.venues;
    numbers.clear();
    venues.filter(hasPoint).forEach((v, i) => numbers.set(v.id, i + 1));
    draw();
  }

  // ---------- filtering ----------
  function filtered() {
    const q = norm(ui.q);
    return venues.filter((v) => {
      const e = ex[v.id] || {};
      if (q) {
        const hay = norm([v.name, v.shortName, v.areaFromNotes, v.address, v.note, v.phoneFromNotes, e.team, ...(v.visits || []).map((x) => x.summary)].join(' '));
        if (!hay.includes(q)) return false;
      }
      switch (ui.chip) {
        case 'pika': if (!e.isPika) return false; break;
        case 'nopika': if (e.isPika) return false; break;
        case 'sale': if (!e.hasSale) return false; break;
        case 'liked': if (e.result !== 'liked' || v.status !== 'visited') return false; break;
        case 'neutral': if (e.result !== 'neutral') return false; break;
        case 'planned': if (v.status !== 'planned') return false; break;
      }
      if (ui.from || ui.to) {
        const ds = e.visitDates || [];
        if (!ds.some((d) => (!ui.from || d >= ui.from) && (!ui.to || d <= ui.to))) return false;
      }
      return true;
    });
  }

  // ---------- map ----------
  let mapCtl = null;
  function drawMap() {
    sub.innerHTML =
      '<div class="card" style="padding:10px"><input type="search" id="q" placeholder="Поиск: заведение, район, вкус, телефон…" value="' + esc(ui.q) + '">' +
      '<div class="chips" id="chips" style="margin-top:8px">' +
      [['all', 'Все'], ['pika', 'Pika'], ['nopika', 'Не Pika'], ['sale', 'Продажа'], ['liked', 'Понравилось'], ['neutral', 'Нейтрально'], ['planned', 'В плане']].map(([k, l]) => '<button class="chip' + (ui.chip === k ? ' on' : '') + '" data-chip="' + k + '">' + l + '</button>').join('') +
      '</div><div class="row" style="margin-top:8px"><label class="small muted">Период <input type="date" id="from" value="' + ui.from + '" style="width:auto;padding:5px"></label><label class="small muted">— <input type="date" id="to" value="' + ui.to + '" style="width:auto;padding:5px"></label>' +
      '<button class="btn sm" id="near">📍 Рядом со мной</button></div></div>' +
      '<div class="map-wrap" id="mapWrap"><svg id="mapSvg" preserveAspectRatio="xMidYMid meet"></svg><div class="map-markers" id="markers"></div>' +
      '<div class="map-ctl"><button id="zin" title="Крупнее">+</button><button id="zout" title="Мельче">−</button><button id="zall" class="wide">Вся карта</button></div>' +
      '<div class="map-attr">' + esc(vec.attribution || '© OpenStreetMap contributors') + '</div></div>' +
      '<div class="row between" style="margin-top:8px"><div class="seg" id="colorMode"><button data-cm="status">По статусу</button><button data-cm="demand">По спросу</button></div><label class="small"><input type="checkbox" id="heat"' + (ui.heat ? ' checked' : '') + '> тепловая подсветка</label></div>' +
      '<div class="legend" id="legend"></div>' +
      '<div class="card" style="margin-top:10px"><div class="row between"><h3>Список (<span id="listCount"></span>)</h3></div><div class="list" id="vlist"></div></div>';

    sub.querySelector('#q').addEventListener('input', debounce((e) => { ui.q = e.target.value; refreshMap(); }, 150));
    sub.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => { ui.chip = b.dataset.chip; sub.querySelectorAll('[data-chip]').forEach((x) => x.classList.toggle('on', x === b)); refreshMap(); }));
    sub.querySelector('#from').addEventListener('change', (e) => { ui.from = e.target.value; refreshMap(); });
    sub.querySelector('#to').addEventListener('change', (e) => { ui.to = e.target.value; refreshMap(); });
    sub.querySelectorAll('#colorMode button').forEach((b) => b.addEventListener('click', () => { ui.colorMode = b.dataset.cm; refreshMap(); }));
    sub.querySelector('#heat').addEventListener('change', (e) => { ui.heat = e.target.checked; refreshMap(); });
    sub.querySelector('#near').addEventListener('click', nearMe);
    setupMap();
    refreshMap();
  }

  function setupMap() {
    const wrap = sub.querySelector('#mapWrap');
    const svg = sub.querySelector('#mapSvg');
    const markers = sub.querySelector('#markers');
    const labels = (vec.labels || []).map((l) => ({ ...l }));
    svg.innerHTML =
      '<defs><radialGradient id="heatG"><stop offset="0" stop-color="#d9a441" stop-opacity=".55"/><stop offset="1" stop-color="#d9a441" stop-opacity="0"/></radialGradient></defs>' +
      '<rect x="-20000" y="-20000" width="60000" height="60000" fill="#0f1a26"/>' +
      '<path d="' + vec.sea + '" fill="#0f1a26"/>' +
      (vec.islands ? '<path d="' + vec.islands + '" fill="#141b27"/>' : '') +
      '<rect id="landBg" x="0" y="0" width="' + VW + '" height="' + VH + '" fill="#141b27" style="mix-blend-mode:normal" opacity="0"/>' +
      '<path d="' + vec.parks + '" fill="#16291f"/>' +
      '<path d="' + vec.water + '" fill="#0f1a26"/>' +
      '<path id="rMinor" d="' + vec.roadMinor + '" fill="none" stroke="#232d3f" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path id="rMid" d="' + vec.roadMid + '" fill="none" stroke="#2f3a50" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path id="rMajor" d="' + vec.roadMajor + '" fill="none" stroke="#4a5670" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<g id="heatLayer"></g><g id="routeLayer"></g>' +
      '<g id="labelLayer">' + labels.map((l, i) => '<text data-li="' + i + '" x="' + l.x + '" y="' + l.y + '" fill="' + (l.k === 'place' ? '#9aa6bd' : '#6f7b92') + '" text-anchor="middle" font-weight="' + (l.k === 'place' ? '600' : '400') + '" style="paint-order:stroke" stroke="#0b0e14" stroke-width="3">' + esc(l.t) + '</text>').join('') + '</g>';

    const state = { cx: VW / 2, cy: VH / 2, z: 1 };
    mapCtl = { state, wrap, svg, markers, update };

    function viewBoxSize() {
      const r = wrap.getBoundingClientRect();
      const aspect = r.width / r.height;
      let w = VW / state.z, h = w / aspect;
      if (h > VH / state.z && aspect < VW / VH) { /* keep */ }
      return { w, h, rw: r.width, rh: r.height };
    }

    function update() {
      const { w, h, rw } = viewBoxSize();
      state.cx = Math.max(Math.min(state.cx, VW), 0);
      state.cy = Math.max(Math.min(state.cy, VH), 0);
      svg.setAttribute('viewBox', (state.cx - w / 2) + ' ' + (state.cy - h / 2) + ' ' + w + ' ' + h);
      const scale = rw / w; // px per vector unit
      svg.querySelector('#rMajor').setAttribute('stroke-width', 3.2 / scale);
      svg.querySelector('#rMid').setAttribute('stroke-width', 2 / scale);
      const minor = svg.querySelector('#rMinor');
      minor.setAttribute('stroke-width', 1.1 / scale);
      minor.style.display = state.z >= 3 ? '' : 'none';
      svg.querySelectorAll('#labelLayer text').forEach((t) => {
        const l = labels[+t.dataset.li];
        const show = l.k === 'place' ? state.z >= (l.min || 1) : state.z >= (l.min || 5);
        t.style.display = show ? '' : 'none';
        t.setAttribute('font-size', (l.k === 'place' ? 13 : 11) / scale);
        t.setAttribute('stroke-width', 3 / scale);
      });
      placeMarkers(scale);
    }

    function toScreen(x, y) {
      const { w, h, rw, rh } = viewBoxSize();
      return { sx: ((x - (state.cx - w / 2)) / w) * rw, sy: ((y - (state.cy - h / 2)) / h) * rh };
    }
    mapCtl.toScreen = toScreen;
    mapCtl.viewBoxSize = viewBoxSize;

    const pointers = new Map();
    let lastDist = 0, moved = false, lastTap = 0;
    const toVec = (clientX, clientY) => {
      const r = wrap.getBoundingClientRect();
      const { w, h } = viewBoxSize();
      return { x: state.cx - w / 2 + ((clientX - r.left) / r.width) * w, y: state.cy - h / 2 + ((clientY - r.top) / r.height) * h, px: clientX - r.left, py: clientY - r.top };
    };
    mapCtl.toVec = toVec;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.mk') || e.target.closest('.map-ctl')) return;
      wrap.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      if (pointers.size === 2) { const [a, b] = [...pointers.values()]; lastDist = Math.hypot(a.x - b.x, a.y - b.y); }
    });
    wrap.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const { w, rw } = viewBoxSize();
      const k = w / rw;
      if (pointers.size === 1) {
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
        if (state.z > 1 || true) { state.cx -= dx * k; state.cy -= dy * k; update(); }
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (lastDist) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / lastDist);
        lastDist = d;
        moved = true;
      }
    });
    const up = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      lastDist = 0;
      if (!moved && !e.target.closest('.mk')) {
        const now = Date.now();
        if (now - lastTap < 300) zoomAt(e.clientX, e.clientY, 2);
        lastTap = now;
      }
    };
    wrap.addEventListener('pointerup', up);
    wrap.addEventListener('pointercancel', up);
    wrap.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.2 : 1 / 1.2); }, { passive: false });

    function zoomAt(clientX, clientY, f) {
      const before = toVec(clientX, clientY);
      state.z = Math.max(1, Math.min(20, state.z * f));
      const after = toVec(clientX, clientY);
      state.cx += before.x - after.x;
      state.cy += before.y - after.y;
      update();
    }
    mapCtl.zoomAt = zoomAt;
    mapCtl.focus = (v, z = 6) => {
      if (!hasPoint(v)) return;
      const p = project(v.lat, v.lon, frame, VW, VH);
      state.cx = p.x; state.cy = p.y; state.z = Math.max(state.z, z);
      update();
    };
    sub.querySelector('#zin').addEventListener('click', () => { const r = wrap.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.6); });
    sub.querySelector('#zout').addEventListener('click', () => { const r = wrap.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.6); });
    sub.querySelector('#zall').addEventListener('click', () => { state.z = 1; state.cx = VW / 2; state.cy = VH / 2; update(); });
    mapCtl.resize = () => update();
    window.addEventListener('resize', mapCtl.resize);
    update();
  }

  function refreshMap() {
    if (!sub.querySelector('#mapWrap')) return;
    sub.querySelectorAll('#colorMode button').forEach((b) => b.classList.toggle('on', b.dataset.cm === ui.colorMode));
    const list = filtered();
    sub.querySelector('#listCount').textContent = list.length;
    sub.querySelector('#vlist').innerHTML = list.map((v) => {
      const e = ex[v.id] || {};
      return '<div class="item" data-id="' + esc(v.id) + '"><span class="mk" style="position:static;transform:none;flex:0 0 auto;background:' + venueColor(v, e, ui.colorMode) + '" >' + (numbers.get(v.id) || '·') + '</span>' +
        '<div class="grow"><div class="t">' + esc(v.name) + '</div><div class="small muted">' + esc(e.areaGroup || '') + (v.status === 'planned' ? ' · в плане' : ' · визитов: ' + (v.visits || []).length) + (e.isPika ? ' · Pika' + (e.team ? ' ' + esc(e.team) : '') : '') + (hasPoint(v) ? '' : ' · без точки') + '</div></div>' +
        (e.hasSale ? '<span class="badge violet">продажа</span>' : '') + '</div>';
    }).join('') || '<div class="muted small">Ничего не найдено</div>';
    sub.querySelectorAll('#vlist .item').forEach((it) => it.addEventListener('click', () => openVenue(it.dataset.id)));
    const legend = sub.querySelector('#legend');
    legend.innerHTML = (ui.colorMode === 'status'
      ? [['sale', 'Продажа'], ['liked', 'Понравилось'], ['neutral', 'Нейтрально'], ['disliked', 'Не понравилось'], ['planned', 'В плане'], ['tasting', 'Дегустация / нет данных']].map(([k, l]) => '<span><i style="background:' + STATUS_COLORS[k] + '"></i>' + l + '</span>').join('')
      : [0, 1, 2, 3, 4, 5].map((k) => '<span><i style="background:' + DEMAND_COLORS[k] + '"></i>' + (k ? 'спрос ' + k : 'мало данных') + '</span>').join('')) +
      '<span><i style="background:#555"></i>сплошное кольцо — точно</span><span><i class="dashed" style="background:#555"></i>пунктир — прибл.</span>';
    if (mapCtl) mapCtl.update();
  }

  function placeMarkers() {
    if (!mapCtl) return;
    const { markers, state } = mapCtl;
    const list = filtered().filter(hasPoint);
    const pts = list.map((v) => { const p = project(v.lat, v.lon, frame, VW, VH); const s = mapCtl.toScreen(p.x, p.y); return { v, ...p, ...s }; });
    // heat
    const heat = mapCtl.svg.querySelector('#heatLayer');
    heat.innerHTML = ui.heat ? pts.map((p) => { const e = ex[p.v.id] || {}; const r = 120 + 60 * (e.demandLevel || 0); return '<circle cx="' + p.x + '" cy="' + p.y + '" r="' + r + '" fill="url(#heatG)"/>'; }).join('') : '';
    // route line
    const routeLayer = mapCtl.svg.querySelector('#routeLayer');
    const routePts = plan.ids.map((id) => venues.find((v) => v.id === id)).filter((v) => v && hasPoint(v));
    routeLayer.innerHTML = '';
    // clustering
    const clusters = [];
    const doCluster = state.z < 12;
    for (const p of pts) {
      let c = null;
      if (doCluster && p.v.id !== ui.selected) c = clusters.find((cl) => !cl.pinned && Math.hypot(cl.sx - p.sx, cl.sy - p.sy) < 30);
      if (c) { c.items.push(p); c.sx = c.items.reduce((a, b) => a + b.sx, 0) / c.items.length; c.sy = c.items.reduce((a, b) => a + b.sy, 0) / c.items.length; }
      else clusters.push({ sx: p.sx, sy: p.sy, items: [p], pinned: p.v.id === ui.selected });
    }
    const showLabels = state.z >= 4;
    markers.innerHTML = clusters.map((cl, i) => {
      if (cl.items.length > 1) return '<div class="mk cluster" data-cl="' + i + '" style="left:' + cl.sx + 'px;top:' + cl.sy + 'px">' + cl.items.length + '</div>';
      const p = cl.items[0];
      const e = ex[p.v.id] || {};
      const inRoute = plan.ids.includes(p.v.id);
      return '<div class="mk' + (p.v.confidence === 'approximate' ? ' approx' : '') + (ui.selected === p.v.id ? ' sel' : '') + (inRoute ? ' route' : '') + '" data-id="' + esc(p.v.id) + '" style="left:' + p.sx + 'px;top:' + p.sy + 'px;background:' + venueColor(p.v, e, ui.colorMode) + '">' + (numbers.get(p.v.id) || '') +
        (showLabels ? '<span class="lbl">' + esc(p.v.shortName || p.v.name) + '</span>' : '') + '</div>';
    }).join('');
    mapCtl.clusters = clusters;
    markers.querySelectorAll('.mk[data-id]').forEach((m) => m.addEventListener('click', (e) => { e.stopPropagation(); ui.selected = m.dataset.id; openVenue(m.dataset.id); mapCtl.update(); }));
    markers.querySelectorAll('.mk[data-cl]').forEach((m) => m.addEventListener('click', (e) => {
      e.stopPropagation();
      const cl = mapCtl.clusters[+m.dataset.cl];
      const r = mapCtl.wrap.getBoundingClientRect();
      mapCtl.state.z = Math.min(20, mapCtl.state.z * 2.2);
      mapCtl.update();
      void r; void cl;
    }));
  }

  function nearMe() {
    if (!navigator.geolocation) return toast('Геолокация недоступна', 'err');
    toast('Определяю местоположение…');
    navigator.geolocation.getCurrentPosition((pos) => {
      const me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const d = (v) => Math.hypot((v.lat - me.lat) * 111, (v.lon - me.lon) * 85);
      const near = venues.filter(hasPoint).map((v) => ({ v, km: d(v) })).sort((a, b) => a.km - b.km).slice(0, 8);
      plan.me = me;
      if (mapCtl) mapCtl.focus({ lat: me.lat, lon: me.lon }, 4);
      sheet('<h2>Рядом со мной</h2><div class="small muted">Местоположение никуда не отправляется.</div><div class="list" style="margin-top:8px">' +
        near.map((n) => '<div class="item" data-id="' + esc(n.v.id) + '"><div class="grow"><div class="t">' + esc(n.v.name) + '</div><div class="small muted">≈ ' + n.km.toFixed(2) + ' км по прямой</div></div></div>').join('') + '</div>',
      (el, close) => el.querySelectorAll('.item').forEach((it) => it.addEventListener('click', () => { close(); openVenue(it.dataset.id); })));
    }, () => toast('Не удалось получить геолокацию', 'err'), { enableHighAccuracy: true, timeout: 10000 });
  }

  // ---------- venue sheet ----------
  function bringFor(e) {
    const out = [...(e.likedFlavours || []).map((f) => f.name)];
    for (const f of e.leftFlavours || []) if (!out.includes(f)) out.push(f);
    if (out.length < 3) for (const f of stats.bringSuggestions || []) if (!out.includes(f)) out.push(f);
    return out.slice(0, 6);
  }

  function openVenue(id) {
    const v = venues.find((x) => x.id === id);
    if (!v) return;
    const e = ex[id] || {};
    ui.selected = id;
    const acc = !hasPoint(v) ? '<span class="badge">без точки на карте</span>' : v.confidence === 'exact' ? '<span class="badge green">точно' + (v.accuracyLabel ? ' · ' + esc(v.accuracyLabel) : '') + '</span>' : '<span class="badge gold">прибл.' + (v.accuracyLabel ? ' · ' + esc(v.accuracyLabel) : '') + '</span>';
    const phone = v.phoneFromNotes || v.officialPhone || '';
    const tl = (e.timeline && e.timeline.length ? e.timeline : (v.visits || []).map((x) => ({ date: x.date, summary: x.summary, liked: [], disliked: [], left: [] })));
    const inPlan = plan.ids.includes(id);
    sheet('<div class="row between"><h2 style="margin:0">' + esc(v.name) + '</h2>' + acc + '</div>' +
      '<div class="row small" style="margin:6px 0 10px">' + (v.status === 'planned' ? '<span class="badge" style="color:#5aa9ff">в плане</span>' : '') + (e.hasSale ? '<span class="badge violet">продажа</span>' : '') + (e.isPika ? '<span class="badge gold">Pika' + (e.team ? ' · ' + esc(e.team) : '') + '</span>' : '') +
      (e.result ? '<span class="badge">' + esc(STATUS_LABELS[e.result] || e.result) + '</span>' : '') + (e.demandLevel ? '<span class="badge">спрос ' + e.demandLevel + '/5</span>' : '') + '</div>' +
      '<div class="small">' + (v.areaFromNotes ? '<div><b>Район:</b> ' + esc(v.areaFromNotes) + (e.areaGroup && e.areaGroup !== v.areaFromNotes ? ' (' + esc(e.areaGroup) + ')' : '') + '</div>' : '') +
      (v.address ? '<div><b>Адрес:</b> ' + esc(v.address) + '</div>' : '') +
      (phone ? '<div><b>Контакт:</b> <a href="tel:' + esc(phone.replace(/[^\d+]/g, '')) + '">' + esc(phone) + '</a></div>' : '') +
      (v.contactName ? '<div><b>Контактное лицо:</b> ' + esc(v.contactName) + '</div>' : '') +
      (v.note ? '<div><b>Заметка:</b> ' + esc(v.note) + '</div>' : '') + '</div>' +
      '<div class="row" style="margin:10px 0"><a class="btn sm" target="_blank" rel="noopener noreferrer" href="' + esc(mapsLink(v)) + '">Google Maps ↗</a>' +
      '<button class="btn sm" id="planToggle">' + (inPlan ? '✓ В плане на день' : '+ В план на день') + '</button>' +
      '<button class="btn sm primary" id="repeatVisit">' + (v.status === 'planned' ? '+ Визит' : '+ Повторный визит') + '</button></div>' +
      '<h3>Что везти</h3><div class="chips">' + (bringFor(e).map((f) => '<span class="chip">' + esc(f) + '</span>').join('') || '<span class="muted small">нет данных</span>') + '</div>' +
      ((e.leftFlavours || []).length ? '<div class="small" style="margin-top:6px"><b>Оставлено на ознакомление:</b> ' + esc(e.leftFlavours.join(', ')) + '</div>' : '') +
      ((e.dislikedFlavours || []).length ? '<div class="small"><b>Не понравилось:</b> ' + esc(e.dislikedFlavours.join(', ')) + '</div>' : '') +
      '<h3 style="margin-top:12px">Таймлайн визитов</h3>' +
      (tl.length ? '<div class="list">' + tl.map((t) => '<div class="item" style="cursor:default"><div class="grow"><div class="t small">' + esc(t.date || fmtDate(t.d)) + (t.sale ? ' · <span class="badge violet">продажа</span>' : '') + '</div><div class="small">' + esc(t.summary || '') + '</div>' +
        (t.liked && t.liked.length ? '<div class="small muted">👍 ' + esc(t.liked.join(', ')) + '</div>' : '') + '</div></div>').join('') + '</div>' : '<div class="muted small">Визитов пока нет</div>'),
    (el, close) => {
      el.querySelector('#planToggle').addEventListener('click', (ev) => {
        if (plan.ids.includes(id)) plan.ids = plan.ids.filter((x) => x !== id); else plan.ids.push(id);
        planSave(plan);
        ev.target.textContent = plan.ids.includes(id) ? '✓ В плане на день' : '+ В план на день';
      });
      el.querySelector('#repeatVisit').addEventListener('click', () => {
        close();
        appState.pendingVisit = { name: v.name, matchedVenueId: v.id, isRepeat: (v.visits || []).length > 0, area: v.areaFromNotes || '', address: v.address || '', isPika: e.isPika, team: e.team || '' };
        go('spec');
      });
    });
  }

  // ---------- manual visit modal ----------
  function visitModal(prefill = {}) {
    sheet('<h2>+ Визит</h2><div class="small muted">Работает без ИИ. Перед сохранением покажет предпросмотр изменений карты и заметок.</div>' +
      '<div class="grid2" style="margin-top:8px">' +
      '<label class="f"><span>Заведение *</span><input type="text" data-k="name" list="venueNames" value="' + esc(prefill.name || '') + '"><datalist id="venueNames">' + venues.map((v) => '<option value="' + esc(v.name) + '">').join('') + '</datalist></label>' +
      '<label class="f"><span>Дата</span><input type="date" data-k="date" value="' + new Date().toISOString().slice(0, 10) + '"></label>' +
      '<label class="f"><span>Район</span><input type="text" data-k="area"></label><label class="f"><span>Адрес</span><input type="text" data-k="address"></label>' +
      '<label class="f"><span>Контакт</span><input type="text" data-k="phone" placeholder="+994 XX XXX XX XX"></label><label class="f"><span>Кто был</span><input type="text" data-k="whoWasThere" placeholder="1 ЛПР, 2 КМ"></label>' +
      '<label class="f"><span>Широта</span><input type="text" data-k="lat"></label><label class="f"><span>Долгота</span><input type="text" data-k="lon"></label>' +
      '</div>' +
      '<label class="f"><span>Понравилось (через запятую)</span><input type="text" data-k="tastedLiked"></label>' +
      '<label class="f"><span>Не понравилось</span><input type="text" data-k="tastedDisliked"></label>' +
      '<label class="f"><span>Оставлено на ознакомление</span><input type="text" data-k="leftToTry"></label>' +
      '<label class="f"><span>Возражение</span><input type="text" data-k="objection"></label>' +
      '<label class="f"><span>Детали продажи</span><input type="text" data-k="saleDetails"></label>' +
      '<label class="f"><span>Новые задачи (через «;»)</span><input type="text" data-k="tasks"></label>' +
      '<div class="row" style="gap:14px;margin:4px 0 10px"><label><input type="checkbox" data-k="isRepeat"> Повторный</label><label><input type="checkbox" data-k="isPika"> Pika</label><label><input type="checkbox" data-k="sale"> Продажа</label><label><input type="checkbox" data-k="planned"> Только в план</label>' +
      '<label class="small"><input type="checkbox" data-k="exact"> точка точная (GPS)</label></div>' +
      '<div class="row"><button class="btn" id="mGeo">📍 Мои координаты</button><button class="btn primary" id="mNext">Предпросмотр</button></div><div id="mMsg"></div>',
    (el, close) => {
      const get = () => {
        const r = {};
        el.querySelectorAll('[data-k]').forEach((x) => { r[x.dataset.k] = x.type === 'checkbox' ? x.checked : x.value; });
        for (const k of ['tastedLiked', 'tastedDisliked', 'leftToTry']) r[k] = String(r[k] || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
        r.tasks = String(r.tasks || '').split(';').map((s) => s.trim()).filter(Boolean);
        r.confidence = r.exact ? 'exact' : 'approximate';
        return r;
      };
      el.querySelector('#mGeo').addEventListener('click', () => navigator.geolocation && navigator.geolocation.getCurrentPosition((p) => {
        el.querySelector('[data-k=lat]').value = p.coords.latitude.toFixed(6);
        el.querySelector('[data-k=lon]').value = p.coords.longitude.toFixed(6);
        if (p.coords.accuracy <= 20) el.querySelector('[data-k=exact]').checked = true;
        toast('Точность ≈ ' + Math.round(p.coords.accuracy) + ' м');
      }, () => toast('Геолокация недоступна', 'err')));
      el.querySelector('#mNext').addEventListener('click', async () => {
        const r = get();
        if (!r.name.trim()) return toast('Укажите заведение', 'err');
        try {
          const pv = await api('/api/filing/preview', { body: { report: r } });
          el.innerHTML = '<h2>Предпросмотр</h2><div><b>Карта:</b> ' + esc(pv.venue.name) + ' — ' + esc(pv.venue.action) + '</div>' +
            pv.filing.warnings.map((w) => '<div class="warn">' + esc(w) + '</div>').join('') +
            pv.filing.edits.map((e, i) => '<details class="edit-block"' + (e.changed ? ' open' : '') + '><summary><input type="checkbox" data-edit="' + i + '"' + (e.changed ? ' checked' : ' disabled') + '> ' + esc(String(e.path).split('/').pop().replace(/\.md$/i, '')) + '</summary><div class="diff">' +
              (e.diff || []).map((d) => d.t === 'add' ? '<span class="add">+ ' + esc(d.line) + '</span>' : d.t === 'del' ? '<span class="del">- ' + esc(d.line) + '</span>' : d.t === 'gap' ? '<span class="muted">  …</span>' : '<span>  ' + esc(d.line) + '</span>').join('') + '</div></details>').join('') +
            '<div class="row"><button class="btn success" id="mSave">Сохранить</button><button class="btn ghost" id="mBack">Отмена</button></div><div id="mMsg"></div>';
          el.querySelector('#mBack').addEventListener('click', close);
          el.querySelector('#mSave').addEventListener('click', async () => {
            const edits = pv.filing.edits.map((e, i) => ({ fileId: e.fileId, path: e.path, updatedMarkdown: e.updatedMarkdown, baseModifiedTime: e.baseModifiedTime, include: el.querySelector('[data-edit="' + i + '"]').checked && e.changed }));
            try {
              const res = await api('/api/filing/save', { body: { report: pv.report, edits, venuesModifiedTime: pv.venuesModifiedTime } });
              toast(res.ok ? (res.storage && res.storage.notes === 'drive' ? 'Обновлено в Obsidian' : 'Сохранено (демо-режим)') : 'Есть ошибки', res.ok ? '' : 'err');
              window.dispatchEvent(new CustomEvent('sos:saved'));
              close();
              invalidate();
              reload();
            } catch (err) { el.querySelector('#mMsg').innerHTML = '<div class="err">' + esc(err.message) + '</div>'; }
          });
        } catch (e) { el.querySelector('#mMsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
      });
    });
  }

  // ---------- follow-up ----------
  function drawFollow() {
    const q = stats.followUpQueue || [];
    sub.innerHTML = '<div class="card"><h2>Кого дожать</h2><div class="small muted">Заведения, где понравилось или оставлены образцы, но продажи ещё нет. Сортировка: спрос, затем самый давний визит.</div>' +
      '<div class="list" style="margin-top:10px">' + (q.map((f) => '<div class="item" data-id="' + esc(f.id) + '"><div class="grow"><div class="t">' + esc(f.name) + '</div><div class="small muted">спрос ' + (f.demandLevel ? f.demandLevel + '/5' : 'мало данных') + ' · ' + (f.daysSince != null ? f.daysSince + ' дн. с визита' : 'дата неизвестна') + (f.isPika ? ' · Pika' : '') + '</div>' +
        (f.liked.length ? '<div class="small">👍 ' + esc(f.liked.join(', ')) + '</div>' : '') + (f.left.length ? '<div class="small">📦 оставлено: ' + esc(f.left.join(', ')) + '</div>' : '') +
        (f.bring.length ? '<div class="small muted">Что везти: ' + esc(f.bring.join(', ')) + '</div>' : '') + '</div>' +
        '<button class="btn sm" data-plan="' + esc(f.id) + '">' + (plan.ids.includes(f.id) ? '✓' : '+ план') + '</button></div>').join('') || '<div class="muted small">Список пуст</div>') + '</div></div>';
    sub.querySelectorAll('.item').forEach((it) => it.addEventListener('click', (e) => { if (!e.target.closest('[data-plan]')) openVenue(it.dataset.id); }));
    sub.querySelectorAll('[data-plan]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.plan;
      if (plan.ids.includes(id)) plan.ids = plan.ids.filter((x) => x !== id); else plan.ids.push(id);
      planSave(plan); drawFollow();
    }));
  }

  // ---------- plan ----------
  async function drawPlan() {
    const chosen = plan.ids.map((id) => venues.find((v) => v.id === id)).filter(Boolean);
    let route = null;
    try { route = await api('/api/plan', { body: { ids: plan.ids, start: plan.start || null } }); } catch {}
    const orderIds = route ? route.order.map((o) => o.id) : [];
    sub.innerHTML = '<div class="card"><div class="row between"><h2>План на день</h2><span class="badge">' + chosen.length + ' точек</span></div>' +
      '<div class="row"><label class="small muted">Старт: <select id="planStart" style="width:auto;padding:5px"><option value="">первая точка маршрута</option><option value="me"' + (plan.startId === 'me' ? ' selected' : '') + '>моё местоположение</option>' +
      venues.filter(hasPoint).map((v) => '<option value="' + esc(v.id) + '"' + (plan.startId === v.id ? ' selected' : '') + '>' + esc(v.name) + '</option>').join('') + '</select></label>' +
      '<button class="btn sm ghost" id="planClear">Очистить</button><button class="btn sm" id="planShare">Поделиться ссылкой</button></div>' +
      (route ? '<div class="small" style="margin-top:8px">Длина маршрута по прямой: <b>' + route.distanceKm + ' км</b>' + (route.unplaced.length ? ' · без точки на карте: ' + esc(route.unplaced.map((u) => u.name).join(', ')) : '') + '</div>' : '') +
      '<div class="list" style="margin-top:8px">' + (orderIds.map((id, i) => { const v = venues.find((x) => x.id === id); return '<div class="item" data-id="' + esc(id) + '"><span class="badge gold">' + (i + 1) + '</span><div class="grow"><div class="t">' + esc(v.name) + '</div><div class="small muted">' + esc((ex[id] || {}).areaGroup || '') + (route.legsKm[i + (route.start ? 0 : 0)] != null && i > 0 ? '' : '') + '</div></div><button class="btn sm danger" data-rm="' + esc(id) + '">✕</button></div>'; }).join('')) +
      (route ? route.unplaced.map((u) => '<div class="item" data-id="' + esc(u.id) + '"><span class="badge">·</span><div class="grow"><div class="t">' + esc(u.name) + '</div><div class="small muted">нет координат</div></div><button class="btn sm danger" data-rm="' + esc(u.id) + '">✕</button></div>').join('') : '') +
      '</div>' +
      (route && route.mapsLinks.length ? '<div style="margin-top:10px"><b class="small">Маршрут в Google Maps (до 11 точек в ссылке):</b><div class="row" style="margin-top:6px">' + route.mapsLinks.map((l) => '<a class="btn sm" target="_blank" rel="noopener noreferrer" href="' + esc(l.url) + '">Часть ' + l.part + ' (' + l.points + ') ↗</a>').join('') + '</div></div>' : '') +
      '</div>' +
      '<div class="card"><h3>Добавить точки</h3><input type="search" id="planQ" placeholder="Найти заведение…"><div class="list" id="planList" style="margin-top:8px;max-height:40dvh;overflow:auto"></div></div>';
    const drawList = (q = '') => {
      const nq = norm(q);
      sub.querySelector('#planList').innerHTML = venues.filter((v) => !nq || norm(v.name + ' ' + (v.areaFromNotes || '')).includes(nq)).map((v) => '<label class="item"><input type="checkbox" data-pid="' + esc(v.id) + '"' + (plan.ids.includes(v.id) ? ' checked' : '') + '><div class="grow"><div class="t">' + esc(v.name) + '</div><div class="small muted">' + esc((ex[v.id] || {}).areaGroup || '') + (hasPoint(v) ? '' : ' · без точки') + '</div></div></label>').join('');
      sub.querySelectorAll('[data-pid]').forEach((c) => c.addEventListener('change', () => {
        if (c.checked) { if (!plan.ids.includes(c.dataset.pid)) plan.ids.push(c.dataset.pid); } else plan.ids = plan.ids.filter((x) => x !== c.dataset.pid);
        planSave(plan); drawPlan();
      }));
    };
    drawList();
    sub.querySelector('#planQ').addEventListener('input', (e) => drawList(e.target.value));
    sub.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); plan.ids = plan.ids.filter((x) => x !== b.dataset.rm); planSave(plan); drawPlan(); }));
    sub.querySelectorAll('.item[data-id]').forEach((it) => it.addEventListener('click', (e) => { if (!e.target.closest('[data-rm]')) openVenue(it.dataset.id); }));
    sub.querySelector('#planClear').addEventListener('click', () => { plan.ids = []; planSave(plan); drawPlan(); });
    sub.querySelector('#planShare').addEventListener('click', async () => {
      const url = location.origin + location.pathname + '#plan=' + encodeURIComponent(plan.ids.join(','));
      try { await navigator.clipboard.writeText(url); toast('Ссылка на план скопирована'); } catch { prompt('Ссылка на план:', url); }
    });
    sub.querySelector('#planStart').addEventListener('change', (e) => {
      const val = e.target.value;
      plan.startId = val;
      if (!val) { plan.start = null; planSave(plan); drawPlan(); }
      else if (val === 'me') {
        navigator.geolocation.getCurrentPosition((p) => { plan.start = { lat: p.coords.latitude, lon: p.coords.longitude, name: 'Я' }; planSave(plan); drawPlan(); }, () => { toast('Геолокация недоступна', 'err'); plan.startId = ''; planSave(plan); drawPlan(); });
      } else { const v = venues.find((x) => x.id === val); plan.start = v ? { lat: v.lat, lon: v.lon, name: v.name } : null; planSave(plan); drawPlan(); }
    });
  }

  // ---------- analytics ----------
  function dayChart(days) {
    if (!days.length) return '<div class="muted small">нет данных</div>';
    const w = 600, h = 160, pad = 22;
    const max = Math.max(...days.map((d) => d.count));
    const bw = (w - pad * 2) / days.length;
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto">' + days.map((d, i) => {
      const bh = (d.count / max) * (h - pad * 2);
      return '<rect x="' + (pad + i * bw + 2) + '" y="' + (h - pad - bh) + '" width="' + Math.max(2, bw - 4) + '" height="' + bh + '" rx="2" fill="#d9a441"><title>' + d.date + ': ' + d.count + '</title></rect>' +
        '<text x="' + (pad + i * bw + bw / 2) + '" y="' + (h - pad - bh - 3) + '" font-size="10" fill="#cfd6e4" text-anchor="middle">' + d.count + '</text>' +
        (days.length <= 16 || i % 2 === 0 ? '<text x="' + (pad + i * bw + bw / 2) + '" y="' + (h - 6) + '" font-size="9" fill="#8d97ab" text-anchor="middle">' + d.date.slice(8) + '.' + d.date.slice(5, 7) + '</text>' : '');
    }).join('') + '</svg>';
  }
  function bars(items, key = 'name') {
    if (!items.length) return '<div class="muted small">нет данных</div>';
    const max = Math.max(...items.map((x) => x.count));
    return '<div class="bars">' + items.map((x) => '<div class="bar"><span>' + esc(x[key]) + '</span><div class="track"><div class="fill" style="width:' + (x.count / max) * 100 + '%"></div></div><span>' + x.count + '</span></div>').join('') + '</div>';
  }
  function drawStats() {
    const c = stats.counters;
    sub.innerHTML = '<div class="card"><h2>Сводка</h2><div class="metrics">' +
      [['visits', 'Визиты'], ['venues', 'Заведения'], ['onMap', 'На карте'], ['repeats', 'Повторные'], ['planned', 'В плане']].map(([k, l]) => '<div class="metric"><b>' + c[k] + '</b><span>' + l + '</span></div>').join('') +
      '</div><div class="small muted" style="margin-top:8px">Визиты — все записи визитов (повторы считаются). Заведения — посещённые места. Повторные = визиты − заведения. Продаж: ' + stats.extras.sales + '.</div></div>' +
      '<div class="card"><h3>Визиты по дням</h3>' + dayChart(stats.byDay) + '</div>' +
      '<div class="grid2"><div class="card"><h3>По командам</h3><table class="tbl"><tr><th>Команда</th><th>Заведений</th><th>Визитов</th><th>Продаж</th></tr>' + stats.byTeam.map((t) => '<tr><td>' + esc(t.team) + '</td><td>' + t.venues + '</td><td>' + t.visits + '</td><td>' + t.sales + '</td></tr>').join('') + '</table></div>' +
      '<div class="card"><h3>Районы</h3><table class="tbl"><tr><th>Район</th><th>Заведений</th><th>Визитов</th></tr>' + stats.byDistrict.map((t) => '<tr><td>' + esc(t.district) + '</td><td>' + t.venues + '</td><td>' + t.visits + '</td></tr>').join('') + '</table></div></div>' +
      '<div class="card"><h3>Рейтинг вкусов (понравилось)</h3>' + bars(stats.flavourRanking) + '<div class="small muted" style="margin-top:8px">' + esc(stats.extras.demandRule) + '</div></div>' +
      '<div class="grid2"><div class="card"><h3>Оставлено на ознакомление</h3>' + bars(stats.leftRanking) + '</div><div class="card"><h3>Не понравилось</h3>' + bars(stats.dislikedRanking) + '</div></div>';
  }

  function draw() {
    if (mapCtl) { window.removeEventListener('resize', mapCtl.resize); mapCtl = null; }
    if (ui.sub === 'map') drawMap();
    else if (ui.sub === 'follow') drawFollow();
    else if (ui.sub === 'plan') drawPlan();
    else drawStats();
  }
  setSub(hashPlan ? 'plan' : 'map');
  return () => { if (mapCtl) window.removeEventListener('resize', mapCtl.resize); };
}
