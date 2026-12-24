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
  function cantorList() {
    const byName = new Map();
    for (const [id, state] of Object.entries(hymnLibraryState || {})) {
      if (!state?.cantor || state.removed) continue;
      const season = id.split("/")[0];
      if (!session.canEdit && !seasonIsPublic(season)) continue;
      const key = state.cantor.toLocaleLowerCase();
      if (!byName.has(key)) byName.set(key, { name: state.cantor, hymns: [] });
      byName.get(key).hymns.push(id);
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  const initials = name => name.split(/\s+/u).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  async function showCantors(name) {
    const body = $("pageBody");
    body.replaceChildren();
    const cantors = cantorList();
    if (!name) {
      setHeading("Cantor's Corner", "Cantor's Corner", "Every cantor on Mobile Moallem and the hymn recordings they sing.");
      if (!cantors.length) { body.append(el("p", "page-empty", "No cantors have been added yet. Editors add a cantor's name to a hymn in its editor.")); return; }
      const grid = el("div", "cantor-grid");
      for (const cantor of cantors) {
        const card = el("a", "cantor-card");
        card.href = "#/cantors/" + encodeURIComponent(cantor.name);
        const avatar = el("span", "cantor-avatar", initials(cantor.name));
        avatar.setAttribute("aria-hidden", "true");
        const text = el("span", "cantor-card-text");
        text.append(el("strong", "", cantor.name), el("span", "", cantor.hymns.length === 1 ? "1 recording" : cantor.hymns.length + " recordings"));
        card.append(avatar, text);
        grid.append(card);
      }
      body.append(grid);
      return;
    }
    const cantor = cantors.find(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    setHeading("Cantor's Corner", cantor?.name || name, cantor ? (cantor.hymns.length === 1 ? "1 recording on Mobile Moallem." : cantor.hymns.length + " recordings on Mobile Moallem.") : "No recordings by this cantor yet.", "#/cantors", "← All cantors");
    if (!cantor) return;
    const groups = new Map();
    for (const id of cantor.hymns) {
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
        link.append(el("strong", "", "…"), el("span", "", "Recording"));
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
    ["What is Cantor's Corner?", "A page for every cantor whose recordings are on Mobile Moallem, listing the hymns each of them sings."],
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
    if (path === "cantors" || path.startsWith("cantors/")) { showScreen("page"); void showCantors(path.slice(8)); return true; }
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
