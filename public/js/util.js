export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function toast(msg, kind = '') {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

export function sheet(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = '<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>' + html + '</div>';
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  const el = bg.querySelector('.sheet');
  if (onMount) onMount(el, close);
  return { el, close };
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[3] + '.' + m[2] + '.' + m[1] : String(iso);
}
export function fmtDateTime(iso) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Baku', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; }
}

export const STATUS_COLORS = {
  sale: '#44c77b', liked: '#c6e82e', neutral: '#9a9ea7', disliked: '#f04e6e', planned: '#56ccf2', none: '#f4e600', tasting: '#f4e600',
};
export const STATUS_LABELS = { sale: 'Продажа', liked: 'Понравилось', neutral: 'Нейтрально', disliked: 'Не понравилось', planned: 'В плане', none: 'Дегустация / нет данных' };
export const DEMAND_COLORS = ['#6b6f78', '#56ccf2', '#26b5c2', '#c6e82e', '#f4e600', '#f04e6e'];

export function venueColor(v, ex, mode) {
  if (mode === 'demand') return DEMAND_COLORS[ex && ex.demandLevel ? ex.demandLevel : 0];
  if (v.status === 'planned') return STATUS_COLORS.planned;
  if (ex && ex.hasSale) return STATUS_COLORS.sale;
  if (ex && ex.result) return STATUS_COLORS[ex.result] || STATUS_COLORS.tasting;
  return STATUS_COLORS.tasting;
}

export function mapsLink(v) {
  if (v.mapsUrl) return v.mapsUrl;
  if (typeof v.lat === 'number' && typeof v.lon === 'number') return 'https://www.google.com/maps/search/?api=1&query=' + v.lat + ',' + v.lon;
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(v.mapsQuery || (v.name + ' Baku'));
}

export function splitList(s) {
  return String(s || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
