// Contact Support: visitors send a message from the site, which becomes a ticket. Nothing is emailed:
// editors see open tickets (and open error reports) under the notifications bell on staging, which reads
// the live site's copy, the same way error reports work.
import { takeQuota } from './error-reports.js';

const initialized = new WeakMap();
async function schema(db) {
  if (!initialized.has(db)) initialized.set(db, db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS support_tickets (id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL, topic TEXT NOT NULL, message TEXT NOT NULL, page TEXT NOT NULL, reporter TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, resolved_at INTEGER)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS support_tickets_status_date ON support_tickets(status, created_at)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS error_report_limits (key TEXT PRIMARY KEY, window INTEGER NOT NULL, count INTEGER NOT NULL)`)
  ]).catch(error => { initialized.delete(db); throw error; }));
  await initialized.get(db);
}

const TOPICS = ["question", "problem", "hymn", "suggestion", "other"];
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const clean = (value, max) => typeof value === "string" ? value.replace(/\r\n?/gu, "\n").replace(/[^\S\n]+/gu, " ").trim().slice(0, max) : "";
const ticketId = id => typeof id === "string" && /^[a-f0-9-]{36}$/u.test(id);

async function readJson(request, limit = 8192) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  let size = 0; const chunks = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
}

export async function supportTickets(request, env, { isEditor }) {
  const db = env.DB;
  if (request.method === "GET") {
    if (!isEditor(request)) return reply({ error: "Editor access required." }, 403);
    await schema(db);
    const open = (await db.prepare("SELECT id,name,contact,topic,message,page,status,note,created_at,resolved_at FROM support_tickets WHERE status='open' ORDER BY created_at DESC LIMIT 200").all()).results || [];
    const resolved = (await db.prepare("SELECT id,name,contact,topic,message,page,status,note,created_at,resolved_at FROM support_tickets WHERE status='resolved' ORDER BY resolved_at DESC LIMIT 50").all()).results || [];
    return reply({ open, resolved });
  }
  if (!["POST", "PATCH"].includes(request.method)) return reply({ error: "Method not allowed." }, 405, { Allow: "GET, POST, PATCH" });
  const origin = request.headers.get("origin");
  if (origin !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Please send your message from this site." }, 403);
  const body = await readJson(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Your message is too long or could not be read." }, 400);
  await schema(db);
  if (request.method === "PATCH") {
    if (!isEditor(request)) return reply({ error: "Editor access required." }, 403);
    if (!ticketId(body.id) || !["open", "resolved"].includes(body.status)) return reply({ error: "Invalid ticket." }, 400);
    const note = clean(body.note, 2000);
    await db.prepare("UPDATE support_tickets SET status=?, note=?, resolved_at=? WHERE id=?").bind(body.status, note, body.status === "resolved" ? Date.now() : null, body.id).run();
    return reply({ ok: true });
  }
  // A hidden field people can't see: a form that fills it in is a bot.
  if (typeof body.website === "string" && body.website.trim()) return reply({ ok: true }, 201);
  const name = clean(body.name, 80), contact = clean(body.contact, 160), message = clean(body.message, 3000), page = clean(body.page, 300);
  const topic = TOPICS.includes(body.topic) ? body.topic : "other";
  if (message.length < 10) return reply({ error: "Write at least 10 characters so we know how to help." }, 400);
  if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(contact)) return reply({ error: "Check your email address, or leave it blank." }, 400);
  const now = Date.now();
  const who = request.headers.get("oai-authenticated-user-email")?.toLowerCase() || request.headers.get("cf-connecting-ip") || "anonymous";
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("support:" + who)))).map(n => n.toString(16).padStart(2, "0")).join("");
  const shortWindow = Math.floor(now / 600000), dayWindow = Math.floor(now / 86400000);
  const limits = [["support-short:" + digest, shortWindow, 3, 600], ["support-day:" + digest, dayWindow, 10, 86400], ["support-site-day", dayWindow, 300, 86400]];
  for (const [key, window, max, seconds] of limits) {
    if (!await takeQuota(db, key, window, max)) return reply({ error: "You've sent several messages already. Please try again later." }, 429, { "Retry-After": String(seconds - Math.floor(now / 1000) % seconds) });
  }
  const duplicate = await db.prepare("SELECT id FROM support_tickets WHERE reporter=? AND message=? AND created_at>? LIMIT 1").bind(digest, message, now - 86400000).first();
  if (duplicate) return reply({ ok: true, duplicate: true }, 201);
  await db.prepare("INSERT INTO support_tickets (id,name,contact,topic,message,page,reporter,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), name, contact, topic, message, page, digest, now).run();
  return reply({ ok: true }, 201);
}

// What the bell shows editors: every open support ticket and error report, newest first.
export async function notifications(request, env, { isEditor }) {
  if (!isEditor(request)) return reply({ error: "Editor access required." }, 403);
  const db = env.DB;
  await schema(db);
  let reports = [];
  try {
    reports = (await db.prepare("SELECT id,hymn_id,title,section,kind,excerpt,message,created_at FROM error_reports WHERE status='open' ORDER BY created_at DESC LIMIT 100").all()).results || [];
  } catch (error) { if (!/no such table/iu.test(String(error?.message))) throw error; }
  const tickets = (await db.prepare("SELECT id,name,topic,message,page,created_at FROM support_tickets WHERE status='open' ORDER BY created_at DESC LIMIT 100").all()).results || [];
  const items = [
    ...reports.map(row => ({ type: "error", id: row.id, title: row.title, section: row.section, excerpt: row.excerpt, message: row.message, hymnId: row.hymn_id, createdAt: row.created_at })),
    ...tickets.map(row => ({ type: "support", id: row.id, title: row.name || "Someone", topic: row.topic, message: row.message, page: row.page, createdAt: row.created_at }))
  ].sort((a, b) => b.createdAt - a.createdAt);
  return reply({ items, count: items.length });
}
