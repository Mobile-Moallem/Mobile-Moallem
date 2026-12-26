// Extra pages: Cantor's Corner, FAQ, Contact Support, the editors' support inbox, and the
// notifications bell (staging editors). site.js routes "#/cantors", "#/faq", "#/support" here.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const when = time => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  let session = { canEdit: false, staging: false };

  // ---------- Cantor's Corner ----------
  async function hymnName(id) {
    const state = (typeof hymnLibraryState !== "undefined" && hymnLibraryState[id]) || {};
    if (state.title) return state.title;
    const custom = customLibrary?.hymns?.find(h => h.id === id);
    if (custom) return custom.name;
    const [season, section, hymn] = id.split("/");
    try {
      const catalog = await loadSeasonAsset(season);
      const found = catalog.find(item => item.id === section)?.hymns?.find(item => item.id === hymn);
      if (found) return found.name;
    } catch {}
    return (hymn || id).replace(/-/gu, " ").replace(/^./u, letter => letter.toUpperCase());
  }
  function seasonLabel(id) {
    const season = allSeasons().find(item => item.id === id);
    return season ? season.name : id;
  }
  // Every cantor named on a hymn (its Text or its Hazzat recording), plus cantors added in Cantor's Corner.
  // Renames, deletions and photos come from the season settings (staging's draft, the live copy on live).
  // Editors see the tools only after pressing "Edit cantors" (like "Edit seasons"); "Done" puts them away.
  const cantorEditAllowed = () => typeof seasonEditingAllowed === "function" && seasonEditingAllowed();
  let cantorEditMode = false;
  const editingCantors = () => cantorEditAllowed() && cantorEditMode;
  function cantorEditToggle(body) {
    if (!cantorEditAllowed()) return;
    const button = el("button", "library-pencil season-icons-edit cantor-edit-toggle");
    button.type = "button";
    button.setAttribute("aria-pressed", String(cantorEditMode));
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z"/></svg>';
    button.append(el("span", "", cantorEditMode ? "Done" : "Edit cantors"));
    button.addEventListener("click", async () => {
      if (document.querySelector(".cantor-name-input")) return;
      cantorEditMode = !cantorEditMode;
      if (cantorEditMode) { await refreshCantorPending(); void showCantors(currentCantorPath, { keepStatus: false }); return; }
      void showCantors(currentCantorPath, { keepStatus: false });
      // Finishing with changes not yet on the live site offers the push checklist, as on the seasons page.
      if (await refreshCantorPending() > 0 && typeof offerPushSeasons === "function") await offerPushSeasons();
    });
    const row = el("div", "cantor-edit-toggle-row");
    row.append(button);
    body.append(row);
  }
  function cantorList({ withDeleted = false } = {}) {
    const byKey = new Map();
    const entry = (name) => {
      const key = cantorKeyOf(name);
      if (!byKey.has(key)) byKey.set(key, { key, original: name.replace(/\s+/gu, " ").trim(), hymns: new Map() });
      return byKey.get(key);
    };
    for (const [id, state] of Object.entries(hymnLibraryState || {})) {
      if (!state || state.removed) continue;
      const season = id.split("/")[0];
      if (!session.canEdit && !seasonIsPublic(season)) continue;
      for (const [name, part] of [[state.cantor, "Text"], [state.hazzatCantor, "Hazzat"]]) {
        if (!name) continue;
        const item = entry(name);
        if (!item.hymns.has(id)) item.hymns.set(id, new Set());
        item.hymns.get(id).add(part);
      }
    }
    for (const [key, name] of Object.entries(customLibrary.cantorNames || {})) if (!byKey.has(key)) byKey.set(key, { key, original: name, hymns: new Map() });
    return [...byKey.values()]
      .map(item => ({ ...item, name: customLibrary.cantorNames?.[item.key] || item.original, photo: customLibrary.cantorPhotos?.[item.key] || null, deleted: Boolean(customLibrary.cantorDeleted?.[item.key]) }))
      .filter(item => withDeleted || !item.deleted)
      .sort((x, y) => {
        // The order set by dragging in Cantor's Corner; cantors not placed yet follow, by name.
        const order = customLibrary.cantorOrder || [], a = order.indexOf(x.key), b = order.indexOf(y.key);
        if (a !== b) return a < 0 ? 1 : b < 0 ? -1 : a - b;
        return x.name.localeCompare(y.name);
      });
  }
  const initials = name => name.split(/\s+/u).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const countText = count => count === 1 ? "1 recording" : count + " recordings";
  function cantorPhoto(cantor, size) {
    const circle = el("span", "cantor-photo" + (cantor.photo ? " has-image" : "") + (size ? " cantor-photo-" + size : ""));
    circle.setAttribute("aria-hidden", "true");
    if (cantor.photo) { const img = el("img"); img.src = cantor.photo; img.alt = ""; img.loading = "lazy"; circle.append(img); }
    else circle.textContent = initials(cantor.name);
    return circle;
  }

  // ----- Editing on staging: like seasons, every change waits in the draft until "Push to live site".
  const cantorStatus = text => { const status = $("cantorStatus"); if (status) status.textContent = text; };
  async function cantorRequest(body) {
    const response = await fetch("/api/library/cantor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not save. Try again.");
    customLibrary.seasonDraftChanged = true;
    return data;
  }
  async function renameCantor(cantor, value) {
    const data = await cantorRequest({ cantor: cantor.key, name: value === cantor.original ? null : value });
    customLibrary.cantorNames = { ...(customLibrary.cantorNames || {}) };
    if (data.name) customLibrary.cantorNames[cantor.key] = data.name; else delete customLibrary.cantorNames[cantor.key];
  }
  async function deleteCantor(cantor, deleted) {
    await cantorRequest({ cantor: cantor.key, deleted });
    customLibrary.cantorDeleted = { ...(customLibrary.cantorDeleted || {}) };
    if (deleted) customLibrary.cantorDeleted[cantor.key] = true; else delete customLibrary.cantorDeleted[cantor.key];
  }
  async function saveCantorPhoto(cantor, file) {
    let body = null;
    if (file) {
      let picture;
      try { picture = await loadIconImage(file); } catch (error) { cantorStatus(error.message); return; }
      try { body = await cropSeasonIcon(picture, { name: cantor.name }, "Crop the photo of " + cantor.name); } finally { URL.revokeObjectURL(picture.url); }
      if (!body) return;
      if (body.size > 2_000_000) { cantorStatus("This image is too large. Try a smaller one."); return; }
    }
    cantorStatus(file ? "Saving photo…" : "Removing photo…");
    const response = await fetch("/api/library/cantor-photo?" + new URLSearchParams({ cantor: cantor.key }), body ? { method: "PUT", headers: { "content-type": body.type }, body } : { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The photo could not be saved. Try again.");
    customLibrary.cantorPhotos = { ...(customLibrary.cantorPhotos || {}) };
    if (data.photo) customLibrary.cantorPhotos[cantor.key] = data.photo; else delete customLibrary.cantorPhotos[cantor.key];
    customLibrary.seasonDraftChanged = true;
    cantorStatus(data.photo ? "Photo saved for " + cantor.name + "." : "Photo removed from " + cantor.name + ".");
  }
  // How many cantor changes (photo, name, added, deleted) wait in the draft. Push to live site shows only then.
  let cantorPending = 0;
  async function refreshCantorPending() {
    try {
      const data = await (await fetch("/api/library/season-changes", { cache: "no-store" })).json();
      cantorPending = (data.changes || []).filter(change => /^cantor/u.test(change.kind)).length;
    } catch { cantorPending = 0; }
    return cantorPending;
  }
  // Run a change, then redraw the page; errors show in the status line.
  const act = (task, done) => async () => {
    try { await task(); if (done) cantorStatus(done); } catch (error) { cantorStatus(error.message || "Could not save. Try again."); }
    await refreshCantorPending();
    void showCantors(currentCantorPath);
  };
  // After a push or a discard (from here or the seasons page), redraw so the button goes away.
  document.addEventListener("mm:season-draft", async () => {
    if (!location.hash.startsWith("#/cantors")) return;
    const before = cantorPending;
    await refreshCantorPending();
    if (before && !cantorPending) cantorStatus("");
    void showCantors(currentCantorPath, { keepStatus: !before || cantorPending > 0 });
  });
  const ICONS = {
    photo: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    remove: '<path d="M6 6l12 12M18 6 6 18"/>',
    rename: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    restore: '<path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v5h5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7"/>'
  };
  // A pill button (or a label, for the photo picker) with a small line icon before its text.
  function toolButton(text, icon, className = "section-tool", tag = "button") {
    const node = el(tag, className);
    if (tag === "button") node.type = "button";
    node.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[icon] + "</svg>");
    node.append(el("span", "", text));
    return node;
  }
  // Rename in place: the cantor's name (on the card, or the big title on their page) becomes a text box,
  // and the tools become Save and Cancel. Enter saves, Escape cancels.
  function renameInPlace(cantor, nameEl, tools, link) {
    const field = el("input", "cantor-name-input");
    field.type = "text"; field.maxLength = 80; field.value = cantor.name; field.setAttribute("aria-label", "Cantor's name");
    const original = [...nameEl.childNodes];
    nameEl.replaceChildren(field);
    nameEl.classList.add("is-renaming");
    const href = link?.getAttribute("href");
    if (link) { link.removeAttribute("href"); link.classList.add("is-renaming"); }
    const actions = el("div", "cantor-tools cantor-rename-actions");
    const save = toolButton("Save", "check", "section-tool section-tool-gold");
    const cancel = toolButton("Cancel", "remove");
    actions.append(save, cancel);
    tools.replaceWith(actions);
    const stop = () => { nameEl.replaceChildren(...original); nameEl.classList.remove("is-renaming"); if (link) { link.setAttribute("href", href); link.classList.remove("is-renaming"); } actions.replaceWith(tools); };
    const commit = () => {
      const value = field.value.replace(/\s+/gu, " ").trim();
      if (!value) { field.focus(); return; }
      if (value === cantor.name) { stop(); return; }
      save.disabled = cancel.disabled = field.disabled = true;
      void act(() => renameCantor(cantor, value), "Renamed. It goes live when you push.")();
    };
    save.addEventListener("click", commit);
    cancel.addEventListener("click", stop);
    field.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); commit(); }
      if (event.key === "Escape") { event.preventDefault(); stop(); }
    });
    field.focus(); field.select();
  }
  function cantorTools(cantor, nameEl, link) {
    const tools = el("div", "cantor-tools");
    const photoLabel = toolButton(cantor.photo ? "Change photo" : "Add photo", "photo", "section-tool cantor-photo-tool", "label");
    const input = el("input");
    input.type = "file"; input.accept = "image/*"; input.className = "visually-hidden";
    input.addEventListener("change", () => { const file = input.files?.[0]; if (file) void act(() => saveCantorPhoto(cantor, file))(); });
    photoLabel.append(input);
    tools.append(photoLabel);
    if (cantor.photo) {
      const remove = toolButton("Remove photo", "remove");
      remove.addEventListener("click", act(() => saveCantorPhoto(cantor, null)));
      tools.append(remove);
    }
    const rename = toolButton("Rename", "rename");
    rename.addEventListener("click", () => renameInPlace(cantor, nameEl, tools, link));
    const remove = toolButton("Delete", "trash", "section-tool section-tool-danger");
    remove.addEventListener("click", () => {
      if (!confirm("Delete " + cantor.name + " from Cantor's Corner? Their name is also hidden on the hymns. You can restore them.")) return;
      void act(() => deleteCantor(cantor, true), cantor.name + " deleted. It goes live when you push.")();
    });
    tools.append(rename, remove);
    return tools;
  }
  // The bar above the cards: Add cantor (only on the main Cantor's Corner page), Push and a status line.
  function editBar(body, { allowAdd = true } = {}) {
    const bar = el("div", "cantor-edit-bar");
    if (allowAdd) {
    const add = el("button", "button button-outline", "+ Add cantor"); add.type = "button";
    add.addEventListener("click", () => {
      const name = (prompt("The cantor's name:") || "").replace(/\s+/gu, " ").trim();
      if (!name) return;
      if (cantorList({ withDeleted: true }).some(item => item.key === cantorKeyOf(name))) { cantorStatus(name + " is already here."); return; }
      void act(() => cantorRequest({ cantor: name, name }).then(data => { customLibrary.cantorNames = { ...(customLibrary.cantorNames || {}), [cantorKeyOf(name)]: data.name }; }), name + " added. Name them as a hymn's cantor in its editor.")();
    });
    bar.append(add);
    const fill = el("button", "button button-outline", "Fill in cantors from recordings"); fill.type = "button";
    fill.title = "Name the cantor on hymns whose cantor boxes are empty, from what is known about their recordings";
    fill.addEventListener("click", () => void fillCantorsFromRecordings(fill));
    bar.append(fill);
    }
    if (cantorPending > 0) {
      const push = el("button", "button button-gold", "Push to live site"); push.type = "button";
      push.addEventListener("click", () => document.getElementById("seasonDraftPush")?.click());
      bar.append(push);
    }
    const status = el("p", "cantor-status"); status.id = "cantorStatus"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    bar.append(status);
    body.append(bar);
  }

  // Fill in cantors from recordings: for every hymn with a recording, name the cantor Claude knows for it
  // (catalog/cantors.json, or the cantor in a catalog recording's address). Only empty boxes are filled.
  async function cantorFillPlan() {
    await loadCantorCatalog();
    const sourcesResponse = await fetch("/api/cantor-sources");
    if (!sourcesResponse.ok) throw new Error("Could not read the hymns' recordings. Sign in again and retry.");
    const { sources = {} } = await sourcesResponse.json();
    const index = await fetch("./catalog/search-index.json?v=1").then(r => r.ok ? r.json() : { hymns: [] }).catch(() => ({ hymns: [] }));
    const titles = new Map((index.hymns || []).map(([id, name]) => [id, name]));
    const plan = [];
    for (const id of new Set([...Object.keys(sources), ...Object.keys(audioMatches || {})])) {
      const state = hymnLibraryState[id] || {};
      if (state.removed) continue;
      const source = sources[id] || {};
      const changes = cantorFill(state, { text: suggestedCantor(source.text), hazzat: suggestedCantor(source.hazzat || audioMatches?.[id]?.url || "") });
      if (changes.length) plan.push({ id, title: state.title || titles.get(id) || id.split("/").pop().replace(/-/gu, " "), changes });
    }
    return plan.sort((a, b) => a.title.localeCompare(b.title));
  }
  async function fillCantorsFromRecordings(button) {
    button.disabled = true;
    cantorStatus("Checking the hymns' recordings…");
    let plan;
    try { plan = await cantorFillPlan(); } catch (error) { cantorStatus(error.message); button.disabled = false; return; }
    const total = plan.reduce((sum, item) => sum + item.changes.length, 0);
    if (!total) { cantorStatus("Every hymn with a known cantor already has one. Nothing to fill in."); button.disabled = false; return; }
    const season = id => id.split("/")[0].replace(/-/gu, " ").replace(/^./u, c => c.toUpperCase());
    const lines = plan.flatMap(item => item.changes.map(change => "• " + item.title + " — " + season(item.id) + (change.part === "hazzat" ? " (Hazzat)" : "") + ": " + change.cantor));
    const message = "Fill in " + total + " cantor name" + (total === 1 ? "" : "s") + " on " + plan.length + " hymn" + (plan.length === 1 ? "" : "s") + "?\n" +
      "Only empty cantor boxes are filled. Hymn cantors show on the live site straight away.\n\n" +
      lines.slice(0, 15).join("\n") + (lines.length > 15 ? "\n…and " + (lines.length - 15) + " more" : "");
    if (!confirm(message)) { cantorStatus("Nothing was filled in."); button.disabled = false; return; }
    let done = 0;
    await act(async () => {
      for (const item of plan) for (const change of item.changes) {
        cantorStatus("Filling in cantors… " + done + " of " + total);
        const data = await saveHymnLibraryChange({ hymnId: item.id, action: "cantor", ...change });
        hymnLibraryState[item.id] = { ...(hymnLibraryState[item.id] || {}), ...(change.part === "hazzat" ? { hazzatCantor: data.cantor || undefined } : { cantor: data.cantor || undefined }) };
        done++;
      }
    }, "Filled in " + total + " cantor name" + (total === 1 ? "" : "s") + ". They show on the hymns and on the live site.")();
    if (done < total) cantorStatus("Filled in " + done + " of " + total + " before an error. Press the button again to finish.");
  }

  // Reorder by dragging (like the season cards): the new order waits in the draft until it is pushed.
  async function moveCantor(draggedKey, targetKey) {
    const keys = cantorList({ withDeleted: true }).map(item => item.key), from = keys.indexOf(draggedKey), to = keys.indexOf(targetKey);
    if (from < 0 || to < 0 || from === to) return;
    keys.splice(to, 0, keys.splice(from, 1)[0]);
    await act(async () => {
      const data = await cantorRequest({ order: keys });
      customLibrary.cantorOrder = data.cantorOrder;
    }, "Order saved. It goes live when you push.")();
    document.querySelector(`.cantor-card[data-cantor="${CSS.escape(draggedKey)}"] .cantor-drag-handle`)?.focus({ preventScroll: true });
  }
  function bindCantorDrag(card, grid, cantor, visible) {
    const handle = el("button", "season-drag-handle cantor-drag-handle", "⠿");
    handle.type = "button";
    handle.title = "Drag to reorder";
    handle.setAttribute("aria-label", "Move " + cantor.name);
    handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight");
    handle.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const index = visible.findIndex(item => item.key === cantor.key);
      const target = visible[index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1)];
      if (target) void moveCantor(cantor.key, target.key);
    });
    card.prepend(handle);
    // Mouse: drag the card onto another card.
    card.draggable = true;
    card.addEventListener("dragstart", event => {
      if (event.target.closest?.("input, .is-renaming")) { event.preventDefault(); return; }
      event.dataTransfer?.setData("text/plain", cantor.key);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", () => { card.classList.remove("dragging"); grid.querySelectorAll(".drop-target").forEach(other => other.classList.remove("drop-target")); });
    // Touch: hold a card still for a moment (or press the handle), then drag it onto another card.
    let timer = null, start = null, targetKey = null, dragging = false;
    const clear = () => { window.dragEdgeScroll?.stop(); clearTimeout(timer); timer = null; start = null; targetKey = null; dragging = false; card.classList.remove("dragging"); grid.querySelectorAll(".drop-target").forEach(other => other.classList.remove("drop-target")); };
    card.addEventListener("pointerdown", event => {
      if (event.pointerType === "mouse" || event.target.closest("button:not(.cantor-drag-handle), input, label, .is-renaming")) return;
      start = [event.clientX, event.clientY];
      const fromHandle = Boolean(event.target.closest(".cantor-drag-handle")), pointerId = event.pointerId;
      timer = setTimeout(() => { dragging = true; card.classList.add("dragging"); try { card.setPointerCapture(pointerId); } catch {} if (!fromHandle) navigator.vibrate?.(15); }, fromHandle ? 0 : 350);
    });
    card.addEventListener("pointermove", event => {
      if (!start) return;
      if (!dragging) { if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 10) clear(); return; }
      const over = document.elementFromPoint(event.clientX, event.clientY)?.closest(".cantor-card[data-cantor]");
      targetKey = over && grid.contains(over) && over !== card ? over.dataset.cantor : null;
      grid.querySelectorAll(".cantor-card").forEach(other => other.classList.toggle("drop-target", other === over && Boolean(targetKey)));
      window.dragEdgeScroll?.update(event.clientY);
    });
    card.addEventListener("touchmove", event => { if (dragging) event.preventDefault(); }, { passive: false });
    card.addEventListener("contextmenu", event => { if (start || dragging) event.preventDefault(); });
    // A drag must not open the cantor's page.
    card.addEventListener("click", event => { if (card.dataset.justDragged) { event.preventDefault(); delete card.dataset.justDragged; } }, true);
    card.addEventListener("pointerup", () => { const target = dragging ? targetKey : null; if (dragging) card.dataset.justDragged = "1"; clear(); if (target) void moveCantor(cantor.key, target); });
    card.addEventListener("pointercancel", clear);
  }
  function bindGridDrop(grid) {
    grid.addEventListener("dragover", event => {
      const target = event.target.closest(".cantor-card[data-cantor]");
      if (!target) return;
      event.preventDefault();
      grid.querySelectorAll(".drop-target").forEach(other => other.classList.remove("drop-target"));
      if (!target.classList.contains("dragging")) target.classList.add("drop-target");
    });
    grid.addEventListener("drop", event => {
      const target = event.target.closest(".cantor-card[data-cantor]");
      const key = event.dataTransfer?.getData("text/plain");
      if (!target || !key || key === target.dataset.cantor) return;
      event.preventDefault();
      void moveCantor(key, target.dataset.cantor);
    });
  }

  let currentCantorPath = "";
  async function showCantors(path, { keepStatus: keep = true, fresh = false } = {}) {
    currentCantorPath = path || "";
    if (fresh && editingCantors()) await refreshCantorPending();
    const body = $("pageBody");
    const keepStatus = keep ? $("cantorStatus")?.textContent || "" : "";
    body.replaceChildren();
    const editing = editingCantors();
    cantorEditToggle(body);
    const all = cantorList({ withDeleted: true });
    const cantors = all.filter(item => !item.deleted);
    const wanted = cantorKeyOf(path || "");
    if (!wanted) {
      setHeading("Cantor's Corner", "Cantor's Corner", "The cantors and priests behind the recordings on Mobile Moallem.");
      if (editing) editBar(body);
      if (!cantors.length) body.append(el("p", "page-empty", editing ? "No cantors yet. Add one here, or name a hymn's cantor in its editor." : "No cantors have been added yet."));
      const grid = el("div", "cantor-grid");
      for (const cantor of cantors) {
        const card = el("article", "cantor-card");
        card.dataset.cantor = cantor.key;
        const link = el("a", "cantor-card-link");
        link.draggable = false;
        link.href = "#/cantors/" + encodeURIComponent(cantor.key);
        const text = el("span", "cantor-card-text");
        const parts = new Set([...cantor.hymns.values()].flatMap(set => [...set]));
        const nameEl = el("strong", "", cantor.name);
        text.append(nameEl, el("span", "", countText(cantor.hymns.size) + (parts.size ? " · " + [...parts].sort().reverse().join(" and ") : "")));
        link.append(cantorPhoto(cantor), text);
        card.append(link);
        if (editing) { card.append(cantorTools(cantor, nameEl, link)); if (cantors.length > 1) bindCantorDrag(card, grid, cantor, cantors); }
        grid.append(card);
      }
      body.append(grid);
      if (editing && cantors.length > 1) { grid.classList.add("is-sortable"); bindGridDrop(grid); }
      const removed = all.filter(item => item.deleted);
      if (editing && removed.length) {
        const panel = el("details", "removed-sections");
        panel.append(el("summary", "", "Deleted cantors (" + removed.length + ")"));
        for (const cantor of removed) {
          const row = el("div", "removed-section-row");
          const restore = toolButton("Restore", "restore");
          restore.addEventListener("click", act(() => deleteCantor(cantor, false), cantor.name + " restored. It goes live when you push."));
          row.append(el("span", "", cantor.name), restore);
          panel.append(row);
        }
        body.append(panel);
      }
      if (keepStatus && $("cantorStatus")) $("cantorStatus").textContent = keepStatus;
      return;
    }
    const cantor = cantors.find(item => item.key === wanted);
    setHeading("Cantor's Corner", cantor?.name || path, cantor ? countText(cantor.hymns.size) + " on Mobile Moallem." : "No recordings by this cantor yet.", "#/cantors", "← All cantors");
    if (!cantor) return;
    const hero = el("div", "cantor-hero");
    hero.append(cantorPhoto(cantor, "large"));
    body.append(hero);
    if (editing) { editBar(body, { allowAdd: false }); hero.append(cantorTools(cantor, $("pageTitle"))); if (keepStatus) $("cantorStatus").textContent = keepStatus; }
    if (!cantor.hymns.size) { body.append(el("p", "page-empty", "No hymns name this cantor yet.")); return; }
    const groups = new Map();
    for (const id of cantor.hymns.keys()) {
      const season = id.split("/")[0];
      if (!groups.has(season)) groups.set(season, []);
      groups.get(season).push(id);
    }
    for (const [season, ids] of groups) {
      const group = el("section", "service-group");
      group.append(el("h3", "service-name", seasonLabel(season)));
      const grid = el("div", "hymn-grid");
      for (const id of ids) {
        const card = el("article", "hymn-card");
        const link = el("a", "hymn-card-link");
        link.href = "#/hymn/" + id;
        link.append(el("strong", "", "…"), el("span", "", [...cantor.hymns.get(id)].sort().reverse().join(" and ") + " recording"));
        hymnName(id).then(title => { link.firstChild.textContent = title; });
        card.append(link);
        grid.append(card);
      }
      group.append(grid);
      body.append(group);
    }
  }

  // ---------- FAQ ----------
  const FAQ = [
    ["What is Mobile Moallem?", "Mobile Moallem is a free library of Coptic Orthodox hymns. Each hymn can have its words in Coptic, English and Arabic, its Hazzat (the musical notation), and a recording you can follow along with."],
    ["How do I follow a hymn with its recording?", "Open a hymn and press play on its recording. The part being sung lights up as it plays. Tap any timed word or Hazzat line to jump straight to it."],
    ["What is the Text | Hazzat switch?", "Some hymns have both their words and their Hazzat. Use the switch above the hymn to move between them. Hymns that only have one of them open straight to it."],
    ["Can I choose which languages I see?", "Yes. In the Text view, use the language switches above the hymn to turn Coptic, Coptic English (the Coptic sounded out in English letters), English and Arabic on or off."],
    ["How do I make the words bigger?", "Use Size − and + above the hymn. It changes the words and the Hazzat together."],
    ["Can I slow a recording down or repeat a part?", "Yes. Use the speed menu next to the recording (0.5× to 2×), and Repeat part to loop the section you're practising."],
    ["I found a mistake in a hymn. How do I tell you?", "Open the hymn, choose Report error, tap the word or Hazzat line that's wrong, and describe the problem. It goes straight to our editors."],
    ["What is Cantor's Corner?", "A page for every cantor whose recordings are on Mobile Moallem, with the hymns we have from each of them. A hymn's Text and Hazzat recordings can be by different cantors."],
    ["Some seasons say Coming Soon!", "We're still preparing those seasons. They open as soon as their hymns are ready. Check the Update Log to see what's new."],
    ["Does it work on my phone?", "Yes. Mobile Moallem works in any modern browser on phones, tablets and computers. You can also add it to your home screen from your browser's share menu."],
    ["Is it free?", "Yes, completely free. It is made by the Mobile Moallem Team to serve the Coptic Orthodox Church."],
    ["I have another question.", "Send us a message from Contact Support and we'll get back to you."]
  ];
  function showFaq() {
    setHeading("Help", "Frequently asked questions", "Quick answers about using Mobile Moallem.");
    const body = $("pageBody");
    body.replaceChildren();
    const list = el("div", "faq-list");
    for (const [question, answer] of FAQ) {
      const item = el("details", "faq-item");
      const summary = el("summary", "", question);
      item.append(summary, el("p", "", answer));
      list.append(item);
    }
    const more = el("p", "faq-more");
    const link = el("a", "button button-gold", "Contact Support");
    link.href = "#/support";
    more.append(el("span", "", "Still need help? "), link);
    body.append(list, more);
  }

  // ---------- Contact Support ----------
  function showSupport() {
    setHeading("Help", "Contact Support", "Send a question, a problem or an idea to the Mobile Moallem Team. We read every message.");
    const body = $("pageBody");
    body.replaceChildren();
    const form = el("form", "support-form");
    form.noValidate = true;
    form.innerHTML = `
      <div class="support-row">
        <label class="support-field">Your name <span class="support-optional">(optional)</span><input name="name" type="text" maxlength="80" autocomplete="name"></label>
        <label class="support-field">Email <span class="support-optional">(optional, if you'd like a reply)</span><input name="contact" type="email" maxlength="160" autocomplete="email" inputmode="email"></label>
      </div>
      <label class="support-field">What is it about?
        <select name="topic">
          <option value="question">A question</option>
          <option value="problem">Something isn't working</option>
          <option value="hymn">A hymn or recording</option>
          <option value="suggestion">A suggestion</option>
          <option value="other">Something else</option>
        </select>
      </label>
      <label class="support-field">Message<textarea name="message" rows="6" maxlength="3000" required placeholder="Tell us what you need. If it's about a hymn, include its name."></textarea></label>
      <label class="support-trap" aria-hidden="true">Website<input name="website" type="text" tabindex="-1" autocomplete="off"></label>
      <div class="support-actions"><button class="button button-gold" type="submit">Send message</button><p class="support-status" role="status" aria-live="polite"></p></div>`;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const status = form.querySelector(".support-status"), button = form.querySelector("button[type=submit]");
      const data = Object.fromEntries(new FormData(form));
      if (String(data.message || "").trim().length < 10) { status.textContent = "Write at least 10 characters so we know how to help."; form.elements.message.focus(); return; }
      button.disabled = true;
      status.textContent = "Sending…";
      try {
        const response = await fetch("/api/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...data, page: sessionStorage.getItem("mm-last-page") || "" }) });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Your message could not be sent. Try again.");
        form.replaceChildren(el("div", "support-done"));
        form.firstChild.append(el("h2", "", "Thank you!"), el("p", "", "Your message is with the Mobile Moallem Team." + (data.contact ? " We'll reply to " + data.contact + "." : "")));
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    });
    body.append(form);
  }

  // ---------- Support inbox (editors) ----------
  async function showInbox() {
    if (!session.canEdit) { location.hash = "#/support"; return; }
    setHeading("Editor", "Support messages", "Messages sent from Contact Support on the live site. Mark each one resolved when it's handled.");
    const body = $("pageBody");
    body.replaceChildren(el("p", "page-empty", "Loading messages…"));
    try {
      const response = await fetch("/api/support", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Messages could not be loaded.");
      body.replaceChildren();
      const section = (title, tickets, resolved) => {
        const group = el("section", "support-inbox-group");
        group.append(el("h2", "support-inbox-title", title + " (" + tickets.length + ")"));
        if (!tickets.length) group.append(el("p", "page-empty", resolved ? "Nothing resolved yet." : "No open messages. You're all caught up."));
        for (const ticket of tickets) group.append(ticketCard(ticket));
        body.append(group);
      };
      section("Open", data.open, false);
      section("Resolved", data.resolved, true);
    } catch (error) {
      body.replaceChildren(el("p", "page-empty", error.message));
    }
  }
  const TOPIC_LABEL = { question: "Question", problem: "Something isn't working", hymn: "Hymn or recording", suggestion: "Suggestion", other: "Other" };
  function ticketCard(ticket) {
    const card = el("article", "ticket-card" + (ticket.status === "resolved" ? " is-resolved" : ""));
    card.id = "ticket-" + ticket.id;
    const head = el("div", "ticket-head");
    head.append(el("strong", "", ticket.name || "Someone"), el("span", "ticket-topic", TOPIC_LABEL[ticket.topic] || "Other"), el("time", "ticket-time", when(ticket.created_at)));
    card.append(head, el("p", "ticket-message", ticket.message));
    const meta = el("p", "ticket-meta");
    if (ticket.contact) { const mail = el("a", "", ticket.contact); mail.href = "mailto:" + ticket.contact; meta.append("Reply to: ", mail); }
    if (ticket.page) { if (meta.childNodes.length) meta.append(" · "); meta.append("Sent from: " + ticket.page); }
    if (meta.childNodes.length) card.append(meta);
    const note = el("textarea", "ticket-note");
    note.rows = 2; note.maxLength = 2000; note.placeholder = "Note for the team (optional)"; note.value = ticket.note || "";
    note.setAttribute("aria-label", "Note for the team");
    const button = el("button", "button " + (ticket.status === "resolved" ? "button-outline" : "button-gold"), ticket.status === "resolved" ? "Reopen" : "Mark resolved");
    button.type = "button";
    button.onclick = async () => {
      button.disabled = true;
      const response = await fetch("/api/support", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: ticket.id, status: ticket.status === "resolved" ? "open" : "resolved", note: note.value }) });
      if (response.ok) { await showInbox(); void refreshBell(); } else { button.disabled = false; alert("Could not save. Try again."); }
    };
    const actions = el("div", "ticket-actions");
    actions.append(note, button);
    card.append(actions);
    return card;
  }

  // ---------- Page frame ----------
  function setHeading(eyebrow, title, intro, backHref = "#/seasons", backText = "← All seasons") {
    $("pageEyebrow").textContent = eyebrow;
    $("pageTitle").textContent = title;
    $("pageIntro").textContent = intro;
    $("pageBack").href = backHref;
    $("pageBack").textContent = backText;
    document.title = title + " · Mobile Moallem";
  }
  function route(path) {
    if (path === "cantors" || path.startsWith("cantors/")) { showScreen("page"); void showCantors(path.slice(8), { fresh: true }); return true; }
    if (path === "faq") { showScreen("page"); showFaq(); return true; }
    if (path === "support") { showScreen("page"); showSupport(); return true; }
    if (path === "support/inbox") { showScreen("page"); void showInbox(); return true; }
    return false;
  }
  // Remember the page someone was on before Contact Support, so their message says where they were.
  window.addEventListener("hashchange", event => {
    const before = new URL(event.oldURL).hash;
    if (before && !/^#\/(support|faq)/u.test(before)) sessionStorage.setItem("mm-last-page", before);
    if (!/^#\/(cantors|faq|support)/u.test(location.hash)) document.title = "Mobile Moallem";
  });

  // ---------- Notifications bell (staging editors) ----------
  const bell = $("notifyBtn"), panel = $("notifyPanel"), badge = $("notifyBadge"), list = $("notifyList");
  let bellTimer = null;
  async function refreshBell() {
    if (!session.canEdit || !session.staging || !bell) return false;
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (!response.ok) return false;
      const data = await response.json();
      bell.hidden = false;
      badge.hidden = !data.count;
      badge.textContent = data.count > 99 ? "99+" : String(data.count);
      bell.setAttribute("aria-label", data.count ? "Notifications: " + data.count + " need attention" : "Notifications: nothing new");
      fillPanel(data.items);
      return true;
    } catch { return false; }
  }
  function fillPanel(items) {
    list.replaceChildren();
    if (!items.length) { list.append(el("p", "notify-empty", "You're all caught up. Error reports and support messages show up here.")); return; }
    for (const item of items) {
      const row = el("article", "notify-item notify-" + item.type);
      const kind = el("span", "notify-kind", item.type === "error" ? "Error report" : "Support message");
      const title = el("strong", "notify-title", item.type === "error" ? item.title : "From " + item.title);
      const where = item.type === "error" ? (item.section === "hazzat" ? "Hazzat" : item.section === "coptic" ? "Coptic words" : "English words") + (item.excerpt ? ": “" + item.excerpt.slice(0, 80) + "”" : "") : TOPIC_LABEL[item.topic] || "Message";
      const detail = el("span", "notify-where", where);
      const message = el("p", "notify-message", item.message.length > 180 ? item.message.slice(0, 180) + "…" : item.message);
      const actions = el("div", "notify-actions");
      const go = el("a", "notify-go", item.type === "error" ? "Fix it in the hymn →" : "Open message →");
      go.href = item.type === "error" ? "#/hymn/" + item.hymnId : "#/support/inbox";
      go.addEventListener("click", closePanel);
      const done = el("button", "notify-done", "Mark resolved");
      done.type = "button";
      done.onclick = async () => {
        done.disabled = true;
        const response = item.type === "error"
          ? await fetch("/api/error-reports", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id }) })
          : await fetch("/api/support", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id, status: "resolved", note: "" }) });
        if (response.ok) void refreshBell(); else done.disabled = false;
      };
      actions.append(go, done);
      row.append(kind, title, detail, message, el("time", "notify-time", when(item.createdAt)), actions);
      list.append(row);
    }
  }
  function openPanel() { panel.hidden = false; bell.setAttribute("aria-expanded", "true"); void refreshBell(); }
  function closePanel() { panel.hidden = true; bell?.setAttribute("aria-expanded", "false"); }
  bell?.addEventListener("click", event => { event.stopPropagation(); if (panel.hidden) openPanel(); else closePanel(); });
  document.addEventListener("click", event => { if (panel && !panel.hidden && !panel.contains(event.target)) closePanel(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && panel && !panel.hidden) { closePanel(); bell.focus(); } });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refreshBell(); });

  fetch("/api/session", { cache: "no-store" }).then(response => response.json()).then(data => {
    // Notifications only answer on staging, so a working bell also tells us this is staging.
    session = { canEdit: Boolean(data.canEdit), staging: Boolean(data.canEdit) };
    if (session.canEdit) {
      void refreshBell().then(found => {
        session.staging = found;
        const inboxLink = $("supportInboxLink");
        if (inboxLink) inboxLink.hidden = !found;
        if (found) bellTimer = setInterval(refreshBell, 120000);
      });
    } else $("supportInboxLink")?.setAttribute("hidden", "");
    if (location.hash.startsWith("#/cantors") || location.hash === "#/support/inbox") route(decodeURIComponent(location.hash.slice(2)));
  }).catch(() => {});

  globalThis.SitePages = { route, refreshBell };
})();
