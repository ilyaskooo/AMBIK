export class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data || {}; }
}

export async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body !== undefined || opts.raw !== undefined ? 'POST' : 'GET'), credentials: 'same-origin', headers: {} };
  if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  if (opts.raw !== undefined) { init.headers['Content-Type'] = opts.contentType || 'application/octet-stream'; init.body = opts.raw; }
  const res = await fetch(path, init);
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json().catch(() => ({})) : await res.text();
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    window.dispatchEvent(new CustomEvent('sos:unauthorized'));
  }
  if (!res.ok) throw new ApiError((data && data.error) || ('Ошибка ' + res.status), res.status, data);
  return data;
}
