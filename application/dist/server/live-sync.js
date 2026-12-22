// Staging vs live: compares the hymn data in staging's database (env.DB) with the live site's
// (env.LIVE_DB, bound on staging only). Read-only for now: it reports what differs and which side
// changed last, so live-only edits can be brought back before anything is pushed.

const NOT_COMPARED = new Set(["updated_at", "owner_email"]);

// Each table that holds hymn data: the column that names the hymn, and what its columns are called
// in the report. A column not listed falls under the table's own label.
const HYMN_TABLES = [
  { table: "hymn_projects", key: "hymn_id", label: "Details", areas: {
    title: "Title", season: "Details", service: "Details", status: "Complete status", completed_at: "Complete status",
    text_content: "English words", coptic_text: "Coptic words",
    timings_json: "English timings", coptic_timings_json: "Coptic timings",
    hazzat_timings_json: "Hazzat timings", hazzat_line_timings_json: "Hazzat timings",
    recording_url: "Hazzat recording", recording_key: "Hazzat recording",
    english_recording_url: "English recording", english_recording_key: "English recording",
    coptic_recording_url: "Coptic recording", coptic_recording_key: "Coptic recording",
    notation_html: "Hazzat notation", notation_key: "Hazzat notation"
  } },
  { table: "hymn_library_state", key: "hymn_id", label: "Position", areas: { is_removed: "Removed from the library" } },
  { table: "hymn_library_presentation", key: "hymn_id", label: "Position", areas: { title: "Title" } },
  { table: "hymn_repeat_sections", key: "hymn_id", label: "Repeat sections" },
  { table: "hymn_recording_clips", key: "hymn_id", label: "Recording clips", many: ["section"] },
  { table: "hazzat_score_active", key: "hymn_id", label: "Hazzat score" },
  { table: "hazzat_score_pages", key: "hymn_id", label: "Hazzat score", many: ["score_version", "page_index"] },
  { table: "hymn_title_inheritance", key: "target_hymn_id", label: "Title" }
];
const MEDIA_COLUMNS = ["recording_key", "english_recording_key", "coptic_recording_key", "notation_key", "object_key"];
const AREA_ORDER = ["Added to the library", "Title", "Place in the library", "Position", "Removed from the library", "Details",
  "English words", "Coptic words", "English timings", "Coptic timings", "Hazzat timings", "English recording", "Coptic recording",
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

export async function compareSites(env) {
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
  const differences = [];
  for (const item of hymns.values()) {
    if (!item.areas.size) continue;
    const stagingUpdated = latest(item.staging), liveUpdated = latest(item.live);
    differences.push({ kind: "hymn", id: item.id, title: title(item.id), state: state(item.onStaging, item.onLive, stagingUpdated, liveUpdated),
      areas: item.onStaging && item.onLive ? sortAreas(item.areas) : ["Whole hymn"], stagingUpdated: stagingUpdated || null, liveUpdated: liveUpdated || null, keys: [...item.keys] });
  }
  for (const id of new Set([...sNodes.keys(), ...lNodes.keys()])) {
    const a = sNodes.get(id), b = lNodes.get(id), type = (a || b).node_type;
    if (type === "hymn" || (a && b && comparable(a) === comparable(b))) continue;
    const areas = !a || !b ? ["Added to the library"] : [a.name !== b.name ? "Title" : "Place in the library"];
    differences.push({ kind: type, id, title: (a || b).name, state: state(Boolean(a), Boolean(b), Number(a?.updated_at) || 0, Number(b?.updated_at) || 0),
      areas, stagingUpdated: Number(a?.updated_at) || null, liveUpdated: Number(b?.updated_at) || null, keys: [] });
  }

  // Recordings and scores that staging's copy uses but the live site's storage doesn't have yet.
  if (env.LIVE_MEDIA && env.BUCKET) {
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
