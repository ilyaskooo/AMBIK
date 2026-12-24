// Авторизация: stateless HMAC-SHA256 cookie, timing-safe сравнение пароля, rate limit.
import crypto from 'node:crypto';

const COOKIE = 'sos_session';
const WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const attempts = new Map(); // ip -> number[] timestamps

let ephemeralSecret = null;

export function authConfig(env = process.env) {
  const user = env.APP_USER || 'admin';
  const pass = env.APP_PASS || '';
  const passHash = env.APP_PASS_HASH || '';
  const configured = Boolean(pass || passHash);
  let secret = env.SESSION_SECRET || '';
  let secretEphemeral = false;
  if (!secret) {
    if (!ephemeralSecret) ephemeralSecret = crypto.randomBytes(32).toString('hex');
    secret = ephemeralSecret;
    secretEphemeral = true;
  }
  const days = Math.max(1, Math.min(365, Number(env.SESSION_DAYS) || 30));
  return { user, pass, passHash, configured, secret, secretEphemeral, days, production: env.NODE_ENV === 'production' };
}

function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest();
}

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

export function signSession(payload, secret) {
  const body = b64u(JSON.stringify(payload));
  const sig = b64u(hmac(secret, body));
  return body + '.' + sig;
}

export function verifySession(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const i = token.lastIndexOf('.');
  if (i <= 0) return null;
  const body = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expected = hmac(secret, body);
  let given;
  try { given = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!p || typeof p.exp !== 'number' || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function safeEqual(a, b) {
  // Сравниваем HMAC'и, чтобы длины всегда совпадали и не утекала длина пароля.
  const k = 'spectrum-os-compare';
  return crypto.timingSafeEqual(hmac(k, String(a)), hmac(k, String(b)));
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const h = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + h;
}

export function checkCredentials(user, pass, cfg) {
  const userOk = safeEqual(user || '', cfg.user);
  let passOk = false;
  if (cfg.passHash && cfg.passHash.startsWith('scrypt$')) {
    const [, salt, hex] = cfg.passHash.split('$');
    try {
      const calc = crypto.scryptSync(String(pass || ''), salt, 32);
      const want = Buffer.from(hex, 'hex');
      passOk = want.length === calc.length && crypto.timingSafeEqual(calc, want);
    } catch { passOk = false; }
  } else if (cfg.pass) {
    passOk = safeEqual(pass || '', cfg.pass);
  }
  return userOk && passOk;
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function isHttps(req) {
  const xf = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return xf === 'https' || Boolean(req.socket && req.socket.encrypted);
}

export function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || (req.socket && req.socket.remoteAddress) || 'unknown';
}

export function sessionCookie(token, req, maxAgeSec) {
  const parts = [COOKIE + '=' + encodeURIComponent(token), 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + maxAgeSec];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(req) {
  const parts = [COOKIE + '=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

export function getSession(req, cfg) {
  const c = parseCookies(req.headers.cookie);
  return verifySession(c[COOKIE], cfg.secret);
}

export function rateLimit(ip, now = Date.now()) {
  const arr = (attempts.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  attempts.set(ip, arr);
  if (arr.length >= MAX_ATTEMPTS) {
    const retry = Math.ceil((WINDOW_MS - (now - arr[0])) / 1000);
    return { ok: false, retryAfter: Math.max(1, retry) };
  }
  return { ok: true };
}

export function recordFailure(ip, now = Date.now()) {
  const arr = attempts.get(ip) || [];
  arr.push(now);
  attempts.set(ip, arr);
}

export function resetFailures(ip) { attempts.delete(ip); }
export function _resetAllLimits() { attempts.clear(); }

export function issueToken(cfg, user) {
  const maxAge = cfg.days * 86400;
  return { token: signSession({ u: user, iat: Date.now(), exp: Date.now() + maxAge * 1000 }, cfg.secret), maxAge };
}
