// Two-step sign-in for Mobile Moallem editors.
//
// Step 1 is Cloudflare Access (worker.mjs verifies its signed token and gives us the editor's email).
// Step 2 is one of the editor's own factors, kept in D1:
//   - passkey       WebAuthn (Face ID, Touch ID, Windows Hello, a security key or a phone)
//   - totp          an authenticator app on the editor's phone (6-digit codes)
//   - sms           a code sent by text message (needs Twilio settings)
//   - email         a code sent by email (needs a Cloudflare send_email binding)
//   - recovery      single-use backup codes, made when the first factor is added
// Passing step 2 creates a server-side session (only its SHA-256 hash is stored) in the
// __Host-mm_2fa cookie. While an editor has any factor, the Worker only treats them as an
// editor when that session is valid. With REQUIRE_2FA="true" every editor must add one.

const enc = new TextEncoder();
const dec = new TextDecoder();
export const SESSION_COOKIE = '__Host-mm_2fa';
const SESSION_MS = 12 * 3600_000;
const CHALLENGE_MS = 10 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_FAILURES_PER_WINDOW = 10;
const MAX_SENDS_PER_WINDOW = 5;
const WINDOW_MS = 15 * 60_000;
const RECOVERY_CODES = 10;
const FACTOR_KINDS = ['passkey', 'totp', 'sms', 'email'];
const EMAIL_RE = /^[^\s@<>()"',;:\\[\]]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;
const PHONE_RE = /^\+[1-9]\d{7,14}$/;

// ---------- bytes ----------
export function b64u(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < view.length; i++) s += String.fromCharCode(view[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64u(value) {
  if (typeof value !== 'string' || value.length > 20000 || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('bad base64url');
  const s = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const random = n => crypto.getRandomValues(new Uint8Array(n));
const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
const hashHex = async value => [...await sha256(value)].map(b => b.toString(16).padStart(2, '0')).join('');
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function sameText(a, b) { return sameBytes(await sha256(String(a)), await sha256(String(b))); }

// ---------- base32 and TOTP (RFC 4648 / RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
export async function hotp(secret, counter, digits = 6) {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(0, Math.floor(counter / 2 ** 32));
  new DataView(msg.buffer).setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = mac[mac.length - 1] & 15;
  const bin = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
// Returns the matching time step, or -1. Steps at or before lastStep are refused so a code works once.
export async function verifyTotp(secretB32, code, lastStep = 0, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return -1;
  const secret = base32Decode(secretB32);
  const step = Math.floor(now / 30_000);
  for (const s of [step - 1, step, step + 1]) {
    if (s <= lastStep) continue;
    if (await sameText(await hotp(secret, s), code)) return s;
  }
  return -1;
}

// ---------- optional encryption of stored authenticator secrets ----------
async function secretKey(env) {
  if (!env.MFA_ENCRYPTION_KEY) return null;
  const raw = fromB64u(String(env.MFA_ENCRYPTION_KEY).trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  if (raw.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be 32 random bytes in base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function sealSecret(env, text) {
  const key = await secretKey(env);
  if (!key) return 'plain:' + text;
  const iv = random(12);
  return 'v1:' + b64u(iv) + ':' + b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
}
async function openSecret(env, stored) {
  if (stored.startsWith('plain:')) return stored.slice(6);
  const [version, iv, data] = stored.split(':');
  const key = await secretKey(env);
  if (version !== 'v1' || !key) throw new Error('Stored authenticator secret needs MFA_ENCRYPTION_KEY');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(iv) }, key, fromB64u(data)));
}

// ---------- CBOR (only what WebAuthn needs) ----------
export function cbor(bytes, pos = 0, depth = 0) {
  if (depth > 16) throw new Error('CBOR too deep');
  if (pos >= bytes.length) throw new Error('CBOR truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = bytes[pos++], major = head >> 5, info = head & 31;
  let n;
  const need = k => { if (pos + k > bytes.length) throw new Error('CBOR truncated'); };
  if (info < 24) n = info;
  else if (info === 24) { need(1); n = bytes[pos]; pos += 1; }
  else if (info === 25) { need(2); n = view.getUint16(pos); pos += 2; }
  else if (info === 26) { need(4); n = view.getUint32(pos); pos += 4; }
  else if (info === 27) { need(8); n = view.getUint32(pos) * 2 ** 32 + view.getUint32(pos + 4); pos += 8; }
  else throw new Error('CBOR form not supported');
  switch (major) {
    case 0: return [n, pos];
    case 1: return [-1 - n, pos];
    case 2: need(n); return [bytes.slice(pos, pos + n), pos + n];
    case 3: need(n); return [dec.decode(bytes.subarray(pos, pos + n)), pos + n];
    case 4: { if (n > 1000) throw new Error('CBOR too long'); const a = []; for (let i = 0; i < n; i++) { let v; [v, pos] = cbor(bytes, pos, depth + 1); a.push(v); } return [a, pos]; }
    case 5: { if (n > 1000) throw new Error('CBOR too long'); const m = new Map(); for (let i = 0; i < n; i++) { let k, v; [k, pos] = cbor(bytes, pos, depth + 1); [v, pos] = cbor(bytes, pos, depth + 1); m.set(k, v); } return [m, pos]; }
    case 6: return cbor(bytes, pos, depth + 1);
    case 7: if (info === 20) return [false, pos]; if (info === 21) return [true, pos]; if (info === 22) return [null, pos]; throw new Error('CBOR simple value not supported');
  }
  throw new Error('CBOR major type not supported');
}

// ---------- WebAuthn ----------
const FLAG_UP = 0x01, FLAG_UV = 0x04, FLAG_AT = 0x40;
export function parseAuthData(bytes) {
  if (bytes.length < 37) throw new Error('authenticator data too short');
  const result = { rpIdHash: bytes.slice(0, 32), flags: bytes[32], counter: new DataView(bytes.buffer, bytes.byteOffset + 33, 4).getUint32(0) };
  if (result.flags & FLAG_AT) {
    if (bytes.length < 55) throw new Error('attested data too short');
    const len = (bytes[53] << 8) | bytes[54];
    if (len < 16 || len > 1023 || bytes.length < 55 + len) throw new Error('bad credential id');
    result.credentialId = bytes.slice(55, 55 + len);
    [result.publicKey] = cbor(bytes, 55 + len);
  }
  return result;
}
export function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('bad public key');
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = cose.get(-2), y = cose.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('bad EC key');
    return { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1), e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array) || n.length < 256) throw new Error('bad RSA key');
    return { kty: 'RSA', n: b64u(n), e: b64u(e), alg: 'RS256' };
  }
  throw new Error('This passkey uses a key type the site does not support yet.');
}
export function derToRawSignature(der) {
  let p = 0;
  if (der[p++] !== 0x30) throw new Error('bad signature');
  let len = der[p++];
  if (len & 0x80) p += len & 0x7f;
  const int = () => {
    if (der[p++] !== 0x02) throw new Error('bad signature');
    const l = der[p++];
    let v = der.slice(p, p + l); p += l;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) throw new Error('bad signature');
    const out = new Uint8Array(32); out.set(v, 32 - v.length); return out;
  };
  return concat(int(), int());
}
function checkClientData(bytes, type, challenge, origin) {
  let data;
  try { data = JSON.parse(dec.decode(bytes)); } catch { throw new Error('bad client data'); }
  if (data.type !== type) throw new Error('wrong ceremony');
  if (data.challenge !== challenge) throw new Error('challenge mismatch');
  if (data.origin !== origin) throw new Error('origin mismatch');
  if (data.crossOrigin === true) throw new Error('cross-origin passkeys are not allowed');
}
export async function verifyRegistration({ clientDataJSON, attestationObject }, { challenge, origin, rpId }) {
  checkClientData(clientDataJSON, 'webauthn.create', challenge, origin);
  const [att] = cbor(attestationObject);
  if (!(att instanceof Map) || !(att.get('authData') instanceof Uint8Array)) throw new Error('bad attestation');
  const auth = parseAuthData(att.get('authData'));
  if (!sameBytes(auth.rpIdHash, await sha256(rpId))) throw new Error('wrong site');
  if (!(auth.flags & FLAG_UP) || !(auth.flags & FLAG_UV)) throw new Error('The passkey did not confirm it was you (PIN, face or fingerprint).');
  if (!auth.credentialId) throw new Error('no credential');
  return { credentialId: b64u(auth.credentialId), jwk: coseToJwk(auth.publicKey), counter: auth.counter };
}
export async function verifyAssertion({ clientDataJSON, authenticatorData, signature }, { challenge, origin, rpId, jwk, counter }) {
  checkClientData(clientDataJSON, 'webauthn.get', challenge, origin);
  const auth = parseAuthData(authenticatorData);
  if (!sameBytes(auth.rpIdHash, await sha256(rpId))) throw new Error('wrong site');
  if (!(auth.flags & FLAG_UP) || !(auth.flags & FLAG_UV)) throw new Error('The passkey did not confirm it was you.');
  const data = concat(authenticatorData, await sha256(clientDataJSON));
  const ec = jwk.kty === 'EC';
  const key = await crypto.subtle.importKey('jwk', jwk, ec ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = ec
    ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRawSignature(signature), data)
    : await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data);
  if (!ok) throw new Error('bad signature');
  // A counter that goes backwards suggests a cloned authenticator. Synced passkeys report 0.
  if (auth.counter !== 0 || counter !== 0) { if (auth.counter <= counter) throw new Error('This passkey looks cloned. Remove it and add it again.'); }
  return { counter: auth.counter };
}

// ---------- storage ----------
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS admin_mfa_factors (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, credential_id TEXT, secret TEXT, target TEXT, counter INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS admin_mfa_factors_email ON admin_mfa_factors (email)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS admin_mfa_factors_credential ON admin_mfa_factors (credential_id) WHERE credential_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS admin_mfa_sessions (token_hash TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, method TEXT NOT NULL, user_agent TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS admin_mfa_sessions_email ON admin_mfa_sessions (email)`,
  `CREATE TABLE IF NOT EXISTS admin_mfa_challenges (id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, purpose TEXT NOT NULL, data TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admin_security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, ip TEXT, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS admin_security_events_email ON admin_security_events (email, at)`,
];
const ready = new WeakSet();
export async function ensureSchema(db) {
  if (ready.has(db)) return;
  for (const sql of SCHEMA) await db.prepare(sql).run();
  ready.add(db);
}
async function logEvent(env, email, action, detail, request, now) {
  await env.DB.prepare('INSERT INTO admin_security_events (email,action,detail,ip,at) VALUES (?,?,?,?,?)')
    .bind(email, action, detail ? String(detail).slice(0, 200) : null, request?.headers.get('cf-connecting-ip')?.slice(0, 64) || null, now).run();
}
async function countEvents(env, email, actions, since) {
  const marks = actions.map(() => '?').join(',');
  return Number(await env.DB.prepare(`SELECT COUNT(*) AS n FROM admin_security_events WHERE email = ? AND at > ? AND action IN (${marks})`).bind(email, since, ...actions).first('n')) || 0;
}
async function prune(env, now) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_mfa_challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM admin_mfa_sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM admin_security_events WHERE at < ?').bind(now - 90 * 86400_000),
  ]);
}
function cookieValue(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}
const sessionCookie = (token, maxAge) => `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
export const clearSessionCookie = () => sessionCookie('', 0);
async function currentSession(env, email, request, now) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  return env.DB.prepare('SELECT token_hash,method,created_at,expires_at FROM admin_mfa_sessions WHERE token_hash = ? AND email = ? AND expires_at > ?')
    .bind(await hashHex(token), email, now).first();
}
async function createSession(env, email, method, request, now) {
  const token = b64u(random(32));
  await env.DB.prepare('INSERT INTO admin_mfa_sessions (token_hash,email,method,user_agent,created_at,expires_at) VALUES (?,?,?,?,?,?)')
    .bind(await hashHex(token), email, method, (request.headers.get('user-agent') || '').slice(0, 200), now, now + SESSION_MS).run();
  await logEvent(env, email, 'signin', method, request, now);
  try { await prune(env, now); } catch {}
  return sessionCookie(token, SESSION_MS / 1000);
}
export async function endSession(env, request) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 100 || !env.DB) return;
  await ensureSchema(env.DB);
  await env.DB.prepare('DELETE FROM admin_mfa_sessions WHERE token_hash = ?').bind(await hashHex(token)).run();
}

const required = env => String(env.REQUIRE_2FA || '').toLowerCase() === 'true';
// Used by the Worker on every editor API request. Fails closed (allowed:false) if storage is unreachable.
export async function editorGate(env, email, request, now = Date.now()) {
  try {
    await ensureSchema(env.DB);
    const token = cookieValue(request, SESSION_COOKIE);
    const row = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM admin_mfa_factors WHERE email = ? AND kind != 'recovery') AS factors,
      (SELECT COUNT(*) FROM admin_mfa_sessions WHERE token_hash = ? AND email = ? AND expires_at > ?) AS sessions`)
      .bind(email, token && token.length <= 100 ? await hashHex(token) : '', email, now).first();
    const enrolled = Number(row?.factors) > 0, verified = Number(row?.sessions) > 0, mustEnroll = required(env);
    return { enrolled, verified, required: mustEnroll, allowed: verified || (!enrolled && !mustEnroll) };
  } catch (error) {
    console.error('2-step check failed', error);
    return { enrolled: true, verified: false, required: required(env), allowed: false };
  }
}

// ---------- senders (Cloudflare Email, Twilio SMS, Turnstile) ----------
const emailConfigured = env => Boolean(env.EMAIL && env.MFA_EMAIL_FROM && EMAIL_RE.test(env.MFA_EMAIL_FROM));
const smsConfigured = env => Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_FROM_NUMBER || env.TWILIO_MESSAGING_SERVICE_SID));
const turnstileOn = env => Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
async function cloudflareEmail(env, to, subject, text) {
  if (!EMAIL_RE.test(to) || !emailConfigured(env)) throw new Error('Email codes are not set up');
  const { EmailMessage } = await import('cloudflare:email');
  const from = env.MFA_EMAIL_FROM;
  const raw = [`From: Mobile Moallem <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit', '', text].join('\r\n');
  await env.EMAIL.send(new EmailMessage(from, to, raw));
}
async function twilioSms(env, to, text) {
  if (!PHONE_RE.test(to) || !smsConfigured(env)) throw new Error('Text message codes are not set up');
  const body = new URLSearchParams({ To: to, Body: text });
  if (env.TWILIO_MESSAGING_SERVICE_SID) body.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE_SID); else body.set('From', env.TWILIO_FROM_NUMBER);
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`, {
    method: 'POST', body,
    headers: { authorization: 'Basic ' + btoa(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN), 'content-type': 'application/x-www-form-urlencoded' },
  });
  if (!response.ok) throw new Error('Text message service refused the message (' + response.status + ')');
}
async function turnstile(env, token, request) {
  if (!turnstileOn(env)) return true;
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
  const ip = request.headers.get('cf-connecting-ip'); if (ip) body.set('remoteip', ip);
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
  return response.ok && (await response.json()).success === true;
}
export const defaultDeps = { sendEmail: cloudflareEmail, sendSms: twilioSms, verifyTurnstile: turnstile, now: () => Date.now() };

// ---------- helpers for handlers ----------
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
class Refusal extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const refuse = (message, status) => { throw new Refusal(message, status); };
const maskEmail = e => { const [u, d] = e.split('@'); return u.slice(0, 1) + '•••' + (u.length > 2 ? u.slice(-1) : '') + '@' + d; };
const maskPhone = p => '••• ••• ' + p.slice(-4);
const cleanLabel = (v, fallback) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) : '') || fallback;
function sixDigits() {
  const max = 4_294_000_000; // multiple of 1,000,000 below 2^32, so every code is equally likely
  for (;;) { const n = crypto.getRandomValues(new Uint32Array(1))[0]; if (n < max) return String(n % 1_000_000).padStart(6, '0'); }
}
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function recoveryCode() {
  let s = '';
  for (const b of random(10)) s += RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length];
  return s.slice(0, 5) + '-' + s.slice(5);
}
const normalizeRecovery = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export function environmentInfo(env, url) {
  const host = url.hostname;
  const name = env.SITE_ENVIRONMENT || (host.startsWith('staging.') ? 'staging' : host.endsWith('.workers.dev') ? 'preview' : 'production');
  return { name, liveUrl: env.LIVE_SITE_URL || 'https://mobilemoallem.com', stagingUrl: env.STAGING_SITE_URL || 'https://staging.mobilemoallem.com' };
}
async function newChallenge(env, email, purpose, data, now) {
  const id = b64u(random(18));
  await env.DB.prepare('INSERT INTO admin_mfa_challenges (id,email,purpose,data,expires_at) VALUES (?,?,?,?,?)').bind(id, email, purpose, JSON.stringify(data), now + CHALLENGE_MS).run();
  return id;
}
async function takeChallenge(env, id, email, purposes, now) {
  if (typeof id !== 'string' || id.length > 64) refuse('This step expired. Start again.');
  const row = await env.DB.prepare('SELECT * FROM admin_mfa_challenges WHERE id = ? AND email = ?').bind(id, email).first();
  if (!row || !purposes.includes(row.purpose) || row.expires_at < now || row.attempts >= MAX_CODE_ATTEMPTS) refuse('This step expired or had too many tries. Start again.');
  return { ...row, data: JSON.parse(row.data) };
}
const dropChallenge = (env, id) => env.DB.prepare('DELETE FROM admin_mfa_challenges WHERE id = ?').bind(id).run();
async function failedTry(env, email, challengeId, what, request, now) {
  if (challengeId) await env.DB.prepare('UPDATE admin_mfa_challenges SET attempts = attempts + 1 WHERE id = ?').bind(challengeId).run();
  await logEvent(env, email, 'verify-failed', what, request, now);
}
async function checkFailureLimit(env, email, now) {
  if (await countEvents(env, email, ['verify-failed'], now - WINDOW_MS) >= MAX_FAILURES_PER_WINDOW) refuse('Too many wrong tries. Wait 15 minutes, then try again.', 429);
}
async function checkSendLimit(env, email, now) {
  if (await countEvents(env, email, ['code-sent'], now - WINDOW_MS) >= MAX_SENDS_PER_WINDOW) refuse('Too many codes sent. Wait 15 minutes, then try again.', 429);
}
async function factors(env, email) {
  return (await env.DB.prepare('SELECT id,kind,label,credential_id,secret,target,counter,created_at,last_used_at FROM admin_mfa_factors WHERE email = ? ORDER BY created_at').bind(email).all()).results || [];
}
const publicFactor = f => ({ id: f.id, kind: f.kind, label: f.label, target: f.kind === 'email' ? maskEmail(f.target) : f.kind === 'sms' ? maskPhone(f.target) : undefined, createdAt: f.created_at, lastUsedAt: f.last_used_at });
async function makeRecoveryCodes(env, email, now) {
  const codes = Array.from({ length: RECOVERY_CODES }, recoveryCode);
  const statements = [env.DB.prepare("DELETE FROM admin_mfa_factors WHERE email = ? AND kind = 'recovery'").bind(email)];
  for (const code of codes) statements.push(env.DB.prepare("INSERT INTO admin_mfa_factors (id,email,kind,label,secret,created_at) VALUES (?,?,'recovery','Recovery code',?,?)").bind(crypto.randomUUID(), email, await hashHex('recovery:' + normalizeRecovery(code)), now));
  await env.DB.batch(statements);
  return codes;
}
// After a new factor: the first one also makes recovery codes; and the editor counts as verified.
async function afterEnroll(env, email, kind, label, request, now, session) {
  await logEvent(env, email, 'factor-added', kind + ': ' + label, request, now);
  const others = (await factors(env, email)).filter(f => f.kind !== 'recovery');
  const recoveryCodes = others.length === 1 ? await makeRecoveryCodes(env, email, now) : undefined;
  const headers = {};
  if (!session) headers['set-cookie'] = await createSession(env, email, kind, request, now);
  return json({ ok: true, recoveryCodes }, 200, headers);
}
async function readBody(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') refuse('This request must come from the Mobile Moallem admin page.', 403);
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) refuse('Send JSON.', 415);
  const text = await request.text();
  if (text.length > 65536) refuse('Request too large.', 413);
  try { const body = JSON.parse(text || '{}'); return body && typeof body === 'object' ? body : {}; } catch { refuse('Send JSON.'); }
}
const bytesField = (body, name) => { try { return fromB64u(body[name]); } catch { refuse('The passkey response was incomplete.'); } };

// ---------- the /api/admin/* router ----------
export async function handleAdminApi(request, env, { claims, isEditor, deps = defaultDeps }) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/admin/'.length);
  const now = deps.now();
  const environment = environmentInfo(env, url);
  const methodsAvailable = { passkey: true, totp: true, email: emailConfigured(env), sms: smsConfigured(env) };
  try {
    if (!env.DB) refuse('Storage is not available.', 503);
    if (!claims) {
      if (path === 'status' && request.method === 'GET') return json({ signedIn: false, environment, methodsAvailable });
      refuse('Sign in first.', 401);
    }
    const email = String(claims.email).toLowerCase();
    if (!await isEditor(email)) {
      if (path === 'status' && request.method === 'GET') return json({ signedIn: true, editor: false, email, environment });
      refuse('This account is not an approved editor.', 403);
    }
    await ensureSchema(env.DB);
    const all = await factors(env, email);
    const mine = all.filter(f => f.kind !== 'recovery');
    const session = await currentSession(env, email, request, now);
    const enrolled = mine.length > 0;
    const canManage = Boolean(session) || !enrolled;

    if (request.method === 'GET') {
      if (path !== 'status') refuse('Not found.', 404);
      const out = { signedIn: true, editor: true, email, environment, methodsAvailable, required: required(env), enrolled, verified: Boolean(session),
        turnstileSiteKey: turnstileOn(env) ? env.TURNSTILE_SITE_KEY : null,
        loginMethods: [...new Set(mine.map(f => f.kind))],
        codeTargets: mine.filter(f => f.kind === 'email' || f.kind === 'sms').map(publicFactor) };
      if (canManage) {
        out.factors = mine.map(publicFactor);
        out.recoveryCodesLeft = all.length - mine.length;
        out.session = session ? { method: session.method, since: session.created_at, until: session.expires_at } : null;
        out.activeSessions = Number(await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_mfa_sessions WHERE email = ? AND expires_at > ?').bind(email, now).first('n')) || 0;
        out.events = ((await env.DB.prepare('SELECT action,detail,at FROM admin_security_events WHERE email = ? ORDER BY at DESC LIMIT 12').bind(email).all()).results) || [];
      }
      return json(out);
    }
    if (request.method !== 'POST') refuse('Not found.', 404);
    const body = await readBody(request);
    const manage = () => { if (!canManage) refuse('Confirm it is you with your second step first.', 403); };
    const rpId = url.hostname, origin = url.origin;

    switch (path) {
      // ----- passkeys -----
      case 'passkey/register-options': {
        manage();
        if (mine.filter(f => f.kind === 'passkey').length >= 10) refuse('You already have 10 passkeys. Remove one first.');
        const challenge = b64u(random(32));
        const label = cleanLabel(body.label, 'Passkey');
        const challengeId = await newChallenge(env, email, 'passkey-register', { challenge, label }, now);
        return json({ challengeId, publicKey: {
          challenge, rp: { id: rpId, name: 'Mobile Moallem' },
          user: { id: b64u((await sha256('mm-editor:' + email)).slice(0, 32)), name: email, displayName: email },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
          attestation: 'none', timeout: 120000,
          excludeCredentials: mine.filter(f => f.kind === 'passkey').map(f => ({ type: 'public-key', id: f.credential_id })),
        } });
      }
      case 'passkey/register': {
        manage();
        const c = await takeChallenge(env, body.challengeId, email, ['passkey-register'], now);
        await dropChallenge(env, c.id);
        let result;
        try { result = await verifyRegistration({ clientDataJSON: bytesField(body, 'clientDataJSON'), attestationObject: bytesField(body, 'attestationObject') }, { challenge: c.data.challenge, origin, rpId }); }
        catch (error) { if (error instanceof Refusal) throw error; refuse('That passkey could not be added: ' + error.message); }
        if (await env.DB.prepare('SELECT id FROM admin_mfa_factors WHERE credential_id = ?').bind(result.credentialId).first()) refuse('That passkey is already added.');
        await env.DB.prepare("INSERT INTO admin_mfa_factors (id,email,kind,label,credential_id,secret,counter,created_at) VALUES (?,?,'passkey',?,?,?,?,?)")
          .bind(crypto.randomUUID(), email, c.data.label, result.credentialId, JSON.stringify(result.jwk), result.counter, now).run();
        return afterEnroll(env, email, 'passkey', c.data.label, request, now, session);
      }
      case 'passkey/login-options': {
        const keys = mine.filter(f => f.kind === 'passkey');
        if (!keys.length) refuse('You have no passkey on this site yet.');
        const challenge = b64u(random(32));
        const challengeId = await newChallenge(env, email, 'passkey-login', { challenge }, now);
        return json({ challengeId, publicKey: { challenge, rpId, userVerification: 'required', timeout: 120000, allowCredentials: keys.map(f => ({ type: 'public-key', id: f.credential_id })) } });
      }
      case 'passkey/login': {
        await checkFailureLimit(env, email, now);
        const c = await takeChallenge(env, body.challengeId, email, ['passkey-login'], now);
        await dropChallenge(env, c.id);
        const key = mine.find(f => f.kind === 'passkey' && typeof body.id === 'string' && f.credential_id === body.id);
        if (!key) { await failedTry(env, email, null, 'passkey: unknown', request, now); refuse('That passkey is not on your account for this site.'); }
        let result;
        try { result = await verifyAssertion({ clientDataJSON: bytesField(body, 'clientDataJSON'), authenticatorData: bytesField(body, 'authenticatorData'), signature: bytesField(body, 'signature') }, { challenge: c.data.challenge, origin, rpId, jwk: JSON.parse(key.secret), counter: Number(key.counter) || 0 }); }
        catch (error) { if (error instanceof Refusal) throw error; await failedTry(env, email, null, 'passkey', request, now); refuse('Passkey check failed: ' + error.message, 401); }
        await env.DB.prepare('UPDATE admin_mfa_factors SET counter = ?, last_used_at = ? WHERE id = ?').bind(result.counter, now, key.id).run();
        return json({ ok: true }, 200, { 'set-cookie': await createSession(env, email, 'passkey', request, now) });
      }
      // ----- authenticator app -----
      case 'totp/setup': {
        manage();
        const secret = base32Encode(random(20));
        const label = cleanLabel(body.label, 'Authenticator app');
        const challengeId = await newChallenge(env, email, 'totp-enroll', { secret: await sealSecret(env, secret), label }, now);
        const issuer = 'Mobile Moallem' + (environment.name === 'production' ? '' : ' (' + environment.name + ')');
        const uri = `otpauth://totp/${encodeURIComponent(issuer + ':' + email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
        return json({ challengeId, secret, uri });
      }
      case 'totp/confirm': {
        manage();
        await checkFailureLimit(env, email, now);
        const c = await takeChallenge(env, body.challengeId, email, ['totp-enroll'], now);
        const secret = await openSecret(env, c.data.secret);
        const step = await verifyTotp(secret, String(body.code || '').replace(/\s/g, ''), 0, now);
        if (step < 0) { await failedTry(env, email, c.id, 'authenticator setup', request, now); refuse('That code did not match. Check the phone clock is right, then try the newest code.'); }
        await dropChallenge(env, c.id);
        const label = cleanLabel(body.label, c.data.label);
        await env.DB.prepare("INSERT INTO admin_mfa_factors (id,email,kind,label,secret,counter,created_at,last_used_at) VALUES (?,?,'totp',?,?,?,?,?)")
          .bind(crypto.randomUUID(), email, label, c.data.secret, step, now, now).run();
        return afterEnroll(env, email, 'totp', label, request, now, session);
      }
      // ----- email and text message codes -----
      case 'code/enroll': {
        manage();
        const kind = body.kind;
        if (kind !== 'email' && kind !== 'sms') refuse('Choose email or text message.');
        if (!methodsAvailable[kind]) refuse(kind === 'email' ? 'Email codes are not set up on this site yet.' : 'Text message codes are not set up on this site yet.');
        const target = kind === 'email' ? String(body.target || '').trim().toLowerCase() : String(body.target || '').replace(/[\s().-]/g, '');
        if (kind === 'email' ? !EMAIL_RE.test(target) : !PHONE_RE.test(target)) refuse(kind === 'email' ? 'Enter a valid email address.' : 'Enter the phone number with its country code, like +1 555 123 4567.');
        if (mine.some(f => f.kind === kind && f.target === target)) refuse('That one is already added.');
        if (!await deps.verifyTurnstile(env, body.turnstileToken, request)) refuse('The security check did not pass. Try again.', 403);
        await checkSendLimit(env, email, now);
        return sendCode(env, deps, email, kind, target, 'code-enroll', { kind, target, label: cleanLabel(body.label, kind === 'email' ? 'Email' : 'Text message') }, request, now, url);
      }
      case 'code/send': {
        const factor = mine.find(f => f.id === body.factorId && (f.kind === 'email' || f.kind === 'sms'));
        if (!factor) refuse('Choose where to send the code.');
        if (!methodsAvailable[factor.kind]) refuse('Sending codes is switched off on this site right now. Use another way.');
        if (!await deps.verifyTurnstile(env, body.turnstileToken, request)) refuse('The security check did not pass. Try again.', 403);
        await checkSendLimit(env, email, now);
        return sendCode(env, deps, email, factor.kind, factor.target, 'code-login', { factorId: factor.id }, request, now, url);
      }
      case 'code/enroll-confirm': {
        manage();
        await checkFailureLimit(env, email, now);
        const c = await takeChallenge(env, body.challengeId, email, ['code-enroll'], now);
        if (!await sameText(await hashHex(c.id + ':' + String(body.code || '').replace(/\s/g, '')), c.data.codeHash)) { await failedTry(env, email, c.id, c.data.kind + ' setup', request, now); refuse('That code did not match.'); }
        await dropChallenge(env, c.id);
        await env.DB.prepare('INSERT INTO admin_mfa_factors (id,email,kind,label,target,created_at,last_used_at) VALUES (?,?,?,?,?,?,?)')
          .bind(crypto.randomUUID(), email, c.data.kind, c.data.label, c.data.target, now, now).run();
        return afterEnroll(env, email, c.data.kind, c.data.label, request, now, session);
      }
      // ----- second step at sign-in -----
      case 'verify': {
        await checkFailureLimit(env, email, now);
        const code = String(body.code || '').replace(/\s/g, '');
        if (body.method === 'totp') {
          for (const f of mine.filter(x => x.kind === 'totp')) {
            const step = await verifyTotp(await openSecret(env, f.secret), code, Number(f.counter) || 0, now);
            if (step >= 0) {
              // Only advance the counter if no other request used this step first.
              const r = await env.DB.prepare('UPDATE admin_mfa_factors SET counter = ?, last_used_at = ? WHERE id = ? AND counter < ?').bind(step, now, f.id, step).run();
              if (r.meta?.changes === 0) break;
              return json({ ok: true }, 200, { 'set-cookie': await createSession(env, email, 'totp', request, now) });
            }
          }
          await failedTry(env, email, null, 'authenticator', request, now);
          refuse('That code did not match. Use the newest code from your app.', 401);
        }
        if (body.method === 'code') {
          const c = await takeChallenge(env, body.challengeId, email, ['code-login'], now);
          const factor = mine.find(f => f.id === c.data.factorId);
          if (!factor || !await sameText(await hashHex(c.id + ':' + code), c.data.codeHash)) { await failedTry(env, email, c.id, 'sent code', request, now); refuse('That code did not match.', 401); }
          await dropChallenge(env, c.id);
          await env.DB.prepare('UPDATE admin_mfa_factors SET last_used_at = ? WHERE id = ?').bind(now, factor.id).run();
          return json({ ok: true }, 200, { 'set-cookie': await createSession(env, email, factor.kind, request, now) });
        }
        if (body.method === 'recovery') {
          const hash = await hashHex('recovery:' + normalizeRecovery(code));
          const r = await env.DB.prepare("DELETE FROM admin_mfa_factors WHERE email = ? AND kind = 'recovery' AND secret = ?").bind(email, hash).run();
          if (!r.meta?.changes) { await failedTry(env, email, null, 'recovery code', request, now); refuse('That recovery code is not valid or was already used.', 401); }
          await logEvent(env, email, 'recovery-used', `${all.length - mine.length - 1} left`, request, now);
          return json({ ok: true }, 200, { 'set-cookie': await createSession(env, email, 'recovery', request, now) });
        }
        refuse('Choose a way to confirm it is you.');
      }
      // ----- managing what is set up -----
      case 'factors/remove': {
        if (!session) refuse('Confirm it is you with your second step first.', 403);
        const factor = mine.find(f => f.id === body.id);
        if (!factor) refuse('Not found.', 404);
        if (mine.length === 1 && required(env)) refuse('Two-step sign-in is required here. Add another way before removing your last one.');
        await env.DB.prepare('DELETE FROM admin_mfa_factors WHERE id = ? AND email = ?').bind(factor.id, email).run();
        if (mine.length === 1) await env.DB.prepare("DELETE FROM admin_mfa_factors WHERE email = ? AND kind = 'recovery'").bind(email).run();
        await logEvent(env, email, 'factor-removed', factor.kind + ': ' + factor.label, request, now);
        return json({ ok: true });
      }
      case 'factors/rename': {
        if (!session) refuse('Confirm it is you with your second step first.', 403);
        const factor = mine.find(f => f.id === body.id);
        if (!factor) refuse('Not found.', 404);
        await env.DB.prepare('UPDATE admin_mfa_factors SET label = ? WHERE id = ?').bind(cleanLabel(body.label, factor.label), factor.id).run();
        return json({ ok: true });
      }
      case 'recovery/regenerate': {
        if (!session) refuse('Confirm it is you with your second step first.', 403);
        if (!enrolled) refuse('Add a passkey or authenticator first.');
        const recoveryCodes = await makeRecoveryCodes(env, email, now);
        await logEvent(env, email, 'recovery-renewed', null, request, now);
        return json({ ok: true, recoveryCodes });
      }
      case 'sessions/revoke': {
        if (!session) refuse('Confirm it is you with your second step first.', 403);
        await env.DB.prepare('DELETE FROM admin_mfa_sessions WHERE email = ?').bind(email).run();
        await logEvent(env, email, 'signed-out-everywhere', null, request, now);
        return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
      }
      default: refuse('Not found.', 404);
    }
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    console.error('Admin security request failed', error);
    return json({ error: 'Something went wrong. Try again.' }, 500);
  }
}

async function sendCode(env, deps, email, kind, target, purpose, data, request, now, url) {
  const code = sixDigits();
  const id = b64u(random(18));
  await env.DB.prepare('INSERT INTO admin_mfa_challenges (id,email,purpose,data,expires_at) VALUES (?,?,?,?,?)')
    .bind(id, email, purpose, JSON.stringify({ ...data, codeHash: await hashHex(id + ':' + code) }), now + CHALLENGE_MS).run();
  const text = `Your Mobile Moallem code is ${code}. It expires in 10 minutes. Never share it; the team will never ask for it.`;
  try {
    if (kind === 'email') await deps.sendEmail(env, target, 'Your Mobile Moallem sign-in code', text + '\n\nIf you did not try to sign in, someone may know your Cloudflare sign-in. Tell the site owner.');
    else await deps.sendSms(env, target, text + `\n\n@${url.hostname} #${code}`);
  } catch (error) {
    console.error('Could not send code', error);
    await dropChallenge(env, id);
    refuse('The code could not be sent. Try again, or use another way.', 502);
  }
  await logEvent(env, email, 'code-sent', kind, request, now);
  return json({ challengeId: id, sentTo: kind === 'email' ? maskEmail(target) : maskPhone(target) });
}
