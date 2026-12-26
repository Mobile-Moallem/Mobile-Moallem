// Update log: editor changes are recorded automatically as pending notes. An editor reviews them
// and approves them as a numbered update (1.0, 1.1, ... or a major bump to 2.0) shown on the site.
// Edits still go live immediately; approving only publishes the notes.

const json = (value, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const SECTION_NAMES = { hazzat: "Hazzat", english: "English", coptic: "Coptic" };
const MAX_SUMMARY = 300;

const schemaReady = new WeakMap();
export async function ensureUpdateSchema(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS change_log (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    summary_edited INTEGER DEFAULT 0 NOT NULL,
    editor_email TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    update_id TEXT,
    dismissed INTEGER DEFAULT 0 NOT NULL
  )`).run();
  // One pending note per kind of change per item, so repeated saves update a note instead of piling up.
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_change_log_pending ON change_log (kind, target_id) WHERE update_id IS NULL AND dismissed = 0").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS site_updates (
    id TEXT PRIMARY KEY NOT NULL,
    major INTEGER NOT NULL,
    minor INTEGER NOT NULL,
    notes_json TEXT NOT NULL,
    approved_by TEXT,
    approved_at INTEGER NOT NULL,
    UNIQUE (major, minor)
  )`).run();
}
async function ready(db) {
  // Cache per database binding, but retry if a previous attempt failed.
  if (!schemaReady.has(db)) schemaReady.set(db, ensureUpdateSchema(db).catch(error => { schemaReady.delete(db); throw error; }));
  return schemaReady.get(db);
}

const clean = (value, max = MAX_SUMMARY) => typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
const editorEmail = request => (request.headers.get("oai-authenticated-user-email") || "").toLowerCase() || null;
const prettify = id => clean(String(id || "").split("/").pop().replace(/[-_]+/gu, " ")).replace(/\b\p{Ll}/gu, c => c.toUpperCase());
const version = row => row.major + "." + row.minor;
async function ensureBackupTable(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS site_updates_backup (id TEXT PRIMARY KEY NOT NULL, rows_json TEXT NOT NULL, email TEXT, created_at INTEGER NOT NULL)").run();
}

async function hymnTitle(db, hymnId, row) {
  const presentation = await db.prepare("SELECT title FROM hymn_library_presentation WHERE hymn_id = ?").bind(hymnId).first().catch(() => null);
  return clean(presentation?.title) || clean(row?.title) || prettify(hymnId);
}

export async function recordChange(db, { kind, target, summary, email, detail = null }) {
  summary = clean(summary);
  if (!summary || !kind || !target) return;
  await ready(db);
  const now = Date.now();
  await db.prepare(`INSERT INTO change_log (id,kind,target_id,summary,editor_email,detail,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(kind,target_id) WHERE update_id IS NULL AND dismissed = 0 DO UPDATE SET
      summary = CASE WHEN change_log.summary_edited = 1 THEN change_log.summary ELSE excluded.summary END,
      editor_email = excluded.editor_email, updated_at = excluded.updated_at`)
    .bind(crypto.randomUUID(), kind, target, summary, email, detail, now, now).run();
}

// Routes whose successful editor writes are logged.
const LOGGED = new Set([
  "POST /api/library/season", "POST /api/library/category", "POST /api/library/hymn", "POST /api/library/hymn-state",
  "PUT /api/project", "POST /api/project/complete", "POST /api/project/publish-alignment", "POST /api/recording-clip",
  "PUT /api/upload/audio", "PUT /api/upload/hazzat", "POST /api/upload/hazzat-score", "POST /api/reference-alignment",
  "PUT /api/library/season-icon", "DELETE /api/library/season-icon", "POST /api/library/season-lock", "POST /api/library/season-order"
]);
const JSON_BODY = new Set(["POST /api/library/season-lock", "POST /api/library/hymn-state", "POST /api/project/publish-alignment", "POST /api/recording-clip", "POST /api/reference-alignment"]);

// Called before the edit runs: captures what the change needs to be described afterwards.
export async function beforeChange(request, env, { isEditor, getRow, validId }) {
  const url = new URL(request.url);
  const route = request.method + " " + url.pathname;
  if (!LOGGED.has(route) || !isEditor(request)) return null;
  const hymnId = url.searchParams.get("hymnId") || "";
  const context = { route, hymnId, section: url.searchParams.get("section") || "hazzat", email: editorEmail(request), body: null, before: null, hadScore: false };
  if (route.endsWith(" /api/library/season-icon")) context.seasonName = (url.searchParams.get("name") || "").slice(0, 120);
  if (JSON_BODY.has(route)) { try { context.body = await request.clone().json(); } catch {} }
  if (route === "POST /api/library/hymn-state" && context.body?.action === "rename" && validId(context.body.hymnId)) {
    await ready(env.DB);
    // Keep the name from before the first pending rename, so "A to B" then "B to C" reads "A to C".
    const earlier = await env.DB.prepare("SELECT detail FROM change_log WHERE kind = 'hymn-renamed' AND target_id = ? AND update_id IS NULL AND dismissed = 0").bind(context.body.hymnId).first();
    context.renamedFrom = earlier?.detail || await hymnTitle(env.DB, context.body.hymnId, await getRow(env.DB, context.body.hymnId));
  }
  if (validId(hymnId)) {
    context.before = await getRow(env.DB, hymnId);
    if (route === "POST /api/upload/hazzat-score" || route === "PUT /api/upload/hazzat") {
      const score = await env.DB.prepare("SELECT 1 AS present FROM hazzat_score_active WHERE hymn_id = ?").bind(hymnId).first().catch(() => null);
      context.hadScore = Boolean(score) || Boolean(context.before?.notation_html || context.before?.notation_key);
    }
  }
  return context;
}

// Called after a successful edit: turns it into one or more pending notes.
export async function afterChange(context, response, env, { getRow }) {
  const { route, hymnId, email, body, before } = context;
  const db = env.DB;
  const log = (kind, target, summary) => recordChange(db, { kind, target, summary, email });
  let data = null;
  try { data = await response.json(); } catch {}
  if (route === "POST /api/library/season" && data?.node) return log("season-added", data.node.id, "Added the season: " + data.node.name);
  if (route === "POST /api/library/category" && data?.node) return log("category-added", data.node.id, "Added the section: " + data.node.name);
  if (route === "POST /api/library/hymn" && data?.node) return log("hymn-added", data.node.id, "Added hymn " + data.node.name);
  if ((route === "PUT /api/library/season-icon" || route === "DELETE /api/library/season-icon") && data?.seasonId) {
    const name = clean(context.seasonName) || prettify(data.seasonId);
    return log("season-icon", data.seasonId, (data.icon ? "Changed the icon of the season " : "Removed the icon of the season ") + name);
  }
  if (route === "POST /api/library/season-order" && data?.seasonOrder) return log("seasons-reordered", "seasons", "Reordered the seasons");
  if (route === "POST /api/library/season-lock" && data?.seasonId) {
    const name = clean(body?.name) || prettify(data.seasonId);
    return log("season-lock", data.seasonId, (data.locked ? "Marked the season " + name + " as coming soon" : "Opened the season " + name + " to everyone"));
  }
  if (route === "POST /api/library/hymn-state" && body) {
    if (body.action === "rename") {
      const from = context.renamedFrom || prettify(body.hymnId), to = clean(body.title);
      return recordChange(db, { kind: "hymn-renamed", target: body.hymnId, summary: "Renamed " + from + " to " + to, email, detail: from });
    }
    if (body.action === "remove") return log("hymn-removed", body.hymnId, "Removed hymn " + await hymnTitle(db, body.hymnId));
    if (body.action === "restore") return log("hymn-restored", body.hymnId, "Restored hymn " + await hymnTitle(db, body.hymnId));
    if (body.action === "reorder") {
      const folder = body.folderId || body.categoryId;
      return log("hymns-reordered", (body.seasonId || "") + "/" + folder, "Reordered the hymns in " + prettify(folder));
    }
    return;
  }
  const title = await hymnTitle(db, hymnId, before || await getRow(db, hymnId));
  if (route === "PUT /api/project") {
    const after = await getRow(db, hymnId);
    if (!after) return;
    const changed = column => (before?.[column] || "") !== (after[column] || "");
    const timingColumns = ["timings_json", "coptic_timings_json", "hazzat_timings_json", "hazzat_line_timings_json", "hazzat_note_timings_json"];
    const timing = column => before ? changed(column) : JSON.parse(after[column] || "[]").some(Number.isFinite);
    if (!before) return log("hymn-added", hymnId, "Added hymn " + title);
    if (changed("text_content") || changed("coptic_text")) await log("words", hymnId, "Edited the words of " + title);
    if (changed("notation_html")) await log("hazzat", hymnId, "Edited the Hazzat of " + title);
    for (const [column, section] of [["recording_url", "hazzat"], ["english_recording_url", "english"], ["coptic_recording_url", "coptic"]]) {
      if (changed(column)) await log("recording:" + section, hymnId, (before[column] ? "Changed the " : "Added the ") + SECTION_NAMES[section] + " recording of " + title);
    }
    if (timingColumns.some(timing)) await log("timings", hymnId, "Updated the syncing of " + title);
    return;
  }
  if (route === "POST /api/project/complete") return log("published", hymnId, "Published " + title);
  if (route === "POST /api/project/publish-alignment") {
    const section = body?.section;
    const summary = section === "hazzat" ? "Synced recording with Hazzat for " + title
      : section in SECTION_NAMES ? "Synced the " + SECTION_NAMES[section] + " recording with the words of " + title
      : "Synced the recording of " + title;
    return log("synced:" + (section || "all"), hymnId, summary);
  }
  if (route === "POST /api/recording-clip") {
    const section = SECTION_NAMES[body?.section] || "";
    return log("clip:" + (body?.section || ""), hymnId, (body?.action === "clear" ? "Reset the trim of the " : "Trimmed the ") + section + " recording of " + title);
  }
  if (route === "PUT /api/upload/audio") {
    const column = { hazzat: "recording_url", english: "english_recording_url", coptic: "coptic_recording_url" }[context.section];
    if (!column) return;
    return log("recording:" + context.section, hymnId, (before?.[column] ? "Changed the " : "Added the ") + SECTION_NAMES[context.section] + " recording of " + title);
  }
  if (route === "PUT /api/upload/hazzat" || route === "POST /api/upload/hazzat-score") {
    return log("hazzat", hymnId, (context.hadScore ? "Replaced the Hazzat of the hymn " : "Added the Hazzat of the hymn ") + title);
  }
  if (route === "POST /api/reference-alignment" && body?.action === "save") return log("timings", hymnId, "Updated the syncing of " + title);
}

async function latest(db) {
  return db.prepare("SELECT major,minor FROM site_updates ORDER BY major DESC, minor DESC LIMIT 1").first();
}
function nextVersions(row) {
  if (!row) return { minor: { major: 1, minor: 0 }, major: { major: 1, minor: 0 } };
  return { minor: { major: row.major, minor: row.minor + 1 }, major: { major: row.major + 1, minor: 0 } };
}
// Staging's Update Log is the only one: the live site's copy is overwritten with it and never read.
// Its updates, oldest first, are numbered 1.0, 1.1, 1.2… jumping to the next whole number at each
// update marked major.
async function allUpdates(db) {
  return (await db.prepare("SELECT id,major,minor,notes_json,approved_by,approved_at FROM site_updates").all()).results || [];
}
async function stagingHistory(db) {
  return (await allUpdates(db)).map(row => ({ id: row.id, row }))
    .sort((a, b) => a.row.approved_at - b.row.approved_at || a.id.localeCompare(b.id));
}
// Replace the live site's Update Log with staging's, in one batch.
async function mirrorToLive(db, liveDb) {
  const rows = await allUpdates(db);
  await liveDb.batch([
    liveDb.prepare("DELETE FROM site_updates"),
    ...rows.map(row => liveDb.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_by,approved_at) VALUES (?,?,?,?,?,?)")
      .bind(row.id, row.major, row.minor, row.notes_json, row.approved_by ?? null, row.approved_at))
  ]);
}
function numberHistory(items, majors) {
  let major = 1, minor = -1;
  return items.map((item, index) => {
    if (index && majors.has(item.id)) { major += 1; minor = 0; } else minor += 1;
    return { ...item, next: { major, minor } };
  });
}
// Updates that already jump to a new whole number keep that jump.
const keptMajors = items => new Set(items.filter((item, index) => index && item.row.minor === 0 && item.row.major > 1).map(item => item.id));

async function pendingEntries(db) {
  return (await db.prepare("SELECT id,kind,target_id,summary,editor_email,created_at,updated_at FROM change_log WHERE update_id IS NULL AND dismissed = 0 ORDER BY created_at, id").all()).results || [];
}

// On staging, notes about changes that aren't on the live site yet wait for the push. Notes and
// numbers come only from staging; after each approval the live site's Update Log is replaced with
// staging's (liveDb is written to, never read).
export async function updatesApi(request, env, { isEditor, sameOrigin, waitingTargets = async () => null, liveDb = null }) {
  const url = new URL(request.url);
  const db = env.DB;
  await ready(db);
  if (liveDb) await ready(liveDb);
  const newest = () => latest(db);
  let waiting = null;
  const pending = async () => {
    const entries = await pendingEntries(db);
    if (!liveDb) return entries;
    waiting ??= await waitingTargets(env) || new Set();
    return entries.filter(entry => !waiting.has(entry.target_id));
  };
  if (url.pathname === "/api/updates" && request.method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
    const rows = (await db.prepare("SELECT major,minor,notes_json,approved_at FROM site_updates ORDER BY major DESC, minor DESC LIMIT ?").bind(limit).all()).results || [];
    return json({ updates: rows.map(row => ({ version: version(row), approvedAt: row.approved_at, notes: JSON.parse(row.notes_json || "[]") })) });
  }
  if (!isEditor(request)) return json({ error: "Editor access required." }, 403);
  if (url.pathname === "/api/updates/pending" && request.method === "GET") {
    const next = nextVersions(await newest());
    const entries = await pending();
    return json({
      entries: entries.map(row => ({ id: row.id, kind: row.kind, summary: row.summary, editor: row.editor_email, updatedAt: row.updated_at })),
      waitingForPush: liveDb ? (await pendingEntries(db)).length - entries.length : 0,
      nextVersion: { minor: version(next.minor), major: version(next.major) }
    });
  }
  // One-time rescue of past updates that only the live site has (made there before editing was
  // locked). Read only when an editor asks; they are copied to staging and then copied back.
  if (url.pathname === "/api/updates/live-only" && request.method === "GET") {
    if (!liveDb) return json({ updates: [] });
    const have = new Set((await allUpdates(db)).map(row => row.id));
    const rows = (await allUpdates(liveDb)).filter(row => !have.has(row.id)).sort((a, b) => a.approved_at - b.approved_at);
    return json({ updates: rows.map(row => ({ id: row.id, version: version(row), approvedAt: row.approved_at, notes: JSON.parse(row.notes_json || "[]") })) });
  }
  if (url.pathname === "/api/updates/history" && request.method === "GET") {
    const items = await stagingHistory(db);
    const numbered = numberHistory(items, keptMajors(items));
    const out = numbered.map(({ id, row, next }) => ({
      id, approvedAt: row.approved_at, notes: JSON.parse(row.notes_json || "[]"), current: version(row), suggested: version(next), major: Boolean(next.minor === 0 && next.major > 1)
    }));
    // Needs fixing when the numbers don't count up in date order (1.0, 1.1, … with jumps only at majors).
    const needsFix = out.some(item => item.current !== item.suggested);
    return json({ updates: out, needsFix, copiesToLive: Boolean(liveDb) });
  }
  if (!sameOrigin(request)) return json({ error: "Invalid request origin." }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid update data." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid update data." }, 400);
  const now = Date.now();
  if (url.pathname === "/api/updates/pending" && request.method === "POST") {
    if (body.action === "add") {
      const summary = clean(body.summary);
      if (!summary) return json({ error: "Write the note first." }, 400);
      await recordChange(db, { kind: "note", target: crypto.randomUUID(), summary, email: editorEmail(request) });
      return json({ saved: true });
    }
    if (typeof body.id !== "string" || body.id.length > 64) return json({ error: "Choose a pending note." }, 400);
    if (body.action === "edit") {
      const summary = clean(body.summary);
      if (!summary) return json({ error: "A note can't be empty. Remove it instead." }, 400);
      const result = await db.prepare("UPDATE change_log SET summary = ?, summary_edited = 1, updated_at = ? WHERE id = ? AND update_id IS NULL AND dismissed = 0").bind(summary, now, body.id).run();
      if (result?.meta?.changes === 0) return json({ error: "That note is no longer pending. Reload the list." }, 409);
      return json({ saved: true });
    }
    if (body.action === "dismiss") {
      await db.prepare("UPDATE change_log SET dismissed = 1, updated_at = ? WHERE id = ? AND update_id IS NULL").bind(now, body.id).run();
      return json({ saved: true });
    }
    return json({ error: "Unknown change." }, 400);
  }
  if (url.pathname === "/api/updates/import-live" && request.method === "POST") {
    if (!liveDb) return json({ error: "There is no live site to copy from here." }, 400);
    const staged = await allUpdates(db), have = new Set(staged.map(row => row.id));
    const wanted = Array.isArray(body.ids) ? body.ids : null;
    if (!wanted || !wanted.length || wanted.length > 500 || !wanted.every(id => typeof id === "string")) return json({ error: "Choose the updates to copy." }, 400);
    const found = (await allUpdates(liveDb)).filter(row => wanted.includes(row.id) && !have.has(row.id));
    if (found.length !== new Set(wanted).size) return json({ error: "The live site's updates changed meanwhile. Reload and try again." }, 409);
    // Number everything in date order; updates staging already marked major keep their jump.
    const items = [...staged, ...found].map(row => ({ id: row.id, row })).sort((a, b) => a.row.approved_at - b.row.approved_at || a.id.localeCompare(b.id));
    const majors = keptMajors(items.filter(item => have.has(item.id)));
    const numbered = numberHistory(items, majors);
    await ensureBackupTable(db);
    await db.prepare("INSERT INTO site_updates_backup (id,rows_json,email,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(), JSON.stringify({ staging: staged, imported: found }), editorEmail(request), now).run();
    await db.batch([
      db.prepare("DELETE FROM site_updates"),
      ...numbered.map(({ row, next }) => db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_by,approved_at) VALUES (?,?,?,?,?,?)")
        .bind(row.id, next.major, next.minor, row.notes_json, row.approved_by ?? null, row.approved_at))
    ]);
    try { await mirrorToLive(db, liveDb); }
    catch (error) {
      console.error("Update log: could not copy the list to the live site", error);
      return json({ imported: found.length, liveCopied: false, error: "Copied to staging, but the live site could not be updated. Save the numbers to try again." }, 502);
    }
    return json({ imported: found.length, liveCopied: true, latest: numbered.length ? version(numbered.at(-1).next) : null });
  }
  // Edit, merge or delete past updates on staging. Afterwards every update is numbered again in date
  // order (major jumps kept) and the live site gets the new list. A backup is kept each time.
  if (url.pathname === "/api/updates/manage" && request.method === "POST") {
    const items = await stagingHistory(db), byId = new Map(items.map(item => [item.id, item]));
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
    if (!ids.length || ids.length > 500 || !ids.every(id => typeof id === "string" && byId.has(id))) return json({ error: "Those updates changed meanwhile. Reload and try again." }, 409);
    let kept = items, mergedInto = null;
    const majors = keptMajors(items);
    if (body.action === "edit") {
      if (ids.length !== 1) return json({ error: "Edit one update at a time." }, 400);
      const notes = Array.isArray(body.notes) ? body.notes.map(note => clean(note)).filter(Boolean) : [];
      if (!notes.length || notes.length > 300) return json({ error: "An update needs at least one note. Delete it instead." }, 400);
      kept = items.map(item => item.id === ids[0] ? { ...item, row: { ...item.row, notes_json: JSON.stringify(notes) } } : item);
    } else if (body.action === "merge") {
      if (ids.length < 2) return json({ error: "Choose at least two updates to merge." }, 400);
      // The merged update takes the newest date (when the last of them was published) and keeps
      // every note, oldest first, without repeats.
      const chosen = items.filter(item => ids.includes(item.id));
      const target = chosen.at(-1);
      const notes = [...new Set(chosen.flatMap(item => JSON.parse(item.row.notes_json || "[]")))];
      if (chosen.some(item => majors.has(item.id))) majors.add(target.id);
      mergedInto = target.id;
      kept = items.filter(item => !ids.includes(item.id) || item.id === target.id)
        .map(item => item.id === target.id ? { ...item, row: { ...item.row, notes_json: JSON.stringify(notes) } } : item);
    } else if (body.action === "delete") {
      kept = items.filter(item => !ids.includes(item.id));
    } else return json({ error: "Unknown change." }, 400);
    const numbered = numberHistory(kept, new Set([...majors].filter(id => kept.some(item => item.id === id))));
    await ensureBackupTable(db);
    await db.prepare("INSERT INTO site_updates_backup (id,rows_json,email,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(), JSON.stringify({ staging: items.map(item => item.row), action: body.action }), editorEmail(request), now).run();
    await db.batch([
      db.prepare("DELETE FROM site_updates"),
      ...numbered.map(({ row, next }) => db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_by,approved_at) VALUES (?,?,?,?,?,?)")
        .bind(row.id, next.major, next.minor, row.notes_json, row.approved_by ?? null, row.approved_at)),
      ...(mergedInto ? ids.filter(id => id !== mergedInto).map(id => db.prepare("UPDATE change_log SET update_id = ? WHERE update_id = ?").bind(mergedInto, id)) : [])
    ]);
    if (liveDb) {
      try { await mirrorToLive(db, liveDb); }
      catch (error) {
        console.error("Update log: could not copy the list to the live site", error);
        return json({ saved: true, liveCopied: false, error: "Saved on staging, but the live site could not be updated. Try again." }, 502);
      }
    }
    return json({ saved: true, liveCopied: Boolean(liveDb), count: numbered.length });
  }
  if (url.pathname === "/api/updates/renumber" && request.method === "POST") {
    const items = await stagingHistory(db);
    const order = items.map(item => item.id);
    if (!Array.isArray(body.order) || JSON.stringify(body.order) !== JSON.stringify(order)) return json({ error: "The updates changed meanwhile. Reload and check the numbers again." }, 409);
    if (!Array.isArray(body.majors) || body.majors.length > order.length || !body.majors.every(id => order.includes(id))) return json({ error: "Choose which updates are major." }, 400);
    const numbered = numberHistory(items, new Set(body.majors));
    await ensureBackupTable(db);
    const backup = JSON.stringify({ staging: await allUpdates(db) });
    await db.prepare("INSERT INTO site_updates_backup (id,rows_json,email,created_at) VALUES (?,?,?,?)").bind(crypto.randomUUID(), backup, editorEmail(request), now).run();
    await db.batch([
      db.prepare("DELETE FROM site_updates"),
      ...numbered.map(({ row, next }) => db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_by,approved_at) VALUES (?,?,?,?,?,?)")
        .bind(row.id, next.major, next.minor, row.notes_json, row.approved_by ?? null, row.approved_at))
    ]);
    const latestVersion = numbered.length ? version(numbered.at(-1).next) : null;
    if (liveDb) {
      try { await mirrorToLive(db, liveDb); }
      catch (error) {
        console.error("Update log: could not copy the list to the live site", error);
        return json({ renumbered: numbered.length, latest: latestVersion, liveCopied: false, error: "Saved on staging, but the live site could not be updated. Try again." }, 502);
      }
    }
    return json({ renumbered: numbered.length, latest: latestVersion, liveCopied: Boolean(liveDb) });
  }
  if (url.pathname === "/api/updates/approve" && request.method === "POST") {
    const ids = body.entryIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 300 || !ids.every(id => typeof id === "string" && id.length <= 64) || new Set(ids).size !== ids.length) return json({ error: "Choose the notes to include." }, 400);
    if (!["minor", "major"].includes(body.bump)) return json({ error: "Choose how to number this update." }, 400);
    const entries = await pending();
    const pendingIds = new Set(entries.map(entry => entry.id));
    // Everyone approves exactly what they reviewed: if notes were added, edited away, or approved by someone else meanwhile, reload first.
    if (ids.length !== pendingIds.size || !ids.every(id => pendingIds.has(id))) return json({ error: "The pending changes were updated by someone else. Reload and review them again." }, 409);
    const target = nextVersions(await newest())[body.bump];
    if (typeof body.expectedVersion === "string" && body.expectedVersion !== version(target)) return json({ error: "Another update was approved meanwhile. Reload to see the new number." }, 409);
    const updateId = crypto.randomUUID();
    const notes = entries.map(entry => entry.summary);
    try {
      await db.batch([
        db.prepare("INSERT INTO site_updates (id,major,minor,notes_json,approved_by,approved_at) VALUES (?,?,?,?,?,?)").bind(updateId, target.major, target.minor, JSON.stringify(notes), editorEmail(request), now),
        ...ids.map(id => db.prepare("UPDATE change_log SET update_id = ? WHERE id = ? AND update_id IS NULL AND dismissed = 0").bind(updateId, id))
      ]);
    } catch (error) {
      if (/unique|constraint/iu.test(String(error?.message))) return json({ error: "Another update was approved meanwhile. Reload to see the new number." }, 409);
      throw error;
    }
    if (liveDb) {
      try {
        await mirrorToLive(db, liveDb);
      } catch (error) {
        console.error("Update log: could not copy the update to the live site", error);
        return json({ update: { version: version(target), approvedAt: now, notes }, liveCopied: false, error: "Approved on staging, but it could not be copied to the live site. Try again later." }, 502);
      }
    }
    return json({ update: { version: version(target), approvedAt: now, notes } });
  }
  return json({ error: "Not found." }, 404);
}
