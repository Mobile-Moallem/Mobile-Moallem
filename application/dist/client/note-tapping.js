/* Time notes inside Hazzat marks by ear. With "Time notes inside marks" on, play the Hazzat recording and
   press Space each time a new note starts inside the mark being sung: the marks' own start times are
   already set, so each tap gives the next note of the mark playing at that moment. A mark's taps are
   saved as how far through the mark each note starts (hazzatNoteTimings). Backspace undoes the last tap,
   Escape stops. Tapping a mark again replaces its note times. Saving goes through the normal autosave. */
(() => {
  const round = share => Math.round(share * 1000) / 1000;

  /** One tap. mark: {index, start, end, notes}; state: the taps so far in the mark being tapped (or null).
   *  Returns {state, shares, note} (note: which note, 2-based, now starts there) or {error, state}. */
  function tap(state, mark, time) {
    if (!mark || mark.notes < 2) return { error: "one-note", state };
    if (!(time > mark.start) || time >= mark.end) return { error: "outside", state };
    if (!state || state.index !== mark.index || state.start !== mark.start) {
      state = { index: mark.index, start: mark.start, next: 0, shares: Array(mark.notes - 1).fill(null) };
    }
    if (state.next >= mark.notes - 1) return { error: "all-timed", state };
    const share = round((time - mark.start) / (mark.end - mark.start));
    const before = state.shares.slice(0, state.next).filter(Number.isFinite).pop() ?? 0;
    if (!(share > before) || share >= 1) return { error: "too-close", state };
    const shares = state.shares.slice();
    shares[state.next] = share;
    state = { ...state, next: state.next + 1, shares };
    return { state, shares: shares.slice(), note: state.next + 1 };
  }

  /** Undo the last tap in the mark being tapped. */
  function undo(state) {
    if (!state || !state.next) return { error: "nothing", state };
    const shares = state.shares.slice();
    shares[state.next - 1] = null;
    state = { ...state, next: state.next - 1, shares };
    return { state, shares: shares.slice(), note: state.next + 2 };
  }

  /** The hymn's note times with one mark's list replaced, one entry per mark. */
  function withShares(all, count, index, shares) {
    const list = Array.from({ length: count }, (_, i) => (Array.isArray(all?.[i]) ? all[i] : null));
    list[index] = shares && shares.some(Number.isFinite) ? shares : null;
    return list;
  }

  globalThis.NoteTapping = { tap, undo, withShares };
  if (typeof document === "undefined") return;
  globalThis.NoteTapping.refresh = () => refresh();

  let active = false, state = null, hymnId = null;
  const el = id => document.getElementById(id);
  const hymn = () => (typeof current === "function" ? current() : null);
  const counts = h => h?.hazzatNoteCounts || [];
  const timedNotes = h => (h?.hazzatNoteTimings || []).reduce((sum, list) => sum + (Array.isArray(list) ? list.filter(Number.isFinite).length : 0), 0);
  const tappable = h => counts(h).reduce((sum, n) => sum + Math.max(0, n - 1), 0);
  const say = text => { const status = el("noteTapStatus"); if (status) status.textContent = text; };
  const pct = share => Math.round(share * 100) + "%";

  function summary(h) {
    return timedNotes(h) + " of " + tappable(h) + " notes inside marks have their own time. Untimed notes follow their line lengths.";
  }

  function stop(message) {
    if (!active) return;
    active = false; state = null;
    refresh();
    if (message) say(message);
  }

  function refresh() {
    const box = el("noteTapping");
    if (!box) return;
    const h = hymn();
    const show = Boolean(h && typeof canEdit !== "undefined" && canEdit && typeof view !== "undefined" && view === "hazzat" && tappable(h));
    box.hidden = !show;
    if (h?.id !== hymnId) { hymnId = h?.id; state = null; if (active) { active = false; } }
    if (!show || (typeof aligning !== "undefined" && aligning)) active = false;
    const button = el("noteTapBtn");
    button.textContent = active ? "Stop timing notes" : "Time notes inside marks";
    button.setAttribute("aria-pressed", String(active));
    box.classList.toggle("active", active);
    if (show && !active) say(summary(h));
  }

  // the mark playing at this moment, as the follow-along sees it
  function playingMark(h, time) {
    const filled = hazzatPlaybackTimings(h, time), index = lastTimedIndex(filled, time);
    if (index < 0) return null;
    const runs = h.hazzatNoteRuns?.[index];
    if (!hazzatLightsByNote(runs) || runs.length < 2) return { index, notes: 1 };
    const { start, end } = hazzatMarkSpan(runs, filled, index, true);
    return { index, start, end, notes: runs.length };
  }

  function save(h, index, shares) {
    h.hazzatNoteTimings = withShares(h.hazzatNoteTimings, counts(h).length, index, shares);
    document.querySelector('#readerContent .hazza-mark[data-position="' + index + '"]')?.classList.toggle("notes-timed", Boolean(shares?.some(Number.isFinite)));
    markUnsaved();
    updateKaraoke();
  }

  function onTap() {
    const h = hymn(), player = players.hazzat;
    if (!h) return;
    if (!player.getAttribute("src")) { say("Choose this hymn's Hazzat recording first."); return; }
    if (player.paused) { player.play().catch(() => say("Playback could not start.")); say("Playing. Press Space as each new note starts inside a mark."); return; }
    const time = heardTime(player), mark = playingMark(h, time);
    if (!mark) { say("No mark is playing yet. Tap once the first mark has started."); return; }
    const result = tap(state, mark, time);
    state = result.state;
    if (result.error === "one-note") { say("Mark " + (mark.index + 1) + " has one note, so there is nothing to time inside it."); return; }
    if (result.error === "outside") { say("That tap came after mark " + (mark.index + 1) + " ended."); return; }
    if (result.error === "all-timed") { say("All " + mark.notes + " notes of mark " + (mark.index + 1) + " are timed. The next tap goes to the next mark."); return; }
    if (result.error === "too-close") { say("Too close to the previous note; tap again when the next note starts."); return; }
    save(h, mark.index, result.shares);
    say("Mark " + (mark.index + 1) + ": note " + result.note + " of " + mark.notes + " starts " + pct(result.shares[result.note - 2]) + " of the way in." + (result.note === mark.notes ? " Mark done." : ""));
  }

  function onUndo() {
    const h = hymn();
    const result = undo(state);
    if (result.error) { say("Nothing to undo in the mark being tapped."); return; }
    state = result.state;
    save(h, state.index, result.shares);
    say("Undid note " + result.note + " of mark " + (state.index + 1) + ".");
  }

  function wire() {
    const box = el("noteTapping");
    if (!box) return;
    el("noteTapBtn").addEventListener("click", () => {
      if (active) { stop(summary(hymn())); return; }
      const h = hymn();
      if (!h) return;
      if (typeof aligning !== "undefined" && aligning) { say("Finish aligning first."); return; }
      active = true; state = null;
      if (typeof showPlayer === "function") showPlayer("hazzat");
      refresh();
      say("Play the Hazzat recording and press Space each time a new note starts inside a mark (the marks' starts are already set). Backspace undoes the last tap, Escape stops. Tapping a mark again replaces its note times.");
    });
    el("noteTapClearMark").addEventListener("click", () => {
      const h = hymn();
      if (!h) return;
      const time = heardTime(players.hazzat), mark = state ? { index: state.index } : playingMark(h, time);
      if (!mark) { say("Play to the mark you want to clear, or tap it first."); return; }
      state = null;
      save(h, mark.index, null);
      say("Cleared the note times of mark " + (mark.index + 1) + ". Its notes follow their line lengths again.");
    });
    el("noteTapClearAll").addEventListener("click", () => {
      const h = hymn();
      if (!h || !timedNotes(h) || !confirm("Clear the note times of every mark in this hymn?")) return;
      state = null;
      h.hazzatNoteTimings = [];
      markUnsaved();
      renderReader();
      say("Cleared all note times. " + summary(h));
    });
    // Before the page's own Space handling (play/pause, aligning).
    window.addEventListener("keydown", event => {
      if (!active || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) return;
      if (![" ", "Backspace", "Escape"].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === " ") onTap();
      else if (event.key === "Backspace") onUndo();
      else stop(summary(hymn()));
    }, true);
    refresh();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();
