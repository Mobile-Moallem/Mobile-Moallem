// Staging vs live: compares the hymn data in staging's database (env.DB) with the live site's
// (env.LIVE_DB, bound on staging only): it reports what differs and which side changed last, and
// copies chosen parts of a hymn from one site to the other ("bring back" now, "push" later), keeping
// what it replaced so the copy can be undone.

const NOT_COMPARED = new Set(["updated_at", "owner_email"]);

// Each table that holds hymn data: the column that names the hymn, and what its columns are called
// in the report. A column not listed falls under the table's own label.
const HYMN_TABLES = [
  { table: "hymn_projects", key: "hymn_id", label: "Details", areas: {
    title: "Title", season: "Details", service: "Details", status: "Complete status", completed_at: "Complete status",
    text_content: "English words", coptic_text: "Coptic words", arabic_text: "Arabic words", coptic_english_text: "Coptic English",
    timings_json: "English timings", coptic_timings_json: "Coptic timings",
    hazzat_timings_json: "Hazzat timings", hazzat_line_timings_json: "Hazzat timings", hazzat_note_timings_json: "Hazzat timings",
    recording_url: "Hazzat recording", recording_key: "Hazzat recording",
    english_recording_url: "English recording", english_recording_key: "English recording",
    coptic_recording_url: "Coptic recording", coptic_recording_key: "Coptic recording",
    notation_html: "Hazzat notation", notation_key: "Hazzat notation"
  } },
  { table: "hymn_library_state", key: "hymn_id", label: "Position", areas: { is_removed: "Removed from the library" } },
  { table: "hymn_library_presentation", key: "hymn_id", label: "Position", areas: { title: "Title", views: "Reader shows", cantor: "Cantor", hazzat_cantor: "Cantor" } },
  { table: "hymn_repeat_sections", key: "hymn_id", label: "Repeat sections" },
  { table: "hymn_recording_clips", key: "hymn_id", label: "Recording clips", many: ["section"] },
  { table: "hazzat_score_active", key: "hymn_id", label: "Hazzat score" },
  { table: "hazzat_score_pages", key: "hymn_id", label: "Hazzat score", many: ["score_version", "page_index"] },
  { table: "hymn_title_inheritance", key: "target_hymn_id", label: "Title" }
];
const MEDIA_COLUMNS = ["recording_key", "english_recording_key", "coptic_recording_key", "notation_key", "object_key"];
const AREA_ORDER = ["Added to the library", "Title", "Place in the library", "Position", "Removed from the library", "Reader shows", "Cantor", "Details",
  "English words", "Coptic words", "Arabic words", "Coptic English", "English timings", "Coptic timings", "Hazzat timings", "English recording", "Coptic recording",
  "Hazzat recording", "Recording clips", "Hazzat notation", "Hazzat score", "Repeat sections", "Complete status"];

export const liveSyncAvailable = env => Boolean(env.LIVE_DB) && !["production", "preview"].includes(String(env.SITE_ENVIRONMENT || "").toLowerCase());

async function rows(db, sql) {
  try { return (await db.prepare(sql).all()).results || []; }
  catch (error) { if (/no such table/i.test(String(error?.message))) return []; throw error; }
}
const comparable = row => JSON.stringify(Object.keys(row).filter(column => !NOT_COMPARED.has(column)).sort().map(column => [column, row[column] ?? null]));

// Every row of a hymn table, grouped by hymn, and within a hymn by the row's own key.
async function tableByHymn(db, spec) {
  const grouped = new Map();
  for (const row of await rows(db, `SELECT * FROM ${spec.table}`)) {
    const hymnId = row[spec.key];
    if (!grouped.has(hymnId)) grouped.set(hymnId, new Map());
    grouped.get(hymnId).set((spec.many || []).map(column => row[column]).join("|"), row);
  }
  return grouped;
}

function differingAreas(spec, staging, live) {
  const areas = new Set();
  const area = column => spec.areas?.[column] || spec.label;
  for (const id of new Set([...staging.keys(), ...live.keys()])) {
    const a = staging.get(id), b = live.get(id);
    if (!a || !b) {
      // A row on one side only: name what it holds, not just the table.
      const row = a || b, before = areas.size;
      if (!spec.many) for (const [column, value] of Object.entries(row)) {
        if (!NOT_COMPARED.has(column) && column !== spec.key && value != null && value !== "" && value !== "[]") areas.add(area(column));
      }
      if (areas.size === before) areas.add(spec.label);
      continue;
    }
    if (spec.many) { if (comparable(a) !== comparable(b)) areas.add(spec.label); continue; }
    for (const column of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (NOT_COMPARED.has(column)) continue;
      if (JSON.stringify(a[column] ?? null) !== JSON.stringify(b[column] ?? null)) areas.add(area(column));
    }
  }
  return areas;
}
const latest = groups => Math.max(0, ...groups.flatMap(group => [...group.values()].map(row => Number(row.updated_at) || 0)));
const sortAreas = areas => [...areas].sort((a, b) => AREA_ORDER.indexOf(a) - AREA_ORDER.indexOf(b));

function state(onStaging, onLive, stagingUpdated, liveUpdated) {
  if (!onLive) return "staging-only";
  if (!onStaging) return "live-only";
  return liveUpdated > stagingUpdated ? "live-newer" : "staging-newer";
}

export async function compareSites(env, { media = true } = {}) {
  const [stagingNodes, liveNodes] = await Promise.all([rows(env.DB, "SELECT * FROM library_nodes"), rows(env.LIVE_DB, "SELECT * FROM library_nodes")]);
  const nodeMap = list => new Map(list.map(row => [row.node_id, row]));
  const sNodes = nodeMap(stagingNodes), lNodes = nodeMap(liveNodes);
  const hymns = new Map();
  const entry = hymnId => {
    if (!hymns.has(hymnId)) hymns.set(hymnId, { id: hymnId, areas: new Set(), staging: [], live: [], onStaging: false, onLive: false, keys: new Set() });
    return hymns.get(hymnId);
  };
  for (const spec of HYMN_TABLES) {
    const [staging, live] = await Promise.all([tableByHymn(env.DB, spec), tableByHymn(env.LIVE_DB, spec)]);
    for (const hymnId of new Set([...staging.keys(), ...live.keys()])) {
      const item = entry(hymnId), a = staging.get(hymnId) || new Map(), b = live.get(hymnId) || new Map();
      for (const area of differingAreas(spec, a, b)) item.areas.add(area);
      item.staging.push(a); item.live.push(b);
      if (a.size) item.onStaging = true;
      if (b.size) item.onLive = true;
      if (spec.table === "hymn_projects") item.stagingProject = a.get("") || null;
      for (const row of a.values()) for (const column of MEDIA_COLUMNS) if (row[column]) item.keys.add(row[column]);
    }
  }
  // Hymns the editors added appear in library_nodes as well.
  for (const id of new Set([...sNodes.keys(), ...lNodes.keys()])) {
    const a = sNodes.get(id), b = lNodes.get(id), type = (a || b).node_type;
    if (type !== "hymn") continue;
    const item = entry(id);
    item.staging.push(new Map(a ? [["", a]] : [])); item.live.push(new Map(b ? [["", b]] : []));
    if (a) item.onStaging = true;
    if (b) item.onLive = true;
    if (!a || !b) { item.areas.add("Added to the library"); continue; }
    if (a.name !== b.name) item.areas.add("Title");
    if (a.season_id !== b.season_id || a.category_id !== b.category_id) item.areas.add("Place in the library");
    if (a.status !== b.status) item.areas.add("Complete status");
  }

  const title = id => {
    const pick = groups => groups.flatMap(group => [...group.values()]).find(row => row.title || (row.node_type === "hymn" && row.name));
    const item = hymns.get(id), row = pick(item.staging) || pick(item.live);
    return row?.title || row?.name || id;
  };
  const seasonOf = id => {
    const item = hymns.get(id), row = [...item.staging, ...item.live].flatMap(group => [...group.values()]).find(row => row.season_id || row.season);
    return row?.season_id || row?.season || String(id).split("/")[0] || null;
  };
  const differences = [];
  for (const item of hymns.values()) {
    if (!item.areas.size) continue;
    const stagingUpdated = latest(item.staging), liveUpdated = latest(item.live);
    differences.push({ kind: "hymn", id: item.id, title: title(item.id), season: seasonOf(item.id), state: state(item.onStaging, item.onLive, stagingUpdated, liveUpdated),
      areas: item.onStaging && item.onLive ? sortAreas(item.areas) : ["Whole hymn"],
      // A hymn goes live only once it is marked complete on staging.
      complete: !item.stagingProject || item.stagingProject.status === "complete", stagingUpdated: stagingUpdated || null, liveUpdated: liveUpdated || null, keys: [...item.keys] });
  }
  for (const id of new Set([...sNodes.keys(), ...lNodes.keys()])) {
    const a = sNodes.get(id), b = lNodes.get(id), type = (a || b).node_type;
    if (type === "hymn" || (a && b && comparable(a) === comparable(b))) continue;
    const areas = !a || !b ? ["Added to the library"] : [a.name !== b.name ? "Title" : "Place in the library"];
    differences.push({ kind: type, id, title: (a || b).name, season: (a || b).season_id || null, state: state(Boolean(a), Boolean(b), Number(a?.updated_at) || 0, Number(b?.updated_at) || 0),
      areas, complete: true, stagingUpdated: Number(a?.updated_at) || null, liveUpdated: Number(b?.updated_at) || null, keys: [] });
  }

  // Recordings and scores that staging's copy uses but the live site's storage doesn't have yet.
  if (media && env.LIVE_MEDIA && env.BUCKET) {
    let checked = 0;
    for (const item of differences) {
      item.filesToCopy = 0;
      for (const key of item.keys) {
        if (++checked > 400) { item.filesToCopy = null; break; }
        if (!(await env.LIVE_MEDIA.head(key)) && await env.BUCKET.head(key)) item.filesToCopy++;
      }
    }
  }
  for (const item of differences) delete item.keys;
  const rank = { "live-only": 0, "live-newer": 1, "staging-only": 2, "staging-newer": 3 };
  differences.sort((a, b) => rank[a.state] - rank[b.state] || String(a.title).localeCompare(String(b.title)));
  const counts = Object.fromEntries(Object.keys(rank).map(key => [key, differences.filter(item => item.state === key).length]));
  return { differences, counts, comparedAt: Date.now() };
}

export async function compareSitesResponse(request, env, { isEditor, json }) {
  if (!isEditor(request)) return json({ error: "Only an editor can compare the sites." }, 403);
  if (!liveSyncAvailable(env)) return json({ available: false, differences: [], counts: {} });
  try { return json({ available: true, ...(await compareSites(env)) }, 200); }
  catch (error) { console.error("Could not compare staging with the live site", error); return json({ error: "The live site could not be reached. Try again." }, 502); }
}

// ---- Copying between the sites -------------------------------------------------------------------

const NODE_TABLE = { table: "library_nodes", key: "node_id", label: "Added to the library",
  areas: { name: "Title", season_id: "Place in the library", category_id: "Place in the library", status: "Complete status" } };
const COPY_TABLES = [...HYMN_TABLES, NODE_TABLE];
const safeName = name => /^[a-z_]+$/u.test(name);

async function rowsFor(db, spec, id) {
  try { return (await db.prepare(`SELECT * FROM ${spec.table} WHERE ${spec.key} = ?`).bind(id).all()).results || []; }
  catch (error) { if (/no such table/i.test(String(error?.message))) return []; throw error; }
}
async function insertRow(db, table, row) {
  const columns = Object.keys(row).filter(safeName);
  await db.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).bind(...columns.map(c => row[c] ?? null)).run();
}

// Everything the target holds for one item, so a copy can be undone.
async function snapshot(db, item) {
  const tables = item.kind === "hymn" ? COPY_TABLES : [NODE_TABLE];
  const result = {};
  for (const spec of tables) result[spec.table] = await rowsFor(db, spec, item.id);
  return result;
}
async function restore(db, item, saved) {
  for (const spec of COPY_TABLES) {
    if (!(spec.table in saved)) continue;
    await db.prepare(`DELETE FROM ${spec.table} WHERE ${spec.key} = ?`).bind(item.id).run();
    for (const row of saved[spec.table]) await insertRow(db, spec.table, row);
  }
}

// Copy the chosen areas of one item from `from` to `to`. "Whole hymn" (or "Added to the library")
// copies everything. Returns the media keys the copied rows use.
async function copyItem({ from, to }, item, areas, now) {
  const whole = areas.has("Whole hymn") || areas.has("Added to the library");
  const tables = item.kind === "hymn" ? COPY_TABLES : [NODE_TABLE];
  const keys = new Set();
  for (const spec of tables) {
    const area = column => spec.areas?.[column] || spec.label;
    const [source, target] = await Promise.all([rowsFor(from, spec, item.id), rowsFor(to, spec, item.id)]);
    // A bring-back marks staging as just changed; a push keeps staging's own times, so the live copy
    // never looks newer than the staging work it came from.
    const stamp = row => ("updated_at" in row && now != null ? { ...row, updated_at: now } : row);
    if (spec.many) {
      if (!whole && !areas.has(spec.label)) continue;
      await to.prepare(`DELETE FROM ${spec.table} WHERE ${spec.key} = ?`).bind(item.id).run();
      for (const row of source) { await insertRow(to, spec.table, stamp(row)); for (const c of MEDIA_COLUMNS) if (row[c]) keys.add(row[c]); }
      continue;
    }
    const s = source[0], t = target[0];
    const columns = [...new Set([...Object.keys(s || {}), ...Object.keys(t || {})])]
      .filter(c => safeName(c) && c !== spec.key && !NOT_COMPARED.has(c) && (whole || areas.has(area(c))));
    if (!columns.length) continue;
    if (!s) { await to.prepare(`DELETE FROM ${spec.table} WHERE ${spec.key} = ?`).bind(item.id).run(); continue; }
    if (!t || whole) await insertRow(to, spec.table, stamp(s));
    else {
      const set = columns.filter(c => c in s);
      if ("updated_at" in t) set.push("updated_at");
      await to.prepare(`UPDATE ${spec.table} SET ${set.map(c => c + " = ?").join(", ")} WHERE ${spec.key} = ?`)
        .bind(...set.map(c => (c === "updated_at" ? now ?? s.updated_at ?? t.updated_at : s[c] ?? null)), item.id).run();
    }
    for (const c of MEDIA_COLUMNS) if (s[c] && (whole || columns.includes(c))) keys.add(s[c]);
  }
  return keys;
}
async function copyMedia(fromBucket, toBucket, keys) {
  let copied = 0;
  for (const key of keys) {
    if (!fromBucket || !toBucket || await toBucket.head(key)) continue;
    const object = await fromBucket.get(key);
    if (!object?.body) continue;
    await toBucket.put(key, object.body, { httpMetadata: object.httpMetadata, customMetadata: object.customMetadata });
    copied++;
  }
  return copied;
}

async function historyTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS live_sync_history (batch_id TEXT NOT NULL, item_id TEXT NOT NULL, kind TEXT NOT NULL,
    direction TEXT NOT NULL, snapshot_json TEXT NOT NULL, email TEXT, created_at INTEGER NOT NULL, undone_at INTEGER, PRIMARY KEY (batch_id,item_id))`).run();
}

// Copy chosen parts of chosen items. direction "bring-back" copies live -> staging (only items whose
// live copy is newer or live-only); "push" (staging -> live) comes later.
export async function copyBetweenSites(env, direction, choices, email) {
  const report = await compareSites(env, { media: false });
  const allowed = direction === "bring-back" ? new Set(["live-newer", "live-only"]) : new Set(["staging-newer", "staging-only"]);
  const stale = direction === "bring-back" ? "The sites changed. Compare again and choose what to bring back." : "The sites changed. Compare again and choose what to push.";
  const byKey = new Map(report.differences.map(item => [item.kind + ":" + item.id, item]));
  const plan = [];
  for (const choice of choices) {
    const item = byKey.get(choice.kind + ":" + choice.id);
    if (!item || !allowed.has(item.state)) return { error: stale, status: 409 };
    const areas = new Set(choice.areas);
    if (!areas.size || [...areas].some(area => !item.areas.includes(area))) return { error: stale, status: 409 };
    if (direction === "push" && !item.complete) return { error: "Mark " + item.title + " complete on staging before pushing it.", status: 409 };
    plan.push({ item, areas });
  }
  const sites = direction === "bring-back"
    ? { from: env.LIVE_DB, to: env.DB, fromMedia: env.LIVE_MEDIA, toMedia: env.BUCKET }
    : { from: env.DB, to: env.LIVE_DB, fromMedia: env.BUCKET, toMedia: env.LIVE_MEDIA };
  // A hymn or category needs its season (and a hymn its category) on the other site too, or it has
  // nowhere to show. Missing ones the editor added are copied along, first, whole.
  const missing = direction === "bring-back" ? "live-only" : "staging-only";
  const planned = new Set(plan.map(({ item }) => item.kind + ":" + item.id));
  const parents = [];
  for (const { item } of [...plan]) {
    if (item.kind === "season") continue;
    const node = await sites.from.prepare("SELECT season_id, category_id FROM library_nodes WHERE node_id = ?").bind(item.id).first().catch(() => null);
    const wanted = [["season", node?.season_id || item.season], ...(item.kind === "hymn" ? [["category", node?.category_id]] : [])];
    for (const [kind, id] of wanted) {
      const parent = id && byKey.get(kind + ":" + id);
      if (!parent || parent.state !== missing || planned.has(kind + ":" + id)) continue;
      planned.add(kind + ":" + id);
      parents.push({ item: parent, areas: new Set(parent.areas) });
    }
  }
  parents.sort((a, b) => (a.item.kind === "season" ? 0 : 1) - (b.item.kind === "season" ? 0 : 1));
  plan.unshift(...parents);
  await historyTable(env.DB);
  const batch = crypto.randomUUID(), now = Date.now();
  let files = 0;
  for (const { item, areas } of plan) {
    const saved = await snapshot(sites.to, item);
    await env.DB.prepare("INSERT INTO live_sync_history (batch_id,item_id,kind,direction,snapshot_json,email,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(batch, item.id, item.kind, direction, JSON.stringify(saved), email || null, now).run();
    const keys = await copyItem(sites, item, areas, direction === "push" ? null : now);
    files += await copyMedia(sites.fromMedia, sites.toMedia, keys);
  }
  return { batch, items: plan.length, files };
}

export async function undoCopy(env, batch) {
  await historyTable(env.DB);
  const entries = (await env.DB.prepare("SELECT * FROM live_sync_history WHERE batch_id = ? AND undone_at IS NULL").bind(batch).all()).results || [];
  if (!entries.length) return { error: "There is nothing to undo.", status: 404 };
  for (const entry of entries) {
    const target = entry.direction === "bring-back" ? env.DB : env.LIVE_DB;
    await restore(target, { id: entry.item_id, kind: entry.kind }, JSON.parse(entry.snapshot_json));
  }
  await env.DB.prepare("UPDATE live_sync_history SET undone_at = ? WHERE batch_id = ?").bind(Date.now(), batch).run();
  return { undone: entries.length };
}

export async function copyResponse(request, env, { isEditor, sameOrigin, json, editorEmail }) {
  if (!isEditor(request)) return json({ error: "Only an editor can copy between the sites." }, 403);
  if (!sameOrigin(request)) return json({ error: "Invalid request origin." }, 403);
  if (!liveSyncAvailable(env)) return json({ error: "Copying is only available on the staging site." }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  try {
    if (new URL(request.url).pathname.endsWith("/undo")) {
      if (typeof body?.batch !== "string" || !/^[0-9a-f-]{36}$/u.test(body.batch)) return json({ error: "Invalid request." }, 400);
      const result = await undoCopy(env, body.batch);
      return json(result, result.status || 200);
    }
    const direction = new URL(request.url).pathname.endsWith("/push") ? "push" : "bring-back";
    const items = body?.items;
    const valid = Array.isArray(items) && items.length > 0 && items.length <= 300 && items.every(item =>
      item && typeof item.id === "string" && item.id.length <= 300 && ["hymn", "season", "category"].includes(item.kind) &&
      Array.isArray(item.areas) && item.areas.length <= 30 && item.areas.every(area => typeof area === "string"));
    if (!valid) return json({ error: direction === "push" ? "Choose what to push." : "Choose what to bring back." }, 400);
    const result = await copyBetweenSites(env, direction, items, editorEmail?.(request));
    return json(result, result.status || 200);
  } catch (error) {
    console.error("Could not copy between the sites", error);
    return json({ error: "The copy did not finish. Compare again to see where things stand." }, 502);
  }
}

// Hymns, categories and seasons whose staging changes aren't on the live site yet: their Update Log
// notes wait until they are pushed.
export async function waitingTargets(env) {
  if (!liveSyncAvailable(env)) return null;
  const { differences } = await compareSites(env, { media: false });
  return new Set(differences.filter(item => item.state === "staging-only" || item.state === "staging-newer").map(item => item.id));
}

// ---- Cantor names on hymns --------------------------------------------------------------------
// A hymn's Text and Hazzat cantor sync to the live site by themselves as soon as they are saved on
// staging (no push needed); only those two fields are copied, never the rest of the hymn. A hymn the
// editors added that isn't on the live site yet takes its cantors along when the hymn is pushed.
const cleanCantor = value => (typeof value === "string" && value.trim() ? value.replace(/\s+/gu, " ").trim() : null);
export async function cantorChanges(env) {
  if (!liveSyncAvailable(env)) return [];
  const [staging, live, stagingNodes, liveNodes] = await Promise.all([
    rows(env.DB, "SELECT hymn_id,title,cantor,hazzat_cantor FROM hymn_library_presentation"),
    rows(env.LIVE_DB, "SELECT hymn_id,title,cantor,hazzat_cantor FROM hymn_library_presentation"),
    rows(env.DB, "SELECT node_id,name FROM library_nodes WHERE node_type = 'hymn'"),
    rows(env.LIVE_DB, "SELECT node_id FROM library_nodes WHERE node_type = 'hymn'")
  ]);
  const s = new Map(staging.map(row => [row.hymn_id, row])), l = new Map(live.map(row => [row.hymn_id, row]));
  const added = new Map(stagingNodes.map(row => [row.node_id, row.name])), onLive = new Set(liveNodes.map(row => row.node_id));
  const changes = [];
  for (const hymnId of new Set([...s.keys(), ...l.keys()])) {
    if (added.has(hymnId) && !onLive.has(hymnId)) continue;
    const a = s.get(hymnId), b = l.get(hymnId);
    const text = [cleanCantor(b?.cantor), cleanCantor(a?.cantor)], hazzat = [cleanCantor(b?.hazzat_cantor), cleanCantor(a?.hazzat_cantor)];
    if (text[0] === text[1] && hazzat[0] === hazzat[1]) continue;
    changes.push({ id: "hcantor:" + hymnId, kind: "hymnCantor", hymnId, title: a?.title || b?.title || added.get(hymnId) || null,
      text: { before: text[0], after: text[1] }, hazzat: { before: hazzat[0], after: hazzat[1] } });
  }
  return changes.sort((x, y) => String(x.title || x.hymnId).localeCompare(String(y.title || y.hymnId)));
}
// Copy the cantor fields of these hymns from staging to the live site.
export async function syncCantors(env, hymnIds) {
  if (!liveSyncAvailable(env)) return { synced: 0 };
  const from = env.DB, to = env.LIVE_DB, now = Date.now();
  let synced = 0;
  for (const hymnId of hymnIds) {
    const source = (await rowsFor(from, { table: "hymn_library_presentation", key: "hymn_id" }, hymnId))[0];
    const target = (await rowsFor(to, { table: "hymn_library_presentation", key: "hymn_id" }, hymnId))[0];
    const cantor = source?.cantor ?? null, hazzat = source?.hazzat_cantor ?? null;
    if (target) await to.prepare("UPDATE hymn_library_presentation SET cantor = ?, hazzat_cantor = ? WHERE hymn_id = ?").bind(cantor, hazzat, hymnId).run();
    else if (cantor || hazzat) await to.prepare("INSERT INTO hymn_library_presentation (hymn_id,cantor,hazzat_cantor,updated_at) VALUES (?,?,?,?)").bind(hymnId, cantor, hazzat, now).run();
    else continue;
    synced++;
  }
  return { synced };
}
// Bring the live site's cantor names in line with staging for every hymn that is on both.
export async function syncAllCantors(env) {
  const changes = await cantorChanges(env);
  return changes.length ? syncCantors(env, changes.map(change => change.hymnId)) : { synced: 0 };
}
