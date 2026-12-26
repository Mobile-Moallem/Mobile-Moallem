// Update log UI: "What's new" card on the home page, the full history page (#/updates)
// and the editors' review page (#/updates/pending) where pending changes are approved as a numbered update.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "className") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter(Boolean));
    return node;
  };
  const HOME_NOTES = 5;
  let homeOpen = false;
  let editor = false;
  let pendingState = null;

  const formatDate = ms => {
    try { return new Date(ms).toLocaleDateString(document.documentElement.lang === "ar" ? "ar-EG" : "en-US", { year: "numeric", month: "long", day: "numeric" }); }
    catch { return new Date(ms).toDateString(); }
  };
  const getJson = async url => {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not load updates.");
    return data;
  };
  const postJson = async (url, body) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || "Something went wrong. Try again."), { status: response.status });
    return data;
  };
  const notesList = (notes, limit = Infinity) => {
    const list = el("ul", { className: "update-notes" }, ...notes.slice(0, limit).map(note => el("li", { text: note, lang: "en", dir: "auto" })));
    return list;
  };
  const updateHeading = (tag, update) => el(tag, { text: "Update " + update.version });

  async function renderHome() {
    const host = $("updateHome");
    if (!host) return;
    let latest = null, pendingCount = 0;
    try { latest = (await getJson("/api/updates?limit=1")).updates?.[0] || null; } catch {}
    if (editor) { try { pendingCount = (await getJson("/api/updates/pending")).entries.length; } catch {} }
    host.replaceChildren();
    if (!latest && !editor) { host.hidden = true; return; }
    const card = el("section", { className: "update-card" + (latest ? " update-bar" : ""), "aria-labelledby": "updateHomeTitle" });
    if (latest) {
      // A one-line bar under the hero; its button unrolls the latest notes.
      const extra = latest.notes.length - HOME_NOTES;
      const label = el("span", { className: "update-bar-label", text: homeOpen ? "Hide changes" : "Show changes" });
      const chevron = el("span", { className: "update-bar-chevron", "aria-hidden": "true" });
      chevron.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
      const toggle = el("button", { className: "update-bar-toggle", type: "button", id: "updateHomeTitle", "aria-expanded": String(homeOpen), "aria-controls": "updateHomeBody" },
        el("span", { className: "update-bar-summary" },
          el("span", { className: "eyebrow", text: "What's new" }),
          el("span", { className: "update-bar-version", text: "Update " + latest.version }),
          el("span", { className: "update-bar-meta" },
            el("span", { className: "update-date", text: formatDate(latest.approvedAt) }),
            el("span", { className: "update-bar-dot", "aria-hidden": "true", text: "·" }),
            el("span", { className: "update-bar-count", text: latest.notes.length === 1 ? "1 change" : latest.notes.length + " changes" }))),
        el("span", { className: "update-bar-action" }, label, chevron));
      const body = el("div", { className: "update-bar-body", id: "updateHomeBody", hidden: !homeOpen },
        notesList(latest.notes, HOME_NOTES),
        el("button", { className: "update-bar-more", type: "button", text: extra > 0 ? "See all " + extra + " more in the Update Log" : "Open the Update Log", onclick: () => void openLog() }));
      toggle.addEventListener("click", () => {
        homeOpen = !homeOpen;
        toggle.setAttribute("aria-expanded", String(homeOpen));
        body.hidden = !homeOpen;
        label.textContent = homeOpen ? "Hide changes" : "Show changes";
      });
      card.append(el("h2", { className: "update-bar-heading" }, toggle), body);
    } else {
      card.append(el("div", { className: "update-card-head" }, el("p", { className: "eyebrow", id: "updateHomeTitle", text: "What's new" })), el("p", { className: "update-empty", text: "No updates published yet." }));
    }
    if (editor) {
      // Editors always get a way in, even before anything is pending.
      card.append(el("div", { className: "update-pending-banner" },
        el("span", { text: !pendingCount ? "No pending changes yet. Edits show up here for approval." : pendingCount === 1 ? "1 pending change waiting for approval" : pendingCount + " pending changes waiting for approval" }),
        el("a", { className: "update-link", href: "#/updates/pending", text: "Review & approve →" })));
    }
    host.append(card);
    host.hidden = false;
  }

  async function renderHistory() {
    const body = $("updatesBody");
    $("updatesTitle").textContent = "What's new";
    $("updatesIntro").textContent = "Every change to the hymn library, newest first.";
    body.replaceChildren(el("p", { className: "update-empty", text: "Loading updates…" }));
    try {
      const { updates } = await getJson("/api/updates?limit=200");
      const list = el("div", { className: "update-list" });
      if (editor) list.append(el("a", { className: "update-link", href: "#/updates/pending", text: "Review pending changes →" }));
      for (const update of updates) list.append(el("article", { className: "update-entry" }, updateHeading("h2", update), el("span", { className: "update-date", text: formatDate(update.approvedAt) }), notesList(update.notes)));
      if (!updates.length) list.append(el("p", { className: "update-empty", text: "No updates published yet." }));
      body.replaceChildren(list);
    } catch (error) { body.replaceChildren(el("p", { className: "update-empty", text: error.message })); }
  }

  function setStatus(message, ok = false) {
    const status = $("pendingStatus");
    if (!status) return;
    status.textContent = message || "";
    status.classList.toggle("ok", ok);
  }

  async function renderPending(message = "", ok = false) {
    const body = $("updatesBody");
    $("updatesTitle").textContent = "Pending changes";
    $("updatesIntro").textContent = "Edits are logged here automatically. Reword or remove notes, add your own, then approve them as an update everyone can see.";
    if (!pendingState) body.replaceChildren(el("p", { className: "update-empty", text: "Loading pending changes…" }));
    try { pendingState = await getJson("/api/updates/pending"); }
    catch (error) { body.replaceChildren(el("p", { className: "update-empty", text: error.message })); return; }
    const { entries, nextVersion } = pendingState;
    const list = el("ul", { className: "pending-list", "aria-label": "Pending changes" });
    for (const entry of entries) list.append(pendingItem(entry));
    const addInput = el("input", { type: "text", maxlength: "300", placeholder: "Add a note, e.g. Renamed seasons (Nayrouz, Theophany…)", "aria-label": "New note" });
    const addForm = el("form", { className: "pending-add", onsubmit: async event => {
      event.preventDefault();
      const summary = addInput.value.trim();
      if (!summary) return;
      try { await postJson("/api/updates/pending", { action: "add", summary }); await renderPending("Note added.", true); }
      catch (error) { setStatus(error.message); }
    } }, addInput, el("button", { className: "button button-outline", type: "submit", text: "Add note" }));
    const minor = el("input", { type: "radio", name: "updateBump", value: "minor", checked: true });
    const major = el("input", { type: "radio", name: "updateBump", value: "major" });
    const approveButton = el("button", { className: "button button-gold", type: "button", text: "Approve as Update " + nextVersion.minor, disabled: !entries.length });
    const versionFor = () => major.checked ? nextVersion.major : nextVersion.minor;
    const relabel = () => { approveButton.textContent = "Approve as Update " + versionFor(); };
    minor.addEventListener("change", relabel);
    major.addEventListener("change", relabel);
    approveButton.addEventListener("click", async () => {
      const versionLabel = versionFor();
      const count = entries.length;
      if (!window.confirm("Publish Update " + versionLabel + " with " + count + (count === 1 ? " note" : " notes") + "? Everyone visiting the site will see it.")) return;
      approveButton.disabled = true;
      try {
        await postJson("/api/updates/approve", { entryIds: entries.map(entry => entry.id), bump: major.checked ? "major" : "minor", expectedVersion: versionLabel });
        pendingState = null;
        await renderPending("Update " + versionLabel + " is published.", true);
        void renderHome();
      } catch (error) {
        approveButton.disabled = false;
        if (error.status === 409) { pendingState = null; await renderPending(error.message); }
        else setStatus(error.message);
      }
    });
    const approve = el("section", { className: "pending-approve", "aria-label": "Approve update" },
      el("fieldset", {},
        el("legend", { text: "Number this update" }),
        el("label", {}, minor, el("span", { text: "Update " + nextVersion.minor })),
        nextVersion.major !== nextVersion.minor ? el("label", {}, major, el("span", { text: "Major update " + nextVersion.major })) : null),
      el("div", {}, approveButton));
    body.replaceChildren(
      el("a", { className: "update-link", href: "#/updates", text: "See published updates →" }),
      el("p", { className: "pending-status", id: "pendingStatus", role: "status", "aria-live": "polite" }),
      entries.length ? list : el("p", { className: "update-empty", text: "No pending changes. New edits will show up here." }),
      ...(pendingState.waitingForPush ? [el("p", { className: "update-waiting" },
        el("span", { text: pendingState.waitingForPush === 1 ? "1 more note is waiting until its change is pushed to the live site." : pendingState.waitingForPush + " more notes are waiting until their changes are pushed to the live site." }), " ",
        el("a", { className: "update-link", href: "#/sync", text: "Push to live site →" }))] : []),
      addForm,
      approve,
      numbersPanel()
    );
    void fillNumbers();
    setStatus(message, ok);
  }

  function pendingItem(entry) {
    const text = el("span", { className: "pending-item-text", text: entry.summary, lang: "en", dir: "auto" });
    const meta = el("span", { className: "pending-item-meta", text: [entry.editor, formatDate(entry.updatedAt)].filter(Boolean).join(" · ") });
    const main = el("div", { className: "pending-item-main" }, text, meta);
    const editButton = el("button", { className: "button button-outline update-button-small", type: "button", text: "Edit" });
    const removeButton = el("button", { className: "button button-outline update-button-small", type: "button", text: "Remove" });
    const item = el("li", { className: "pending-item" }, main, el("div", { className: "pending-item-actions" }, editButton, removeButton));
    editButton.addEventListener("click", () => {
      const input = el("input", { type: "text", maxlength: "300", value: entry.summary, "aria-label": "Edit note" });
      const save = el("button", { className: "button button-gold update-button-small", type: "submit", text: "Save" });
      const cancel = el("button", { className: "button button-outline update-button-small", type: "button", text: "Cancel", onclick: () => void renderPending() });
      const form = el("form", { className: "pending-item-main", onsubmit: async event => {
        event.preventDefault();
        try { await postJson("/api/updates/pending", { action: "edit", id: entry.id, summary: input.value }); await renderPending("Note saved.", true); }
        catch (error) { setStatus(error.message); }
      } }, input, el("div", { className: "pending-item-actions" }, save, cancel));
      item.replaceChildren(form);
      input.focus();
    });
    removeButton.addEventListener("click", async () => {
      try { await postJson("/api/updates/pending", { action: "dismiss", id: entry.id }); await renderPending("Note removed.", true); }
      catch (error) { setStatus(error.message); }
    });
    return item;
  }

  // "Update numbers": staging's updates, oldest first, renumbered 1.0, 1.1, 1.2… with a jump to the
  // next whole number at each one ticked Major. Saving also replaces the live site's Update Log.
  function chevronIcon() {
    const icon = el("span", { className: "update-numbers-chevron", "aria-hidden": "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
    return icon;
  }
  function numbersPanel() {
    return el("details", { className: "update-numbers", id: "updateNumbers" },
      el("summary", {}, el("span", { text: "Manage past updates" }), el("span", { className: "update-numbers-flag", id: "updateNumbersFlag", hidden: true, text: "Needs fixing" }), chevronIcon()),
      el("div", { id: "updateNumbersBody" }, el("p", { className: "update-empty", text: "Loading updates…" })));
  }
  async function fillNumbers() {
    const box = $("updateNumbersBody");
    if (!box) return;
    let data;
    try { data = await getJson("/api/updates/history"); }
    catch (error) { box.replaceChildren(el("p", { className: "update-empty", text: error.message })); return; }
    if (!data.updates.length) { box.replaceChildren(el("p", { className: "update-empty", text: "No updates published yet." })); return; }
    $("updateNumbersFlag").hidden = !data.needsFix;
    if (data.needsFix) $("updateNumbers").open = true;
    const majors = new Set(data.updates.filter(update => update.major).map(update => update.id));
    const selected = new Set();
    let editing = null;
    const manage = async (body, message, near) => {
      status.textContent = "Saving…";
      if (near) near.textContent = "Saving…";
      try {
        await postJson("/api/updates/manage", body);
        pendingState = null;
        await renderPending(message + (data.copiesToLive ? " The live site now shows the same list." : ""), true);
        $("updateNumbers").open = true;
        $("pendingStatus")?.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch (error) {
        const text = error.message || "Could not save. Try again.";
        status.textContent = text;
        if (near) { near.textContent = text; near.scrollIntoView({ block: "center", behavior: "smooth" }); }
      }
    };
    const toolbar = el("div", { className: "update-manage-toolbar" });
    const drawToolbar = () => {
      const count = selected.size;
      const merge = el("button", { className: "button button-outline", type: "button", text: "Merge selected (" + count + ")", disabled: count < 2 });
      const remove = el("button", { className: "button button-outline update-delete", type: "button", text: "Delete selected (" + count + ")", disabled: !count });
      merge.addEventListener("click", () => {
        const chosen = data.updates.filter(update => selected.has(update.id));
        if (!window.confirm("Merge " + chosen.map(update => update.current).join(", ") + " into one update? It keeps every note and the date of the newest one. The updates after it are renumbered.")) return;
        void manage({ action: "merge", ids: chosen.map(update => update.id) }, chosen.length + " updates merged into one.");
      });
      remove.addEventListener("click", () => {
        const chosen = data.updates.filter(update => selected.has(update.id));
        if (!window.confirm("Delete " + (chosen.length === 1 ? "Update " + chosen[0].current : chosen.length + " updates (" + chosen.map(update => update.current).join(", ") + ")") + " from the Update Log on both sites? The updates after it are renumbered.")) return;
        void manage({ action: "delete", ids: chosen.map(update => update.id) }, chosen.length === 1 ? "Update deleted." : chosen.length + " updates deleted.");
      });
      toolbar.replaceChildren(el("span", { className: "update-manage-hint", text: count ? (count === 1 ? "1 update selected" : count + " updates selected") : "Select updates to merge or delete them." }), merge, remove);
    };
    // The notes box that is open, so "Save numbers" can't throw away an edit that wasn't saved yet.
    let openEdit = null;
    const unsavedNotes = () => {
      if (!openEdit || editing !== openEdit.update.id) return null;
      const notes = openEdit.area.value.split("\n").map(line => line.trim()).filter(Boolean);
      return JSON.stringify(notes) === JSON.stringify(openEdit.update.notes) ? null : { update: openEdit.update, notes };
    };
    const editor = update => {
      const area = el("textarea", { rows: String(Math.min(12, Math.max(3, update.notes.length + 1))), "aria-label": "Notes for Update " + update.current, lang: "en", dir: "auto" });
      area.value = update.notes.join("\n");
      openEdit = { update, area };
      const save = el("button", { className: "button button-gold update-button-small", type: "submit", text: "Save notes" });
      const formStatus = el("p", { className: "pending-status update-manage-status", role: "status", "aria-live": "polite" });
      // Each note with its own Remove button: one press takes it out on staging and the live site.
      const bulletList = el("ul", { className: "update-manage-bullets", "aria-label": "Notes in Update " + update.current },
        ...update.notes.map((note, index) => {
          const remove = el("button", { className: "button button-outline update-button-small update-delete", type: "button", text: "Remove", "aria-label": "Remove the note: " + note });
          remove.addEventListener("click", () => {
            const notes = update.notes.filter((_, i) => i !== index);
            if (!notes.length) { formStatus.textContent = "This is the update's only note. To take it out, delete the whole update instead."; return; }
            if (!window.confirm("Remove this note from Update " + update.current + (data.copiesToLive ? " on staging and the live site" : "") + "?\n\n" + note)) return;
            remove.disabled = true;
            void manage({ action: "edit", ids: [update.id], notes }, "Removed a note from Update " + update.current + ".", formStatus);
          });
          return el("li", { className: "update-manage-bullet" }, el("span", { lang: "en", dir: "auto", text: note }), remove);
        }));
      const cancel = el("button", { className: "button button-outline update-button-small", type: "button", text: "Cancel", onclick: () => { editing = null; draw(); } });
      const form = el("form", { className: "update-manage-edit", onsubmit: event => {
        event.preventDefault();
        const notes = area.value.split("\n").map(line => line.trim()).filter(Boolean);
        if (!notes.length) { formStatus.textContent = "An update needs at least one note. Delete it instead."; area.focus(); return; }
        void manage({ action: "edit", ids: [update.id], notes }, "Update " + update.current + " saved.", formStatus);
      } }, bulletList, el("p", { className: "update-manage-note", text: "Or reword the notes here, one per line, then Save notes." }), area, el("div", { className: "pending-item-actions" }, cancel, save), formStatus);
      setTimeout(() => area.focus(), 0);
      return form;
    };
    const rows = el("ol", { className: "update-numbers-list" });
    const status = el("p", { className: "pending-status", role: "status", "aria-live": "polite" });
    const numberFor = () => {
      let major = 1, minor = -1;
      return data.updates.map((update, index) => { if (index && majors.has(update.id)) { major += 1; minor = 0; } else minor += 1; return major + "." + minor; });
    };
    const draw = () => {
      const numbers = numberFor();
      rows.replaceChildren(...data.updates.map((update, index) => {
        const box = el("input", { type: "checkbox", disabled: index === 0 });
        box.checked = majors.has(update.id);
        box.addEventListener("change", () => { if (box.checked) majors.add(update.id); else majors.delete(update.id); draw(); rows.querySelectorAll("input")[index]?.focus(); });
        const changed = update.current !== numbers[index];
        const pick = el("input", { type: "checkbox", "aria-label": "Select Update " + update.current });
        pick.checked = selected.has(update.id);
        pick.addEventListener("change", () => { if (pick.checked) selected.add(update.id); else selected.delete(update.id); drawToolbar(); });
        const edit = el("button", { className: "button button-outline update-button-small", type: "button", text: "Edit", "aria-label": "Edit Update " + update.current });
        edit.addEventListener("click", () => { editing = update.id; draw(); });
        return el("li", { className: "update-numbers-row" + (changed ? " is-changed" : "") + (editing === update.id ? " is-editing" : "") },
          el("label", { className: "update-numbers-pick" }, pick),
          el("span", { className: "update-numbers-version" },
            changed ? el("s", { text: update.current }) : null, changed ? " → " : null, el("strong", { text: numbers[index] })),
          el("span", { className: "update-numbers-meta" }, el("span", { text: formatDate(update.approvedAt) }), " · ",
            el("span", { text: update.notes.length === 1 ? "1 change" : update.notes.length + " changes" }), " · ",
            el("span", { className: "update-numbers-first", lang: "en", dir: "auto", text: update.notes[0] || "" })),
          edit,
          el("label", { className: "update-numbers-major" }, box, el("span", { text: "Major" })),
          editing === update.id ? editor(update) : null);
      }));
    };
    draw();
    drawToolbar();
    const save = el("button", { className: "button button-gold", type: "button", text: data.copiesToLive ? "Save numbers and copy to the live site" : "Save numbers" });
    save.addEventListener("click", async () => {
      const unsaved = unsavedNotes();
      if (unsaved && !unsaved.notes.length) { status.textContent = "An update needs at least one note. Delete it instead."; openEdit.area.focus(); return; }
      if (data.copiesToLive && !window.confirm((unsaved ? "Your edit to Update " + unsaved.update.current + " is saved too. " : "") + "Save these numbers and replace the live site's Update Log with this list? Anything the live site's log has that isn't in this list is removed from it.")) return;
      save.disabled = true; status.textContent = "Saving…";
      try {
        // An open notes edit is saved first, so it isn't lost.
        if (unsaved) await postJson("/api/updates/manage", { action: "edit", ids: [unsaved.update.id], notes: unsaved.notes });
        await postJson("/api/updates/renumber", { order: data.updates.map(update => update.id), majors: [...majors] });
        pendingState = null;
        await renderPending((unsaved ? "Update " + unsaved.update.current + " notes saved. " : "") + (data.copiesToLive ? "Update numbers saved, and the live site now shows this list." : "Update numbers saved."), true);
      } catch (error) { status.textContent = error.message; save.disabled = false; }
    });
    // Past updates made on the live site before editing was locked: only looked up when asked.
    const rescue = el("button", { className: "button button-outline", type: "button", text: "Find past updates on the live site" });
    rescue.hidden = !data.copiesToLive;
    rescue.addEventListener("click", async () => {
      rescue.disabled = true; status.textContent = "Looking at the live site's Update Log…";
      try {
        const found = (await getJson("/api/updates/live-only")).updates;
        if (!found.length) { status.textContent = "The live site has no updates that staging is missing."; rescue.disabled = false; return; }
        const list = found.map(update => "• " + formatDate(update.approvedAt) + " (" + (update.notes.length === 1 ? "1 change" : update.notes.length + " changes") + "): " + (update.notes[0] || "")).join("\n");
        if (!window.confirm("Copy " + (found.length === 1 ? "this past update" : "these " + found.length + " past updates") + " from the live site to staging, then number every update in date order?\n\n" + list)) { status.textContent = ""; rescue.disabled = false; return; }
        await postJson("/api/updates/import-live", { ids: found.map(update => update.id) });
        pendingState = null;
        await renderPending(found.length === 1 ? "1 past update copied to staging and numbered by date." : found.length + " past updates copied to staging and numbered by date.", true);
      } catch (error) { status.textContent = error.message; rescue.disabled = false; }
    });
    box.replaceChildren(
      el("p", { className: "update-numbers-help", text: "Updates count up in date order: 1.0, 1.1, 1.2… Tick Major on an update to make it the next whole number (for example 2.0). Edit an update's notes, or select updates to merge or delete them. The live site's Update Log is always a copy of this list." }),
      toolbar, rows, el("div", { className: "update-numbers-actions" }, rescue, save), status);
  }

  // Update Log popup: every published update as a row that unrolls to show its notes.
  let lastFocus = null;
  const logDialog = () => $("updateLogDialog");
  async function openLog() {
    const dialog = logDialog(), body = $("updateLogBody");
    if (!dialog) return;
    lastFocus = document.activeElement;
    dialog.hidden = false;
    document.body.classList.add("dialog-open");
    $("updateLogClose").focus();
    body.replaceChildren(el("p", { className: "update-empty", text: "Loading updates…" }));
    try {
      const { updates } = await getJson("/api/updates?limit=200");
      if (!updates.length) { body.replaceChildren(el("p", { className: "update-empty", text: "No updates yet. Check back soon." })); return; }
      body.replaceChildren(...updates.map((update, i) => el("details", { className: "log-entry", open: i === 0 },
        el("summary", {}, el("span", { className: "log-version", text: "Update " + update.version }), el("span", { className: "log-date", text: formatDate(update.approvedAt) })),
        notesList(update.notes))));
    } catch (error) { body.replaceChildren(el("p", { className: "update-empty", text: error.message })); }
  }
  function closeLog() {
    const dialog = logDialog();
    if (!dialog || dialog.hidden) return;
    dialog.hidden = true;
    document.body.classList.remove("dialog-open");
    lastFocus?.focus?.();
  }
  $("updateLogBtn")?.addEventListener("click", () => void openLog());
  $("updateLogClose")?.addEventListener("click", closeLog);
  logDialog()?.addEventListener("click", event => { if (event.target === logDialog()) closeLog(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeLog(); });

  globalThis.UpdateLog = {
    open: () => void openLog(),
    init(canEdit) { editor = Boolean(canEdit); },
    refreshHome() { void renderHome(); },
    async show(pending) {
      pendingState = null;
      if (pending && editor) await renderPending();
      else await renderHistory();
    }
  };
})();
