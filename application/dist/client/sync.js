// Staging vs live: lists what differs between staging and the live site. Work that is newer on staging
// is pushed to the live site; work that is newer on the live site is brought back. Either way only the
// ticked parts are copied, and the last copy can be undone.
(() => {
  const $ = id => document.getElementById(id);
  const STATES = {
    "live-only": { label: "Only on the live site", hint: "Bring it back to staging." },
    "live-newer": { label: "Newer on the live site", hint: "Edited on the live site after staging. Bring it back to staging." },
    "staging-only": { label: "Only on staging", hint: "Not on the live site yet." },
    "staging-newer": { label: "Newer on staging", hint: "Not on the live site yet." }
  };
  const KINDS = { hymn: "Hymn", season: "Season", category: "Category" };
  const BRING_BACK = new Set(["live-only", "live-newer"]);
  const PUSH = new Set(["staging-only", "staging-newer"]);
  const ACTIONS = {
    push: {
      open: "Push to live site…", legend: "Push these parts to the live site:", go: "Push selected",
      note: "The live site's version of the ticked parts is replaced. You can undo it right after.",
      path: "/api/sync/push", working: "Pushing to the live site…",
      done: (what, files) => what + files + " now on the live site.", fail: "The push did not finish. Compare again to see where things stand."
    },
    "bring-back": {
      open: "Bring back to staging…", legend: "Copy these parts from the live site to staging:", go: "Bring back selected",
      note: "Staging's version of the ticked parts is replaced. You can undo it right after.",
      path: "/api/sync/bring-back", working: "Bringing work back to staging…",
      done: (what, files) => "Brought back " + what + files + " to staging.", fail: "The copy did not finish. Compare again to see where things stand."
    }
  };
  const seasonName = id => { try { return globalThis.allSeasons?.().find(season => season.id === id)?.name || id; } catch { return id; } };
  let report = null, filter = "all", loading = false, busy = false, lastBatch = null, focusId = null;

  const when = ms => {
    if (!ms) return "";
    try { return new Date(ms).toLocaleDateString(document.documentElement.lang === "ar" ? "ar-EG" : "en-US", { year: "numeric", month: "short", day: "numeric" }); }
    catch { return ""; }
  };
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
  const pushable = item => PUSH.has(item.state) && item.complete !== false;

  // Each differing part with a checkbox; only ticked parts are copied.
  function copyControls(item, direction, startOpen) {
    const text = ACTIONS[direction];
    const box = el("div", "sync-bring-back");
    const open = el("button", "button sync-bring-open " + (direction === "push" ? "button-gold" : "button-outline"), text.open);
    open.type = "button";
    const panel = el("fieldset", "sync-bring-panel");
    panel.hidden = !startOpen; open.hidden = Boolean(startOpen);
    panel.append(el("legend", null, text.legend));
    const boxes = item.areas.map(area => {
      const label = el("label", "sync-bring-area"), input = document.createElement("input");
      input.type = "checkbox"; input.checked = true; input.value = area;
      label.append(input, el("span", null, area));
      panel.append(label);
      return input;
    });
    const actions = el("div", "sync-bring-actions");
    const go = el("button", "button button-gold", text.go), cancel = el("button", "button button-outline", "Cancel");
    go.type = cancel.type = "button";
    actions.append(cancel, go);
    panel.append(el("p", "sync-bring-note", text.note), actions);
    panel.addEventListener("change", () => { go.disabled = !boxes.some(b => b.checked); });
    open.addEventListener("click", () => { panel.hidden = false; open.hidden = true; boxes[0]?.focus(); });
    cancel.addEventListener("click", () => { panel.hidden = true; open.hidden = false; open.focus(); });
    go.addEventListener("click", () => {
      const areas = boxes.filter(b => b.checked).map(b => b.value);
      if (areas.length) void copy(direction, [{ id: item.id, kind: item.kind, areas }]);
    });
    box.append(open, panel);
    return box;
  }
  async function post(path, body, fallback) {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || fallback);
    return data;
  }
  function showResult(message, undo) {
    const status = $("syncResult");
    status.replaceChildren(el("span", null, message));
    if (undo) {
      const button = el("button", "button button-outline", "Undo");
      button.type = "button";
      button.addEventListener("click", () => void undoLast());
      status.append(button);
    }
    status.hidden = false;
  }
  async function copy(direction, items) {
    if (busy) return;
    const text = ACTIONS[direction];
    busy = true;
    document.querySelectorAll("#syncView button").forEach(button => { button.disabled = true; });
    showResult(text.working);
    try {
      const data = await post(text.path, { items }, text.fail);
      lastBatch = data.batch;
      const what = direction === "push" ? (data.items === 1 ? "1 item is" : data.items + " items are") : (data.items === 1 ? "1 item" : data.items + " items");
      const files = data.files ? (data.files === 1 ? " (with 1 file)" : " (with " + data.files + " files)") : "";
      busy = false;
      focusId = null;
      await show();
      showResult(text.done(what, files), true);
    } catch (error) {
      busy = false;
      await show();
      showResult(error.message);
    }
  }
  async function undoLast() {
    if (busy || !lastBatch) return;
    busy = true;
    showResult("Undoing…");
    try {
      await post("/api/sync/undo", { batch: lastBatch }, "The undo did not finish. Compare again to see where things stand.");
      lastBatch = null;
      busy = false;
      await show();
      showResult("Undone. Everything is back to how it was.");
    } catch (error) {
      busy = false;
      showResult(error.message);
    }
  }

  function renderFilters() {
    const bar = $("syncFilters");
    const total = report ? report.differences.length : 0;
    const options = [["all", "All", total], ...Object.keys(STATES).map(key => [key, STATES[key].label, report?.counts?.[key] || 0])];
    bar.replaceChildren(...options.map(([key, label, count]) => {
      const button = el("button", "sync-filter sync-" + key, null);
      button.type = "button";
      button.setAttribute("aria-pressed", String(filter === key));
      button.append(el("span", null, label), el("span", "sync-count", String(count)));
      button.disabled = !report || (key !== "all" && !count);
      button.addEventListener("click", () => { filter = key; focusId = null; render(); });
      return button;
    }));
  }
  function row(item) {
    const li = el("li", "sync-item sync-" + item.state);
    li.dataset.itemId = item.id;
    const head = el("div", "sync-item-head");
    const season = item.season && item.kind !== "season" ? seasonName(item.season) : "";
    head.append(el("strong", "sync-title", item.title));
    if (season) head.append(el("span", "sync-kind", season));
    head.append(el("span", "sync-kind", KINDS[item.kind] || item.kind), el("span", "sync-state", STATES[item.state].label));
    const areas = el("ul", "sync-areas");
    areas.setAttribute("aria-label", "What differs");
    for (const area of item.areas) areas.append(el("li", null, area));
    const meta = el("p", "sync-meta");
    const parts = [];
    if (item.stagingUpdated) parts.push("Staging: " + when(item.stagingUpdated));
    if (item.liveUpdated) parts.push("Live: " + when(item.liveUpdated));
    if (item.filesToCopy) parts.push(item.filesToCopy === 1 ? "1 file to copy" : item.filesToCopy + " files to copy");
    parts.forEach((part, index) => { if (index) meta.append(" · "); meta.append(el("span", null, part)); });
    const hint = PUSH.has(item.state) && item.complete === false ? "Mark it complete on staging before pushing it." : STATES[item.state].hint;
    li.append(head, areas, meta, el("p", "sync-hint", hint));
    const focused = focusId === item.id;
    if (BRING_BACK.has(item.state)) li.append(copyControls(item, "bring-back", focused));
    else if (pushable(item)) li.append(copyControls(item, "push", focused));
    return li;
  }
  function render() {
    renderFilters();
    const list = $("syncList"), status = $("syncStatus");
    if (!report) { list.replaceChildren(); return; }
    const items = focusId ? report.differences.filter(item => item.id === focusId)
      : report.differences.filter(item => filter === "all" || item.state === filter);
    list.replaceChildren(...items.map(row));
    const live = (report.counts["live-only"] || 0) + (report.counts["live-newer"] || 0);
    const ready = report.differences.filter(pushable).length;
    status.textContent = focusId ? (items.length ? "Showing one item." : "This item is the same on staging and the live site.")
      : !report.differences.length ? "Staging and the live site are the same."
      : live ? (live === 1 ? "1 item has work on the live site that staging doesn't have." : live + " items have work on the live site that staging doesn't have.")
      : ready === 1 ? "1 item is ready to push." : ready + " items are ready to push.";
    $("syncShowAll").hidden = !focusId;
    const back = $("syncBringAll");
    back.hidden = Boolean(focusId) || !live;
    back.textContent = live === 1 ? "Bring back 1 item" : "Bring back all " + live;
    back.disabled = busy;
    const push = $("syncPushAll");
    push.hidden = Boolean(focusId) || Boolean(live) || !ready;
    push.textContent = ready === 1 ? "Push 1 item to live site" : "Push all " + ready + " to live site";
    push.disabled = busy;
    if (focusId) list.querySelector("input")?.focus();
  }
  async function show(id) {
    if (id !== undefined) focusId = id || null;
    if (loading || busy) return;
    loading = true;
    $("syncRefresh").disabled = true;
    $("syncStatus").textContent = "Comparing staging with the live site…";
    try {
      const response = await fetch("/api/sync/compare", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The live site could not be reached. Try again.");
      if (!data.available) throw new Error("Comparing is only available on the staging site.");
      report = data;
      if (filter !== "all" && !report.counts[filter]) filter = "all";
      render();
    } catch (error) {
      report = null; render();
      $("syncStatus").textContent = error.message;
    } finally {
      loading = false;
      $("syncRefresh").disabled = false;
    }
  }
  document.addEventListener("DOMContentLoaded", () => {
    $("syncRefresh")?.addEventListener("click", () => { $("syncResult").hidden = true; void show(); });
    $("syncShowAll")?.addEventListener("click", () => { location.hash = "#/sync"; });
    $("syncBringAll")?.addEventListener("click", () => {
      const items = (report?.differences || []).filter(item => BRING_BACK.has(item.state));
      if (!items.length || busy) return;
      if (!confirm("Copy every part that differs, for all " + items.length + " items newer on the live site, back to staging? Staging's version of those parts is replaced. You can undo it right after.")) return;
      void copy("bring-back", items.map(item => ({ id: item.id, kind: item.kind, areas: item.areas })));
    });
    $("syncPushAll")?.addEventListener("click", () => {
      const items = (report?.differences || []).filter(pushable);
      if (!items.length || busy) return;
      if (!confirm("Push every part that differs, for all " + items.length + " items that are ready, to mobilemoallem.com? You can undo it right after.")) return;
      void copy("push", items.map(item => ({ id: item.id, kind: item.kind, areas: item.areas })));
    });
  });
  globalThis.LiveSync = { show };
})();
