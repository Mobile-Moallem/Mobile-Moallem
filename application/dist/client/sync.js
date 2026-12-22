// Staging vs live: lists what differs between staging and the live site (read-only).
(() => {
  const $ = id => document.getElementById(id);
  const STATES = {
    "live-only": { label: "Only on the live site", hint: "Bring it back to staging before pushing." },
    "live-newer": { label: "Newer on the live site", hint: "Edited on the live site after staging. Bring it back before pushing." },
    "staging-only": { label: "Only on staging", hint: "Not on the live site yet." },
    "staging-newer": { label: "Newer on staging", hint: "Ready to push once pushing is switched on." }
  };
  const KINDS = { hymn: "Hymn", season: "Season", category: "Category" };
  let report = null, filter = "all", loading = false;
  const when = ms => {
    if (!ms) return "";
    try { return new Date(ms).toLocaleDateString(document.documentElement.lang === "ar" ? "ar-EG" : "en-US", { year: "numeric", month: "short", day: "numeric" }); }
    catch { return ""; }
  };
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };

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
      button.addEventListener("click", () => { filter = key; render(); });
      return button;
    }));
  }
  function row(item) {
    const li = el("li", "sync-item sync-" + item.state);
    const head = el("div", "sync-item-head");
    head.append(el("strong", "sync-title", item.title), el("span", "sync-kind", KINDS[item.kind] || item.kind), el("span", "sync-state", STATES[item.state].label));
    const areas = el("ul", "sync-areas");
    areas.setAttribute("aria-label", "What differs");
    for (const area of item.areas) areas.append(el("li", null, area));
    const meta = el("p", "sync-meta");
    const parts = [];
    if (item.stagingUpdated) parts.push("Staging: " + when(item.stagingUpdated));
    if (item.liveUpdated) parts.push("Live: " + when(item.liveUpdated));
    if (item.filesToCopy) parts.push(item.filesToCopy === 1 ? "1 file to copy" : item.filesToCopy + " files to copy");
    parts.forEach((part, index) => { if (index) meta.append(" · "); meta.append(el("span", null, part)); });
    li.append(head, areas, meta, el("p", "sync-hint", STATES[item.state].hint));
    return li;
  }
  function render() {
    renderFilters();
    const list = $("syncList"), status = $("syncStatus");
    if (!report) { list.replaceChildren(); return; }
    const items = report.differences.filter(item => filter === "all" || item.state === filter);
    list.replaceChildren(...items.map(row));
    const live = (report.counts["live-only"] || 0) + (report.counts["live-newer"] || 0);
    status.textContent = !report.differences.length ? "Staging and the live site are the same."
      : live ? (live === 1 ? "1 item has work on the live site that staging doesn't have." : live + " items have work on the live site that staging doesn't have.")
      : "Staging has everything the live site has.";
  }
  async function show() {
    if (loading) return;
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
  document.addEventListener("DOMContentLoaded", () => $("syncRefresh")?.addEventListener("click", () => void show()));
  globalThis.LiveSync = { show };
})();
