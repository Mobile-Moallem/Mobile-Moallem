const $ = id => document.getElementById(id);
const audio = $("audio");
const players = { hazzat: audio, english: $("englishAudio"), coptic: $("copticAudio") };
const playerPrefix = { hazzat: "", english: "english", coptic: "coptic" };
const playerElement = (kind, suffix) => $(kind === "hazzat" ? suffix[0].toLowerCase() + suffix.slice(1) : playerPrefix[kind] + suffix);
// The moment the listener actually hears. Browsers report currentTime only a few times a second,
// so glide between reports, and step back by the speaker/Bluetooth output delay.
let latencyContext = null;
function outputLatency() {
  try {
    if (!latencyContext) latencyContext = new (window.AudioContext || window.webkitAudioContext)();
    return Math.min(0.5, Math.max(0, (latencyContext.outputLatency || 0) + (latencyContext.baseLatency || 0)));
  } catch { return 0; }
}
function primeOutputLatency() { // from a tap, so the browser lets the context run and report its real delay
  outputLatency();
  try { if (latencyContext?.state === "suspended") latencyContext.resume().catch(() => {}); } catch {}
}
const playbackClocks = new WeakMap();
function heardTime(player, now = performance.now()) {
  const raw = player.currentTime;
  if (!Number.isFinite(raw)) return raw;
  let clock = playbackClocks.get(player);
  if (!clock) playbackClocks.set(player, clock = { raw: NaN, at: now, shown: raw, floor: raw });
  if (player.paused || player.seeking) {
    clock.raw = raw; clock.at = now; clock.shown = raw; clock.floor = raw;
    return raw;
  }
  const rate = player.playbackRate || 1;
  if (raw !== clock.raw) {
    const expected = clock.raw + (now - clock.at) / 1000 * rate;
    if (!Number.isFinite(clock.raw) || Math.abs(raw - expected) > 0.4) clock.floor = raw; // a seek or loop, not a normal report
    clock.raw = raw; clock.at = now;
  }
  let time = raw + Math.min(0.5, (now - clock.at) / 1000) * rate;
  if (time < clock.shown && clock.shown - time < 0.25) time = clock.shown; // a late report never pulls the highlight back
  clock.shown = time;
  // Never show the part before where playback was started from.
  return Math.max(clock.floor, time - outputLatency());
}
let karaokeFrame = 0;
let karaokeShown = "";
function runKaraokeFrames() {
  if (karaokeFrame) return;
  const frame = () => {
    karaokeFrame = 0;
    const player = activePlaybackKind ? players[activePlaybackKind] : null;
    if (!player || player.paused) return;
    updateKaraoke(true);
    karaokeFrame = requestAnimationFrame(frame);
  };
  karaokeFrame = requestAnimationFrame(frame);
}
function syncSeekProgress(slider) {
  const fraction = Math.max(0, Math.min(1, Number(slider.value) / Number(slider.max)));
  slider.style.setProperty("--seek-fraction", String(fraction));
}
const pausePlayers = () => Object.values(players).forEach(player => player.pause());
function hidePlayer() {
  $("recordingGrid").hidden = true;
  $("readerView").classList.remove("recording-open");
  for (const card of $("recordingGrid").querySelectorAll("[data-recording-section]")) card.hidden = true;
  activePlaybackKind = null;
  pausePlayers();
}
function showPlayer(kind) {
  if (!current()) return;
  $("recordingGrid").hidden = false;
  $("readerView").classList.add("recording-open");
  for (const card of $("recordingGrid").querySelectorAll("[data-recording-section]")) card.hidden = card.dataset.recordingSection !== kind;
  for (const [name, player] of Object.entries(players)) if (name !== kind) player.pause();
}
const workspace = document.querySelector(".workspace");
let seasonIndex = [];
let customLibrary = { seasons: [], categories: [], hymns: [] };
let audioMatches = {};
let recordingsBySeason = {};
// Claude's cantor labels (catalog/cantors.json): known cantors with other spellings of their names,
// and the cantor of each uploaded recording, read from the files' own labels.
let cantorCatalog = { cantors: [], recordings: {} };
let cantorCatalogPromise = null;
const loadCantorCatalog = () => cantorCatalogPromise ||= fetch("./catalog/cantors.json?v=1").then(r => r.ok ? r.json() : null)
  .then(data => { if (data) cantorCatalog = { cantors: [], recordings: {}, ...data }; return cantorCatalog; })
  .catch(() => { cantorCatalogPromise = null; return cantorCatalog; });
let selectedSeason = "annual";
let seasonServices = [];
let selectedFolder = null;
let hymnLibraryState = {};
let showRemovedHymns = false;
let hazzatImportPages = [];
let selectedId = null;
let view = "words";
let textLanguage = "coptic";
// Which languages the Text view shows; each reader's choice is remembered on their device.
const shownLanguages = (() => {
  const all = { coptic: true, copticEnglish: true, english: true, arabic: true };
  try { return { ...all, ...JSON.parse(localStorage.getItem("mm-shown-languages") || "{}") }; } catch { return all; }
})();
function hymnArabicText(h) { return h.arabicTextOverride || catalogText(h, "arabic"); }
// Coptic English for one Coptic line: the editor's version where they wrote one, otherwise sounded out automatically.
function copticEnglishWords(h, lineIndex, copticLine) {
  const own = (h.copticEnglishOverride || "").split("\n")[lineIndex];
  const auto = globalThis.CopticEnglish ? globalThis.CopticEnglish.line(copticLine) : [];
  if (!own || !own.trim()) return auto;
  const mine = own.trim().split(/\s+/u);
  return words(copticLine).map((_, index) => mine[index] ?? auto[index] ?? "");
}
let openingViewPending = false;
let activePlaybackKind = null;
let aligning = false;
let alignmentScope = null;
let alignmentKey = null;
let alignmentCursor = 0;
let lastAlignmentTarget = "";
let clipEnd = null;
let repeatSelection = null;
let repeatLoop = null;
let repeatHymnId = null;
let repeatAlignment = null;
let repeatAlignmentLoop = null;
let alignmentBounds = null;
let sectionSelection = null;
let repeatPass = null;
let readerScale = 1;
let routeSequence = 0;
let canEdit = false;
let editingSeasonIcons = false, seasonIconTarget = null, seasonIconBusy = false;
let editingLibrary = false;
let librarySaving = false;
let allProjects = [];
let completedProjects = new Set();
let autosaveTimer = null;
let savePromise = null;
const seasonCache = new Map();
const seasonAssetCache = new Map();
const chosenAudio = new Map();
function loadSeasonAsset(id) {
  if (!seasonAssetCache.has(id)) {
    seasonAssetCache.set(id, fetch("./catalog/" + id + ".json").then(response => {
      if (!response.ok) throw new Error("Catalog unavailable");
      return response.json();
    }).catch(error => { seasonAssetCache.delete(id); throw error; }));
  }
  return seasonAssetCache.get(id);
}
// Every season with its edited title; deleted seasons are left out unless asked for.
function allSeasons({ deleted = false } = {}) {
  const seen = new Set(), names = customLibrary.seasonNames || {}, gone = customLibrary.seasonDeleted || {};
  return [...seasonIndex, ...(customLibrary.seasons || [])].filter(season => {
    if (seen.has(season.id) || (!deleted && gone[season.id])) return false;
    seen.add(season.id);
    return true;
  }).map(season => names[season.id] ? { ...season, name: names[season.id], originalName: season.name } : season);
}
const originalSeasonName = id => [...seasonIndex, ...(customLibrary.seasons || [])].find(season => season.id === id)?.name || id;
function customCategoriesForSeason(seasonId) { return (customLibrary.categories || []).filter(category => category.season === seasonId); }
function customHymnsForSeason(seasonId) { return (customLibrary.hymns || []).filter(hymn => hymn.season === seasonId); }
function applyCustomProject(hymn) {
  const project = hymn.project;
  if (!project) return hymn;
  return { ...hymn, textOverride: project.textContent || "", copticTextOverride: project.copticText || "", arabicTextOverride: project.arabicText || "", copticEnglishOverride: project.copticEnglishText || "", notationHtml: project.notationHtml || "", recordingUrl: project.recordingUrl || "", englishRecordingUrl: project.englishRecordingUrl || "", copticRecordingUrl: project.copticRecordingUrl || "", timings: project.timings || [], copticTimings: project.copticTimings || [], hazzatTimings: project.hazzatTimings || [], hazzatLineTimings: project.hazzatLineTimings || [], hazzatNoteTimings: project.hazzatNoteTimings || [], repeatSections: project.repeatSections || [], recordingClips: project.recordingClips || {}, hazzatPages: project.hazzatPages || [], projectStatus: project.status };
}
function shortSlug(value) {
  return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 70) || "recording";
}
function shortHash(value) {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}
function extraRecordings(seasonId) {
  const linked = new Set(Object.entries(audioMatches).filter(([id]) => id.startsWith(seasonId + "/")).map(([, track]) => track.url));
  const seen = new Set();
  return (recordingsBySeason[seasonId] || []).filter(track => {
    if (!track.url || linked.has(track.url) || seen.has(track.url)) return false;
    seen.add(track.url);
    return true;
  });
}

function stamp(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}
function words(text) { return (text || "").trim().split(/\s+/u).filter(Boolean); }
function decodeCatalogText(value) {
  const field = document.createElement("textarea");
  field.innerHTML = String(value || "").replace(/<br\s*\/?\s*>/giu, " ").replaceAll("<", "&lt;");
  return field.value.trim();
}
function catalogText(h, language) {
  const variation = h.formats?.["1"]?.[0];
  return (variation?.content?.paragraphs || [])
    .map(paragraph => decodeCatalogText((paragraph.columns || []).find(column => column.language?.toLowerCase() === language)?.content || ""))
    .join("\n");
}
function allHymns() {
  return seasonServices.flatMap(service => service.hymns);
}
function current() { return allHymns().find(h => h.id === selectedId) || null; }
function hymnText(h) {
  if (h.textOverride) return h.textOverride;
  if (h.text) return h.text;
  return catalogText(h, "english");
}
function hymnCopticText(h) {
  return h.copticTextOverride || catalogText(h, "coptic");
}
function openingView(hasHazzat, copticText, englishText) {
  if (hasHazzat) return { view: "hazzat", textLanguage: null };
  if ((copticText || "").trim()) return { view: "words", textLanguage: "coptic" };
  if ((englishText || "").trim()) return { view: "words", textLanguage: "english" };
  return { view: "recording", textLanguage: null };
}
function hazzatHtml(h) {
  if (h.notationHtml) return h.notationHtml;
  if (h.hazzat) return null;
  const variation = h.formats?.["2"]?.[0] || h.formats?.["3"]?.[0];
  return variation?.content?.copticHazzat || variation?.content?.englishHazzat || "";
}
function notationForEditor(html) {
  if (!html) return "";
  if (/<(?!br\s*\/?\s*>)[a-z][^>]*>/iu.test(html)) return html;
  const source = new DOMParser().parseFromString("<div>" + html + "</div>", "text/html").body.firstElementChild;
  return source.innerHTML.replace(/<br\s*\/?\s*>/giu, "\n").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&");
}
function notationFromEditor(value) {
  if (/<\/?(?:span|div|b|i|br)\b/iu.test(value)) return value;
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r?\n/gu, "<br>");
}
function audioFor(h, kind = "hazzat") {
  if (kind === "english") return h.englishRecordingUrl || "";
  if (kind === "coptic") return h.copticRecordingUrl || "";
  return h.recordingUrl || chosenAudio.get(h.id)?.url || audioMatches[h.id]?.url || "";
}
function visiblePlayerKind(h) {
  const preferred = view === "words" ? textLanguage : "hazzat";
  return audioFor(h, preferred) ? preferred : Object.keys(players).find(kind => audioFor(h, kind)) || preferred;
}
function recordingRange(h, kind, duration = players[kind]?.duration) {
  const clip = h?.recordingClips?.[kind];
  const total = Number.isFinite(duration) ? duration : Number.isFinite(clip?.end) ? clip.end : 0;
  const start = clip ? Math.max(0, Math.min(clip.start, total)) : 0;
  const end = clip ? Math.max(start, Math.min(clip.end, total)) : total;
  return { start, end };
}
function parseClipTime(value) {
  const text = String(value || "").trim();
  if (!text) return NaN;
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Number(text);
  const parts = text.split(":");
  if (parts.length !== 2 || !/^\d+$/u.test(parts[0]) || !/^\d{1,2}(?:\.\d+)?$/u.test(parts[1]) || Number(parts[1]) >= 60) return NaN;
  return Number(parts[0]) * 60 + Number(parts[1]);
}
function clipTimeText(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const remainder = Number((seconds % 60).toFixed(2));
  const tail = Number.isInteger(remainder) ? String(remainder).padStart(2, "0") : remainder.toFixed(2).replace(/0$/u, "").padStart(4, "0");
  return Math.floor(seconds / 60) + ":" + tail;
}
function renderClipControls(h) {
  for (const kind of Object.keys(players)) {
    const range = h?.recordingClips?.[kind];
    const start = $("clipStart" + kind[0].toUpperCase() + kind.slice(1));
    const end = $("clipEnd" + kind[0].toUpperCase() + kind.slice(1));
    if (!start || !end) continue;
    start.value = range ? clipTimeText(range.start) : "0:00";
    end.value = range ? clipTimeText(range.end) : "";
    end.placeholder = Number.isFinite(players[kind].duration) ? stamp(players[kind].duration) : "full length";
    const active = Boolean(range);
    $("clearClip" + kind[0].toUpperCase() + kind.slice(1)).hidden = !active;
  }
}
function setHelp(message, kind = "hazzat") { playerElement(kind, "AudioHelp").textContent = message; }
function updateRepeatControl(kind) {
  const button = playerElement(kind, "RepeatBtn");
  if (!button) return;
  const state = repeatHymnId === current()?.id ? repeatSelection : null;
  const loop = repeatHymnId === current()?.id ? repeatLoop : null;
  button.textContent = loop ? "Clear repeat" : state?.stage === "end" ? "Choose end" : state?.stage === "start" ? "Choose start" : "↻ Repeat part";
  button.setAttribute("aria-pressed", String(Boolean(loop)));
  button.setAttribute("aria-label", loop ? "Clear repeated section" : "Repeat a selected section");
  button.classList.toggle("is-active", Boolean(loop || state));
  button.disabled = repeatAlignmentLoop?.hymnId === current()?.id;
}
function resetRepeat() {
  sectionSelection = null;
  repeatPass = null;
  repeatSelection = null;
  repeatLoop = null;
  repeatHymnId = null;
  repeatAlignment = null;
  repeatAlignmentLoop = null;
  alignmentBounds = null;
  for (const kind of Object.keys(players)) updateRepeatControl(kind);
  updateRepeatAlignmentControl();
  highlightRepeatRange();
}
function updateRepeatAlignmentControl() {
  const button = $("repeatAlignmentBtn");
  if (!button) return;
  const isLooping = repeatAlignmentLoop?.hymnId === current()?.id;
  const isSelecting = repeatAlignment?.hymnId === current()?.id;
  button.textContent = isLooping ? "Stop repeat alignment" : isSelecting ? repeatAlignment.stage === "end" ? "Choose end part" : "Choose start part" : "↻ Repeat alignment";
  button.setAttribute("aria-pressed", String(Boolean(isLooping || isSelecting)));
  button.classList.toggle("is-active", Boolean(isLooping || isSelecting));
  button.disabled = view === "recording" || !current();
  for (const kind of Object.keys(players)) updateRepeatControl(kind);
}
function setRepeatAlignmentPoint(element, event) {
  const state = repeatAlignment;
  const h = current();
  if (!state || !h || state.hymnId !== h.id || !workspace.classList.contains("editing")) return false;
  if (state.kind === "hazzat" && state.stage === "start") state.key = element.closest(".hazza-mark") ? "hazzatTimings" : "hazzatLineTimings";
  const targetClass = state.key === "hazzatLineTimings" ? ".hazzat-stack" : state.key === "hazzatTimings" ? ".hazza-mark" : ".word";
  const target = element.closest(targetClass);
  if (!target) return false;
  const index = Number(target.dataset.position);
  const time = h[state.key]?.[index];
  if (!Number.isInteger(index)) {
    $("repeatAlignmentHelp").textContent = "Choose a word, Hazzat passage, or stack.";
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (state.stage === "start") {
    const precedingTime = (h[state.key] || []).slice(0, index).reverse().find(Number.isFinite);
    const startTime = Number.isFinite(time) ? time : Number.isFinite(precedingTime) ? precedingTime : recordingRange(h, state.kind).start;
    repeatAlignment = { ...state, startIndex: index, startTime, stage: "end" };
    highlightRepeatRange();
    $("repeatAlignmentHelp").textContent = "Start selected. Tap the last part to include. An untimed start plays from the previous timed part, or the recording start.";
    updateRepeatAlignmentControl();
    return true;
  }
  if (index < state.startIndex) {
    $("repeatAlignmentHelp").textContent = "Choose an end part at or after the start.";
    return true;
  }
  const range = recordingRange(h, state.kind);
  if (!Number.isFinite(players[state.kind].duration) && !h.recordingClips?.[state.kind]) range.end = Infinity;
  let endTime = (h[state.key] || []).slice(index + 1).find(value => Number.isFinite(value) && value > state.startTime + 0.02);
  if (!Number.isFinite(endTime)) endTime = range.end;
  const loopStart = Math.max(range.start, state.startTime);
  endTime = Math.min(range.end, endTime);
  if (!Number.isFinite(endTime) || endTime <= loopStart + 0.2) {
    $("repeatAlignmentHelp").textContent = "Wait for the recording to finish loading, then choose the end part again.";
    return true;
  }
  h[state.key] ||= [];
  for (let position = state.startIndex; position <= index; position++) h[state.key][position] = null;
  alignmentBounds = { key: state.key, start: state.startIndex, end: index };
  repeatAlignmentLoop = { hymnId: h.id, kind: state.kind, key: state.key, startIndex: state.startIndex, endIndex: index, start: loopStart, end: endTime };
  repeatAlignment = null;
  repeatLoop = null;
  repeatSelection = null;
  repeatHymnId = null;
  aligning = true;
  alignmentScope = state.kind === "hazzat" ? "hazzat" : state.kind;
  alignmentKey = state.key;
  alignmentCursor = state.startIndex;
  lastAlignmentTarget = "";
  showPlayer(state.kind);
  markUnsaved();
  renderReader();
  focusAlignmentTarget();
  playAtTime(state.kind, repeatAlignmentLoop.start, "Playback could not start. Press Play to begin the repeat.");
  $("repeatAlignmentHelp").textContent = "Looping this part. Its existing timings were cleared; tap the selected parts as they sing to mark new times. The rest of the hymn stays untouched.";
  updateRepeatAlignmentControl();
  setHelp("This recording part repeats while you redo its selected timings.", state.kind);
  return true;
}
function playbackLoop(kind) {
  if (repeatAlignmentLoop?.kind === kind && repeatAlignmentLoop.hymnId === current()?.id) return repeatAlignmentLoop;
  if (repeatLoop?.kind === kind && repeatHymnId === current()?.id) return repeatLoop;
  return null;
}
function stopRepeatAlignment() {
  repeatPass = null;
  if (repeatAlignmentLoop) players[repeatAlignmentLoop.kind]?.pause();
  repeatAlignment = null;
  repeatAlignmentLoop = null;
  alignmentBounds = null;
  aligning = false;
  updateRepeatAlignmentControl();
}
function playAtTime(kind, target, failureMessage = "Playback could not start.") {
  const player = players[kind];
  primeOutputLatency();
  const seekAndPlay = () => {
    const range = recordingRange(current(), kind);
    player.currentTime = Math.max(range.start, Math.min(target, range.end || target));
    player.play().catch(() => setHelp(failureMessage, kind));
  };
  if (player.readyState === 0) {
    player.addEventListener("loadedmetadata", seekAndPlay, { once: true });
    player.load();
    return;
  }
  seekAndPlay();
}
$("readerContent").addEventListener("click", event => {
  if (!(event.target instanceof Element)) return;
  if (selectSectionPoint(event.target, event)) return;
  if (setRepeatAlignmentPoint(event.target, event)) return;
  selectListenPoint(event.target, event);
}, true);
function chooseRepeatPoint(start, kind) {
  if (!repeatSelection || repeatSelection.kind !== kind || repeatHymnId !== current()?.id || !Number.isFinite(start)) return false;
  const range = recordingRange(current(), kind);
  const point = Math.max(range.start, Math.min(start, range.end));
  if (repeatSelection.stage === "start") {
    repeatSelection = { kind, start: point, stage: "end" };
    updateRepeatControl(kind);
    setHelp("Repeat starts at " + stamp(point) + ". Tap a later timed word or Hazzat part to set the end.", kind);
    return true;
  }
  if (point <= repeatSelection.start + 0.2) {
    setHelp("Choose a later timed part to finish the repeat.", kind);
    return true;
  }
  repeatLoop = { kind, start: repeatSelection.start, end: point };
  repeatSelection = null;
  updateRepeatControl(kind);
  setHelp("Repeating " + stamp(repeatLoop.start) + " to " + stamp(repeatLoop.end) + ". Press Play to listen.", kind);
  return true;
}
function setPlayerSource(h, kind) {
  const player = players[kind];
  if (activePlaybackKind === kind) activePlaybackKind = null;
  const url = h ? audioFor(h, kind) : "";
  player.pause();
  if (url) player.src = url;
  else player.removeAttribute("src");
  playerElement(kind, "CurrentTime").textContent = "0:00";
  playerElement(kind, "Duration").textContent = "0:00";
  playerElement(kind, "Seek").value = "0";
  syncSeekProgress(playerElement(kind, "Seek"));
  playerElement(kind, "PlayBtn").textContent = "▶";
  const track = kind === "hazzat" && h && (h.trackMeta || chosenAudio.get(h.id) || audioMatches[h.id]);
  playerElement(kind, "AudioName").textContent = !url ? "Recording" : url.startsWith("/api/media/") ? "Uploaded recording" : track?.url === url ? "Ibrahim Ayad · " + track.title : "Saved recording";
  playerElement(kind, "PlayBtn").disabled = !url;
  if (repeatLoop?.kind === kind || repeatSelection?.kind === kind) resetRepeat();
  updateRepeatControl(kind);
  renderClipControls(h);
  setHelp(url ? "Play this section’s recording, then tap a timed part." : "No recording is attached to this hymn section yet.", kind);
}
function lastTimedIndex(values, time) {
  if (!Array.isArray(values) || !Number.isFinite(time)) return -1;
  let index = -1;
  let latest = -Infinity;
  values.forEach((start, position) => {
    if (Number.isFinite(start) && start <= time + 0.03 && start >= latest) {
      latest = start;
      index = position;
    }
  });
  return index;
}
// Marks between two timed marks with no time of their own (e.g. split from a word timed as one)
// get a time spread between their neighbours by mark length, so playback never jumps over them.
// Display only: nothing here is saved.
function fillTimingGaps(values, sizes = []) {
  if (!Array.isArray(values)) return values;
  const out = values.slice();
  let last = -1;
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) continue;
    if (last >= 0 && i - last > 1 && out[i] > out[last]) {
      const weight = k => Math.max(1, Number(sizes[k]) || 1);
      let total = 0;
      for (let k = last; k < i; k++) total += weight(k);
      let sum = weight(last);
      for (let k = last + 1; k < i; k++) { out[k] = Math.round((out[last] + (out[i] - out[last]) * sum / total) * 100) / 100; sum += weight(k); }
    }
    last = i;
  }
  return out;
}
function hazzatPlaybackTimings(h, time) {
  const values = playbackTimings(h, "hazzatTimings", time);
  return aligning ? values : fillTimingGaps(values, h.hazzatMarkSizes);
}
// The lines each Hazzat letter draws, read from fonts/hazzat.ttf: [advance, [[x0, x1, level], ...]] in font
// units (2048 per em; level 0 is the bottom line, each level 300 units higher). Each line is a little longer
// than its letter, so lines at one level in neighbouring letters join: zz or the bottom of zqw is ONE note.
const HAZZAT_GLYPHS = {"z":[1062,[[10,1153,0]]],"x":[1062,[[10,1153,0],[210,1353,1]]],".":[1200],"c":[1062,[[10,1153,0],[410,1553,2],[210,1353,1]]],"d":[1004,[[284,1485,2]]],"s":[1004,[[84,1285,1]]],"b":[1062,[[10,1211,0],[810,2011,4],[610,1811,3],[410,1611,2],[209,1410,1]]],"n":[1062,[[10,1211,0],[1010,2211,5],[810,2011,4],[610,1811,3],[410,1611,2],[210,1411,1]]],"w":[500,[[10,612,0],[210,812,1]]],"&":[1140],"p":[1139],";":[569],"v":[1062,[[10,1153,0],[610,1753,3],[410,1553,2],[210,1353,1]]],"e":[500,[[10,612,0],[210,812,1],[408,1010,2]]],"+":[700],"q":[500,[[10,612,0]]],"-":[812],"a":[1542],"f":[1004,[[484,1685,3]]],"A":[0],"r":[500,[[10,612,0],[610,1212,3],[410,1012,2],[210,812,1]]],")":[682],"2":[1139],"(":[682],"g":[1004,[[684,1885,4]]],"S":[0],"\\":[569],"h":[1004,[[884,2085,5]]],"y":[500,[[10,612,0],[1008,1610,5],[810,1412,4],[610,1212,3],[410,1012,2],[210,812,1]]],"t":[500,[[10,612,0],[810,1412,4],[610,1212,3],[410,1012,2],[210,812,1]]],"[":[682],"]":[682],"4":[1139],"3":[1139],"!":[1158],"m":[1062,[[10,1211,0],[1010,2211,5],[810,2011,4],[610,1811,3],[410,1611,2],[210,1411,1],[1210,2411,6]]],"6":[1139],"D":[0],",":[1200],"`":[682],"u":[500,[[10,612,0],[210,812,1],[410,1012,2],[610,1212,3],[810,1412,4],[1010,1612,5],[1210,1812,6]]],"Z":[1004,[[1084,2285,6]]],"X":[1004,[[884,2085,5],[1084,2285,6]]],"C":[1004,[[684,1885,4],[884,2085,5],[1084,2285,6]]],"V":[1004,[[484,1685,3],[684,1885,4],[884,2085,5],[1084,2285,6]]],"B":[1004,[[284,1485,2],[484,1685,3],[684,1885,4],[884,2085,5],[1084,2285,6]]],"N":[1004,[[84,1285,1],[284,1485,2],[484,1685,3],[684,1885,4],[884,2085,5],[1084,2285,6]]]};
const HAZZAT_EM = 2048, HAZZAT_ASCENT = 1854;
// How Hazzat reads (copticcantor.com/how-to-read): each line is one note, held for its length; a stack is
// sung bottom to top (height is order, not pitch). ~ is a vibrating note one full note long, and ~~ is two
// notes: it has no advance and is drawn left of the cursor, so it is placed by its own offset. Arrows are
// directions, not notes, and take no time. The up (+) and down (-) arrows mean the notes climb or fall as
// the stack goes on, so they stay lit from the note they lead into until the next arrow or the end of the
// mark; the wavy arrow (a) is a quick move on, lit with the note it leads into (the last note when nothing
// follows). The notes drawn over an underline (j) or forward arrow (J) are sung fast: together they take
// the time of one full note, and the underline is lit while they are sung (the whole mark if none are).
const HAZZAT_TILDES = { A: -900, S: -700, D: -500, F: -300, G: -100 }, HAZZAT_NOTE = 1143;
const HAZZAT_DIRECTIONS = "+-a", HAZZAT_SLOPES = "+-", HAZZAT_HOLDS = "jJ";
// where the underline of j and J runs, from the cursor, in font units (read from fonts/hazzat.ttf)
const HAZZAT_UNDERLINES = { j: [-1400, 696], J: [-1400, 899] };
// The notes of a mark, left to right: its continuous lines and its ~ (with the character and cursor
// position to draw it), plus the direction symbols with the note each lights with (-1: the whole mark) and,
// for an up or down arrow, the last note it stays lit for.
function hazzatNotes(token) {
  const pieces = [], tildes = [], chars = [];
  let x = 0;
  for (const ch of token) {
    const [advance = 1062, lines = []] = HAZZAT_GLYPHS[ch] || [];
    const own = [];
    if (ch in HAZZAT_TILDES) {
      const x0 = x + HAZZAT_TILDES[ch];
      own.push({ x0, x1: x0 + HAZZAT_NOTE, ch, at: x });
      tildes.push(own[0]);
    } else for (const [x0, x1, level] of lines) { const piece = { x0: x + x0, x1: x + x1, level }; own.push(piece); pieces.push(piece); }
    chars.push({ ch, at: x, own });
    x += advance;
  }
  // only lines join; a ~ is collected apart so it never breaks the joining of the lines around it
  pieces.sort((a, b) => a.level - b.level || a.x0 - b.x0);
  const lineRuns = [];
  for (const piece of pieces) {
    const last = lineRuns.at(-1);
    if (last && last.level === piece.level && piece.x0 <= last.x1 + 60) last.x1 = Math.max(last.x1, piece.x1);
    else lineRuns.push({ x0: piece.x0, x1: piece.x1, level: piece.level });
    piece.run = lineRuns.at(-1);
  }
  const runs = [...lineRuns, ...tildes].sort((a, b) => a.x0 - b.x0 || (a.level ?? 7) - (b.level ?? 7));
  const noteOf = piece => runs.indexOf(piece.run || piece);
  const symbols = [];
  chars.forEach(({ ch, at }, i) => {
    if (ch in HAZZAT_TILDES) symbols.push({ ch, at, note: noteOf(chars[i].own[0]) });
    else if (HAZZAT_HOLDS.includes(ch)) symbols.push({ ch, at, note: -1 });
    else if (HAZZAT_DIRECTIONS.includes(ch)) {
      // the next character that draws a note leads: its first note in reading order
      const next = chars.slice(i + 1).find(c => c.own.length)?.own.slice().sort((a, b) => a.x0 - b.x0 || (a.level ?? 7) - (b.level ?? 7))[0];
      symbols.push({ ch, at, note: next ? noteOf(next) : runs.length - 1 });
    }
  });
  symbols.forEach((symbol, i) => {
    if (!HAZZAT_SLOPES.includes(symbol.ch)) return;
    const next = symbols.slice(i + 1).find(other => HAZZAT_DIRECTIONS.includes(other.ch) && other.note > symbol.note);
    symbol.last = (next ? next.note : runs.length) - 1;
  });
  // the notes over an underline (at least half of each over it) are its fast part, and it lights with them
  chars.forEach(({ ch, at }, i) => {
    if (!(ch in HAZZAT_UNDERLINES)) return;
    const [u0, u1] = HAZZAT_UNDERLINES[ch].map(offset => at + offset);
    const under = [];
    runs.forEach((run, note) => {
      if (run.fast === undefined && Math.min(run.x1, u1) - Math.max(run.x0, u0) >= (run.x1 - run.x0) / 2) { run.fast = i; under.push(note); }
    });
    const symbol = symbols.find(other => other.ch === ch && other.at === at);
    if (symbol && under.length) Object.assign(symbol, { note: under[0], last: under.at(-1) });
  });
  return { runs, symbols };
}
function hazzatRuns(token) {
  return hazzatNotes(token).runs;
}
// A mark lights note by note when it has a line or more than one note (~~ is two notes, sung in turn);
// a symbol on its own lights whole.
function hazzatLightsByNote(runs) {
  return Array.isArray(runs) && (runs.length > 1 || runs.some(run => !run.ch));
}
function hazzatSymbolLit(symbol, note) {
  return symbol.note < 0 || (note >= symbol.note && note <= (symbol.last ?? symbol.note));
}
// Which line of the lit mark is being sung. Timings are per mark, so the mark's time (up to the next
// mark, capped so a breath does not stretch it) is shared among its lines in reading order, each line
// getting time in proportion to its own length: a long held line stays lit for most of the mark and
// every short step still gets its turn (never a flash).
// How long each note of a mark is held, in font units: its length, except that the notes of an underlined
// (fast) part share one full note between them.
function hazzatNoteLengths(runs) {
  const lengths = runs.map(r => r.x1 - r.x0), fast = new Map();
  runs.forEach((r, i) => { if (r.fast !== undefined) fast.set(r.fast, (fast.get(r.fast) || 0) + lengths[i]); });
  return lengths.map((l, i) => runs[i].fast === undefined ? l : l * Math.min(1, HAZZAT_NOTE / fast.get(runs[i].fast)));
}
// Where each note after the first starts, as a share of the mark (0 to 1). By default the shares follow
// the notes' lengths. Saved note times (one share or null per note after the first, as in the hymn's
// hazzatNoteTimings) take their place; a note left untimed is placed between its timed neighbours by
// length. A list that doesn't match the mark (its notation changed) or doesn't rise is ignored.
function hazzatNoteBounds(runs, shares) {
  const lengths = hazzatNoteLengths(runs), total = lengths.reduce((sum, l) => sum + l, 0) || 1;
  const cum = [0];
  lengths.forEach(l => cum.push(cum[cum.length - 1] + l / total));
  cum[runs.length] = 1;
  const anchors = new Map([[0, 0], [runs.length, 1]]);
  if (Array.isArray(shares) && shares.length === runs.length - 1) {
    let last = 0, ok = true;
    shares.forEach((share, k) => {
      if (share == null) return;
      if (!Number.isFinite(share) || share <= last || share >= 1) ok = false;
      else { last = share; anchors.set(k + 1, share); }
    });
    if (!ok) anchors.clear(), anchors.set(0, 0), anchors.set(runs.length, 1);
  }
  const bounds = [];
  for (let j = 1; j < runs.length; j++) {
    if (anchors.has(j)) { bounds.push(anchors.get(j)); continue; }
    let p = j - 1, q = j + 1;
    while (!anchors.has(p)) p--;
    while (!anchors.has(q)) q++;
    const span = cum[q] - cum[p];
    bounds.push(anchors.get(p) + (span > 0 ? (cum[j] - cum[p]) / span : 0) * (anchors.get(q) - anchors.get(p)));
  }
  return bounds;
}
// Whether a mark's saved note times fit it (one per note after the first, rising inside 0 to 1, one at least).
function hazzatSharesFit(runs, shares) {
  if (!Array.isArray(runs) || !Array.isArray(shares) || shares.length !== runs.length - 1) return false;
  let last = 0, any = false;
  for (const share of shares) {
    if (share == null) continue;
    if (!Number.isFinite(share) || share <= last || share >= 1) return false;
    last = share; any = true;
  }
  return any;
}
// When the follow-along shows a mark: from its time to the next mark's. By length, no longer than its
// notes take; a mark with note times (timed) runs to the next mark, so a note held late can be placed.
function hazzatMarkSpan(runs, filled, passage, timed = false) {
  const total = hazzatNoteLengths(runs).reduce((sum, l) => sum + l, 0);
  const start = filled[passage], held = start + total / 1100 * 0.6;
  for (let i = passage + 1; i < filled.length; i++) {
    if (Number.isFinite(filled[i]) && filled[i] > start) return { start, end: timed ? filled[i] : Math.min(held, filled[i]) };
  }
  return { start, end: held };
}
function hazzatNoteIndex(runs, filled, passage, time, shares) {
  if (!Array.isArray(runs) || runs.length < 2) return 0;
  const { start, end } = hazzatMarkSpan(runs, filled, passage, hazzatSharesFit(runs, shares));
  const reached = Math.max(0, (time - start) / (end - start));
  const bounds = hazzatNoteBounds(runs, shares);
  for (let i = 0; i < bounds.length; i++) if (reached < bounds[i]) return i;
  return runs.length - 1;
}
// Light one line of a mark: Hazzat lines are plain bars in the font, so a gold bar is laid exactly
// over the line (a little thicker, with a glow) by the glyphs' ::after.
function inkHazzatRun(glyphs, run) {
  const size = parseFloat(getComputedStyle(glyphs).fontSize) || 18, px = v => v / HAZZAT_EM * size;
  const bottom = -100 + run.level * 300, top = bottom + 139;
  glyphs.style.setProperty("--ink-x", px(run.x0) + "px");
  glyphs.style.setProperty("--ink-y", px(HAZZAT_ASCENT - top) + "px");
  glyphs.style.setProperty("--ink-w", px(run.x1 - run.x0) + "px");
  glyphs.style.setProperty("--ink-h", px(top - bottom) + "px");
  glyphs.classList.add("karaoke-ink");
}
// Light ~ and direction symbols: the same character in the Hazzat font, gold, laid exactly over the
// original from its cursor position (these glyphs draw left of it, so their visible edge is no guide).
function inkHazzatSymbols(glyphs, symbols) {
  const size = parseFloat(getComputedStyle(glyphs).fontSize) || 18;
  for (const { ch, at } of symbols) {
    const ink = document.createElement("span");
    ink.className = "hazzat-ink-glyph";
    ink.setAttribute("aria-hidden", "true");
    ink.textContent = ch;
    ink.style.left = at / HAZZAT_EM * size + "px";
    glyphs.append(ink);
  }
}
function karaokePosition() {
  const h = current();
  if (!h || (view !== "words" && view !== "hazzat")) return "";
  const kind = view === "hazzat" ? "hazzat" : textLanguage;
  if (activePlaybackKind !== kind) return "";
  const time = heardTime(players[kind]);
  const keys = kind === "hazzat" ? ["hazzatTimings", "hazzatLineTimings"] : [kind === "coptic" ? "copticTimings" : "timings"];
  if (kind === "hazzat") {
    const filled = hazzatPlaybackTimings(h, time), passage = lastTimedIndex(filled, time);
    const note = passage < 0 ? 0 : hazzatNoteIndex(h.hazzatNoteRuns?.[passage], filled, passage, time, h.hazzatNoteTimings?.[passage]);
    return "hazzat:" + passage + "." + note + ":" + lastTimedIndex(playbackTimings(h, "hazzatLineTimings", time), time);
  }
  return kind + ":" + keys.map(key => lastTimedIndex(playbackTimings(h, key, time), time)).join(":");
}
// Called every animation frame while playing (onlyIfMoved) and on player events.
function updateKaraoke(onlyIfMoved = false) {
  if (onlyIfMoved === true) { // event listeners pass an Event here; those always redraw
    const position = karaokePosition();
    if (position === karaokeShown) return;
    karaokeShown = position;
  } else karaokeShown = karaokePosition();
  highlightRepeatRange();
  const content = $("readerContent");
  for (const ink of content.querySelectorAll(".hazzat-ink-glyph")) ink.remove();
  for (const element of content.querySelectorAll(".karaoke-active, .karaoke-line-active, .karaoke-mark-active, .karaoke-ink")) {
    element.classList.remove("karaoke-active", "karaoke-line-active", "karaoke-mark-active", "karaoke-ink");
    element.removeAttribute("aria-current");
  }
  const h = current();
  if (view !== "words" && view !== "hazzat") return;
  const kind = view === "hazzat" ? "hazzat" : textLanguage;
  if (!h || activePlaybackKind !== kind) return;
  const time = heardTime(players[kind]);
  const badge = $("repeatProgress");
  const sections = (h.repeatSections || []).filter(s => kind === "hazzat" ? s.key.startsWith("hazzat") : s.key === (kind === "coptic" ? "copticTimings" : "timings"));
  badge.hidden = !workspace.classList.contains("editing") || !sections.length;
  if (sections.length) { const section = sections[0]; const start = h[section.key]?.[section.startIndex]; const end = h[section.key]?.[section.endIndex + 1] ?? recordingRange(h, kind).end; badge.textContent = "Sing " + (section.passes.length + 1) + " times" + (Number.isFinite(start) && time >= start && time < end ? " · 1 of " + (section.passes.length + 1) : ""); }
  if (kind === "hazzat") {
    const filled = hazzatPlaybackTimings(h, time);
    const passage = lastTimedIndex(filled, time);
    const stack = lastTimedIndex(playbackTimings(h, "hazzatLineTimings", time), time);
    const mark = passage < 0 ? null : content.querySelector('.hazza-mark[data-position="' + passage + '"]');
    // the line being sung lights up, not its whole stack
    const box = mark?.closest(".hazzat-line") || mark?.closest(".hazzat-stack") || (stack < 0 ? null : content.querySelector('.hazzat-stack[data-position="' + stack + '"]'));
    if (box) box.classList.add("karaoke-line-active");
    if (mark) {
      mark.setAttribute("aria-current", "true");
      // light the single dash being sung (the whole mark while editors mark timings)
      const glyphs = mark.querySelector(".HazzatFont, .HazzatVFont");
      const runs = h.hazzatNoteRuns?.[passage];
      if (aligning) mark.classList.add("karaoke-active");
      else {
        mark.classList.add("karaoke-mark-active");
        // the one note being sung turns gold, with the symbols that go with it; a mark with no notes (a dot),
        // a symbol on its own or vertical Hazzat turns gold whole
        if (glyphs && hazzatLightsByNote(runs)) {
          const note = hazzatNoteIndex(runs, filled, passage, time, h.hazzatNoteTimings?.[passage]);
          if (!runs[note].ch) inkHazzatRun(glyphs, runs[note]);
          inkHazzatSymbols(glyphs, (h.hazzatNoteSymbols?.[passage] || []).filter(symbol => hazzatSymbolLit(symbol, note)));
        } else glyphs?.classList.add("karaoke-active");
      }
      // the syllable being sung on this mark
      for (const letter of content.querySelectorAll(".hazza-letter")) {
        if (passage >= Number(letter.dataset.firstMark) && passage <= Number(letter.dataset.lastMark)) letter.classList.add("karaoke-active");
      }
    }
  } else {
    const key = kind === "coptic" ? "copticTimings" : "timings";
    const index = lastTimedIndex(playbackTimings(h, key, time), time);
    const mark = index < 0 ? null : content.querySelector('.word[data-position="' + index + '"]');
    if (mark) {
      mark.classList.add("karaoke-active");
      mark.setAttribute("aria-current", "true");
      mark.closest(".word-row")?.classList.add("karaoke-line-active");
    }
  }
}
function alignmentCount(h, key) {
  if (key === "timings") return words(hymnText(h)).length;
  if (key === "copticTimings") return words(hymnCopticText(h)).length;
  if (key === "hazzatTimings") return h.hazzatGroupCount || 0;
  return h.hazzatLineCount || 0;
}
function refreshAlignmentTarget() {
  const content = $("readerContent");
  for (const element of content.querySelectorAll(".next-to-mark")) element.classList.remove("next-to-mark");
  const h = current();
  if (!aligning || !h || view === "recording") return;
  const scope = view === "words" ? textLanguage : "hazzat";
  if (alignmentScope !== scope || !alignmentKey) {
    alignmentScope = scope;
    alignmentKey = view === "hazzat" ? "hazzatLineTimings" : textLanguage === "coptic" ? "copticTimings" : "timings";
    const count = alignmentCount(h, alignmentKey);
    const firstMissing = Array.from({ length: count }, (_, i) => i).find(i => !Number.isFinite(h[alignmentKey]?.[i]));
    alignmentCursor = firstMissing ?? 0;
  }
  const count = alignmentCount(h, alignmentKey);
  alignmentCursor = Math.min(alignmentCursor, count);
  if (alignmentBounds?.key === alignmentKey && alignmentCursor > alignmentBounds.end) {
    $("alignStatus").textContent += " · Selected repeat range marked";
    return;
  }
  if (repeatPass && alignmentCursor > alignmentBounds.end) { $("alignStatus").textContent += " · Repeat pass marked — finish aligning"; return; }
  if (alignmentCursor >= count) {
    $("alignStatus").textContent += " · All parts marked";
    return;
  }
  const selector = alignmentKey === "hazzatLineTimings" ? ".hazzat-stack" : alignmentKey === "hazzatTimings" ? ".hazza-mark" : ".word";
  const target = content.querySelector(selector + '[data-position="' + alignmentCursor + '"]');
  target?.classList.add("next-to-mark");
  const targetId = scope + ":" + alignmentKey + ":" + alignmentCursor;
  if (target && targetId !== lastAlignmentTarget) {
    lastAlignmentTarget = targetId;
    target.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  const label = alignmentKey === "hazzatLineTimings" ? "stack" : alignmentKey === "hazzatTimings" ? "passage" : "word";
  $("alignStatus").textContent += " · Selected " + label + " " + (alignmentCursor + 1) + " of " + count + " · ←/→ move · Space mark";
}
function focusAlignmentTarget() {
  $("readerContent").querySelector(".next-to-mark")?.focus({ preventScroll: true });
}

// Round slot at the top of each season card. A season with an `icon` image URL shows it;
// until then the slot holds the season's initial as a faded Coptic letter.
function seasonIconSlot(season) {
  const slot = document.createElement("span");
  slot.className = "season-icon";
  slot.setAttribute("aria-hidden", "true");
  if (season.icon) {
    slot.classList.add("has-image");
    const image = document.createElement("img");
    image.src = season.icon;
    image.alt = "";
    image.loading = "lazy";
    slot.append(image);
  } else {
    const glyph = document.createElement("span");
    glyph.className = "season-icon-letter";
    glyph.textContent = (season.name.match(/[A-Za-z]/u)?.[0] || "M").toUpperCase();
    slot.append(glyph);
  }
  return slot;
}
// Season settings (icons, locks, order) are edited on staging and saved as a draft. "Push to live site"
// copies the draft to mobilemoallem.com; the live site only shows the pushed copy.
// A season with no saved lock keeps the original default: Annual and Kiahk open, the rest locked.
const DEFAULT_PUBLIC_SEASONS = new Set(["annual", "kiahk"]);
let seasonLockBusy = false;
const seasonEditingAllowed = () => canEdit && customLibrary.seasonEditing === true;
function seasonIsPublic(seasonId) {
  const locked = customLibrary.seasonLocks?.[seasonId];
  return typeof locked === "boolean" ? !locked : DEFAULT_PUBLIC_SEASONS.has(seasonId);
}
// Saved order first; seasons not in it (new ones) follow, open seasons before locked ones.
function orderedSeasons(options) {
  const order = customLibrary.seasonOrder || [];
  const position = new Map(order.map((id, index) => [id, index]));
  const fallback = season => (seasonIsPublic(season.id) ? 0 : 1000) + (season.id === "annual" ? 0 : season.id === "kiahk" ? 1 : 2);
  return allSeasons(options).map((season, index) => ({ season, index })).sort((a, b) => {
    const pa = position.has(a.season.id) ? position.get(a.season.id) : 10000 + fallback(a.season);
    const pb = position.has(b.season.id) ? position.get(b.season.id) : 10000 + fallback(b.season);
    return pa - pb || a.index - b.index;
  }).map(item => item.season);
}
async function seasonRequest(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The change could not be saved. Try again.");
  return data;
}
async function seasonChange(message, work) {
  if (seasonLockBusy || seasonIconBusy || !seasonEditingAllowed()) return;
  const status = $("seasonIconStatus");
  seasonLockBusy = true;
  status.textContent = "Saving draft…";
  renderSeasons();
  try {
    await work();
    customLibrary.seasonDraftChanged = true;
    status.textContent = message;
  } catch (error) {
    status.textContent = error?.message || "The change could not be saved. Try again.";
  } finally {
    seasonLockBusy = false;
    renderSeasons();
  }
}
function saveSeasonLock(season, locked) {
  return seasonChange(locked ? season.name + " is locked in the draft." : season.name + " is unlocked in the draft.", async () => {
    const data = await seasonRequest("/api/library/season-lock", { seasonId: season.id, locked, name: season.name });
    customLibrary.seasonLocks = { ...(customLibrary.seasonLocks || {}), [season.id]: data.locked };
  });
}
// A deleted season while editing: greyed out, with Restore.
function deletedSeasonCard(season) {
  const card = document.createElement("div");
  card.className = "season-card season-card-editing season-card-deleted";
  card.dataset.deletedSeasonId = season.id;
  const icon = customLibrary.seasonIcons?.[season.id];
  const name = document.createElement("strong");
  name.textContent = season.name;
  const note = document.createElement("span");
  note.textContent = "Deleted";
  const restore = document.createElement("button");
  restore.type = "button";
  restore.className = "button button-gold";
  restore.textContent = "Restore";
  restore.setAttribute("aria-label", "Restore " + season.name);
  restore.disabled = seasonIconBusy || seasonLockBusy;
  restore.addEventListener("click", () => { void saveSeasonDeleted(season, false); });
  const actions = document.createElement("div");
  actions.className = "season-icon-actions";
  actions.append(restore);
  card.append(seasonIconSlot(icon ? { ...season, icon } : season), name, note, actions);
  return card;
}
async function saveSeasonDeleted(season, deleted) {
  await seasonChange(deleted ? season.name + " deleted in the draft." : season.name + " restored in the draft.", async () => {
    const data = await seasonRequest("/api/library/season-delete", { seasonId: season.id, deleted });
    const next = { ...(customLibrary.seasonDeleted || {}) };
    if (data.deleted) next[season.id] = true; else delete next[season.id];
    customLibrary.seasonDeleted = next;
  });
  if (!deleted) $("seasonNav").querySelector(`[data-season-id="${CSS.escape(season.id)}"] .season-drag-handle`)?.focus({ preventScroll: true });
}
// Rename in place: the title becomes a text box with Save and Cancel (and "Use original title" once renamed).
function editSeasonName(season, card, name) {
  if (seasonLockBusy || seasonIconBusy || card.querySelector(".season-name-form")) return;
  const original = originalSeasonName(season.id);
  const form = document.createElement("form");
  form.className = "season-name-form";
  const label = document.createElement("label");
  label.textContent = "Season title";
  const input = document.createElement("input");
  input.type = "text"; input.required = true; input.maxLength = 80; input.value = season.name;
  label.append(input);
  const save = document.createElement("button");
  save.type = "submit"; save.className = "button button-gold"; save.textContent = "Save";
  const cancel = document.createElement("button");
  cancel.type = "button"; cancel.className = "button button-outline"; cancel.textContent = "Cancel";
  const buttons = document.createElement("div");
  buttons.className = "season-name-buttons";
  buttons.append(cancel, save);
  if (season.name !== original) {
    const reset = document.createElement("button");
    reset.type = "button"; reset.className = "button button-outline"; reset.textContent = "Use original title";
    reset.title = original;
    reset.addEventListener("click", () => { void commit(null); });
    buttons.prepend(reset);
  }
  const close = () => { form.remove(); name.hidden = false; card.draggable = true; card.querySelector(".season-rename-button")?.focus(); };
  async function commit(value) {
    if (value !== null && value.trim() === season.name) { close(); return; }
    await seasonChange("Title saved in the draft.", async () => {
      const data = await seasonRequest("/api/library/season-name", { seasonId: season.id, name: value });
      const next = { ...(customLibrary.seasonNames || {}) };
      if (data.name && data.name !== original) next[season.id] = data.name; else delete next[season.id];
      customLibrary.seasonNames = next;
    });
    $("seasonNav").querySelector(`[data-season-id="${CSS.escape(season.id)}"] .season-drag-handle`)?.focus({ preventScroll: true });
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!input.value.trim()) { input.focus(); return; }
    void commit(input.value === original ? null : input.value);
  });
  cancel.addEventListener("click", close);
  input.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); close(); } });
  form.append(label, buttons);
  card.draggable = false;
  name.hidden = true;
  name.after(form);
  input.focus(); input.select();
}
// While dragging a card (mouse or touch), holding it near the top or bottom of the window scrolls the page,
// faster the closer it gets to the edge. Every draggable grid uses this (seasons, Cantor's Corner, hymns).
const dragEdgeScroll = (() => {
  let y = null, frame = 0;
  const EDGE = 90, MAX = 22;
  const step = () => {
    frame = 0;
    if (y === null) return;
    const zone = Math.min(EDGE, innerHeight / 4);
    const speed = y < zone ? -Math.ceil(MAX * (1 - Math.max(y, 0) / zone)) : y > innerHeight - zone ? Math.ceil(MAX * (1 - Math.max(innerHeight - y, 0) / zone)) : 0;
    if (!speed) return;
    window.scrollBy(0, speed);
    frame = requestAnimationFrame(step);
  };
  const api = {
    update(clientY) { y = clientY; if (!frame) frame = requestAnimationFrame(step); },
    stop() { y = null; if (frame) cancelAnimationFrame(frame); frame = 0; }
  };
  // Mouse drags: the browser sends dragover with the pointer's position while anything on the page is dragged.
  document.addEventListener("dragover", event => { if (seasonEditingAllowed?.()) api.update(event.clientY); });
  ["dragend", "drop"].forEach(type => document.addEventListener(type, api.stop));
  document.addEventListener("dragleave", event => { if (!event.relatedTarget) api.stop(); });
  return api;
})();
window.dragEdgeScroll = dragEdgeScroll;
// Touch: hold a card still for a moment, then drag it onto another card. A quick swipe still scrolls.
function bindHoldCardDrag(card, grid, move, busy) {
  let timer = null, start = null, targetId = null, dragging = false;
  const clear = () => {
    clearTimeout(timer); timer = null; start = null; targetId = null; dragging = false;
    dragEdgeScroll.stop();
    card.classList.remove("dragging");
    grid.querySelectorAll(".drop-target").forEach(other => other.classList.remove("drop-target"));
  };
  card.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" || busy() || event.target.closest("button:not(.season-drag-handle), input, a, .season-name-form")) return;
    start = [event.clientX, event.clientY];
    const fromHandle = Boolean(event.target.closest(".season-drag-handle"));
    const pointerId = event.pointerId;
    timer = setTimeout(() => {
      dragging = true;
      card.classList.add("dragging");
      try { card.setPointerCapture(pointerId); } catch {}
      if (!fromHandle) navigator.vibrate?.(15);
    }, fromHandle ? 0 : 350);
  });
  card.addEventListener("pointermove", event => {
    if (!start) return;
    if (!dragging) { if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 10) clear(); return; }
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest(".season-card[data-season-id]");
    targetId = over && grid.contains(over) && over !== card ? over.dataset.seasonId : null;
    grid.querySelectorAll(".season-card").forEach(other => other.classList.toggle("drop-target", other === over && Boolean(targetId)));
    dragEdgeScroll.update(event.clientY);
  });
  // Once dragging, the finger moves the card instead of scrolling the page.
  card.addEventListener("touchmove", event => { if (dragging) event.preventDefault(); }, { passive: false });
  card.addEventListener("contextmenu", event => { if (start || dragging) event.preventDefault(); });
  card.addEventListener("pointerup", () => { const target = dragging ? targetId : null; clear(); if (target) void move(target); });
  card.addEventListener("pointercancel", clear);
}
async function moveSeasonCard(draggedId, targetId) {
  const ids = orderedSeasons({ deleted: true }).map(season => season.id), from = ids.indexOf(draggedId), to = ids.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  await seasonChange("Order saved in the draft.", async () => {
    const data = await seasonRequest("/api/library/season-order", { seasonIds: ids });
    customLibrary.seasonOrder = data.seasonOrder;
  });
  $("seasonNav").querySelector(`[data-season-id="${CSS.escape(draggedId)}"] .season-drag-handle`)?.focus({ preventScroll: true });
}
function renderSeasonDraftBar() {
  const bar = $("seasonDraftBar");
  bar.hidden = !(seasonEditingAllowed() && customLibrary.seasonDraftChanged);
  for (const button of bar.querySelectorAll("button")) button.disabled = seasonLockBusy || seasonIconBusy;
}
function renderSeasons() {
  const nav = $("seasonNav");
  nav.replaceChildren();
  const query = $("seasonSearch").value.trim().toLocaleLowerCase();
  const editing = seasonEditingAllowed() && editingSeasonIcons;
  const gone = customLibrary.seasonDeleted || {};
  const seasons = orderedSeasons({ deleted: editing });
  $("seasonCount").textContent = seasons.filter(season => !gone[season.id]).length + " seasons";
  const editButton = $("editSeasonIconsBtn");
  editButton.hidden = !seasonEditingAllowed();
  editButton.disabled = seasonIconBusy || seasonLockBusy;
  editButton.setAttribute("aria-pressed", String(editing));
  $("editSeasonIconsLabel").textContent = editing ? "Done" : "Edit seasons";
  $("seasonIconHelp").hidden = !editing;
  nav.classList.toggle("season-icons-editing", editing);
  renderSeasonDraftBar();
  // A saved order is shown exactly; otherwise open seasons come first, then the locked ones.
  const single = editing || (customLibrary.seasonOrder || []).length > 0;
  const readyGrid = document.createElement("div");
  readyGrid.className = "season-section season-ready-grid";
  const upcomingGrid = document.createElement("div");
  upcomingGrid.className = "season-section season-upcoming-grid";
  const deletedGrid = document.createElement("div");
  deletedGrid.className = "season-section season-deleted-grid";
  const matches = seasons.filter(s => s.name.toLocaleLowerCase().includes(query));
  for (const season of matches.filter(s => gone[s.id])) deletedGrid.append(deletedSeasonCard(season));
  const visible = matches.filter(s => !gone[s.id]);
  for (let season of visible) {
    const available = seasonIsPublic(season.id);
    const accessible = available || canEdit;
    const icon = customLibrary.seasonIcons?.[season.id];
    if (icon) season = { ...season, icon };
    const link = accessible && !editing;
    const card = document.createElement(link ? "a" : "div");
    card.className = "season-card" + (accessible ? "" : " season-unavailable") + (editing ? " season-card-editing" : "");
    card.dataset.seasonId = season.id;
    if (link) card.href = "#/season/" + season.id;
    else if (!editing) card.setAttribute("aria-disabled", "true");
    const name = document.createElement("strong");
    name.className = "season-name";
    name.textContent = season.name;
    const detail = document.createElement("span");
    const completeCount = [...completedProjects].filter(id => id.startsWith(season.id + "/")).length;
    const customHymns = customHymnsForSeason(season.id);
    const customCategories = customCategoriesForSeason(season.id);
    const removedCount = Object.entries(hymnLibraryState).filter(([hymnId, state]) => state.removed && hymnId.startsWith(season.id + "/")).length;
    const cached = seasonCache.get(season.id);
    const hymnCount = cached ? cached.flatMap(service => service.hymns).filter(h => readerLibraryHymn(h) && !hymnLibraryState[h.id]?.removed).length : Math.max(0, (season.hymnCount || 0) + customHymns.length - removedCount);
    detail.textContent = hymnCount + " hymns · " + ((season.serviceCount || 0) + customCategories.length) + " sections";
    card.append(seasonIconSlot(season), name, detail);
    if (editing) {
      const busy = seasonIconBusy || seasonLockBusy;
      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "season-drag-handle";
      handle.draggable = !query;
      handle.textContent = "⠿";
      handle.title = query ? "Clear the search to reorder seasons" : "Drag to reorder this season";
      handle.setAttribute("aria-label", "Move " + season.name);
      handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight");
      handle.disabled = busy || Boolean(query);
      handle.addEventListener("keydown", event => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const index = visible.findIndex(item => item.id === season.id);
        const target = visible[index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1)];
        if (target) void moveSeasonCard(season.id, target.id);
      });
      // The whole card drags: with a mouse straight away, on a touch screen after holding it for a moment
      // (so the page still scrolls). The handle also moves it with the arrow keys.
      handle.draggable = false;
      card.draggable = !query && !busy;
      card.addEventListener("dragstart", event => {
        if (event.target.closest?.("input, .season-name-form")) { event.preventDefault(); return; }
        event.dataTransfer?.setData("text/plain", season.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        card.classList.add("dragging");
      });
      card.addEventListener("dragend", () => { card.classList.remove("dragging"); readyGrid.querySelectorAll(".drop-target").forEach(other => other.classList.remove("drop-target")); });
      if (!query) bindHoldCardDrag(card, readyGrid, targetId => moveSeasonCard(season.id, targetId), () => seasonLockBusy || seasonIconBusy);
      card.prepend(handle);
      const actions = document.createElement("div");
      actions.className = "season-icon-actions";
      const change = document.createElement("button");
      change.type = "button";
      change.className = "button button-gold";
      change.textContent = season.icon ? "Change icon" : "Add icon";
      change.setAttribute("aria-label", (season.icon ? "Change icon for " : "Add icon for ") + season.name);
      change.disabled = busy;
      change.addEventListener("click", () => { seasonIconTarget = season; $("seasonIconInput").value = ""; $("seasonIconInput").click(); });
      actions.append(change);
      if (season.icon) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "button button-outline";
        remove.textContent = "Remove icon";
        remove.setAttribute("aria-label", "Remove icon for " + season.name);
        remove.disabled = busy;
        remove.addEventListener("click", () => { void saveSeasonIcon(season, null); });
        actions.append(remove);
      }
      const rename = document.createElement("button");
      rename.type = "button";
      rename.className = "button button-outline season-rename-button";
      rename.textContent = "Rename";
      rename.setAttribute("aria-label", "Rename " + season.name);
      rename.disabled = busy;
      rename.addEventListener("click", () => editSeasonName(season, card, name));
      actions.append(rename);
      const lock = document.createElement("button");
      lock.type = "button";
      lock.className = "button button-outline season-lock-button";
      lock.textContent = available ? "Lock season" : "Unlock season";
      lock.setAttribute("aria-label", (available ? "Lock " : "Unlock ") + season.name + (available ? " (show Coming Soon! to the public)" : " (open it to everyone)"));
      lock.disabled = busy;
      lock.addEventListener("click", () => { void saveSeasonLock(season, available); });
      actions.append(lock);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button-outline season-delete-button";
      remove.textContent = "Delete season";
      remove.setAttribute("aria-label", "Delete " + season.name);
      remove.disabled = busy;
      remove.addEventListener("click", () => {
        if (!confirm("Delete " + season.name + "? Once you push to the live site, it and its hymns are hidden from everyone. Nothing is erased: you can restore it from Deleted seasons.")) return;
        void saveSeasonDeleted(season, true);
      });
      actions.append(remove);
      card.append(actions);
    }
    if (!available || completeCount || editing) {
      const status = document.createElement("span");
      status.className = "season-status " + (available ? "season-synced" : "season-soon");
      status.textContent = !available ? "Coming Soon!" : completeCount ? completeCount + " synced" : "Open to everyone";
      card.append(status);
    }
    (single || available ? readyGrid : upcomingGrid).append(card);
  }
  if (editing && !query) {
    readyGrid.addEventListener("dragover", event => {
      const target = event.target.closest(".season-card[data-season-id]");
      if (!target) return;
      event.preventDefault();
      readyGrid.querySelectorAll(".drop-target").forEach(other => other.classList.toggle("drop-target", other === target && !other.classList.contains("dragging")));
    });
    readyGrid.addEventListener("drop", event => {
      const target = event.target.closest(".season-card[data-season-id]");
      const draggedId = event.dataTransfer?.getData("text/plain");
      if (!target || !draggedId || draggedId === target.dataset.seasonId) return;
      event.preventDefault();
      void moveSeasonCard(draggedId, target.dataset.seasonId);
    });
  }
  if (readyGrid.childElementCount) nav.append(readyGrid);
  if (upcomingGrid.childElementCount) nav.append(upcomingGrid);
  if (editing && deletedGrid.childElementCount) {
    const heading = document.createElement("h2");
    heading.className = "season-deleted-heading";
    heading.textContent = "Deleted seasons";
    nav.append(heading, deletedGrid);
  }
  if (!nav.childElementCount) nav.textContent = "No seasons match your search.";
}

// ---- Icon cropper: any image the browser can open (JPG, PNG, GIF, WebP, AVIF, SVG, BMP, HEIC in Safari…)
// is zoomed and moved inside the circle, then saved as a 512px square WebP (PNG where WebP is unsupported).
const ICON_SIZE = 512;
async function loadIconImage(file) {
  let source = file;
  if (file.type === "image/svg+xml" || /\.svgz?$/iu.test(file.name || "")) {
    // An SVG may have no size of its own: draw it at 512px so it stays sharp.
    const svg = new DOMParser().parseFromString(await file.text(), "image/svg+xml").documentElement;
    if (svg?.localName === "svg") {
      if (!svg.hasAttribute("viewBox") && parseFloat(svg.getAttribute("width")) > 0 && parseFloat(svg.getAttribute("height")) > 0) svg.setAttribute("viewBox", "0 0 " + parseFloat(svg.getAttribute("width")) + " " + parseFloat(svg.getAttribute("height")));
      svg.setAttribute("width", String(ICON_SIZE));
      svg.setAttribute("height", String(ICON_SIZE));
      source = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    }
  }
  const url = URL.createObjectURL(source);
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try { await image.decode(); } catch { URL.revokeObjectURL(url); throw new Error("This image could not be opened. Try a JPG or PNG."); }
  return { image, url, width: image.naturalWidth || ICON_SIZE, height: image.naturalHeight || ICON_SIZE };
}
// crop: { zoom, x, y } where zoom 1 fills the square and x/y move the centre, as fractions of the square.
function drawIcon(canvas, picture, crop) {
  const size = canvas.width, ctx = canvas.getContext("2d");
  const scale = size / Math.min(picture.width, picture.height) * crop.zoom;
  const w = picture.width * scale, h = picture.height * scale;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(picture.image, (size - w) / 2 + crop.x * size, (size - h) / 2 + crop.y * size, w, h);
}
async function encodeIcon(picture, crop) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ICON_SIZE;
  drawIcon(canvas, picture, crop);
  const encode = type => new Promise(resolve => canvas.toBlob(resolve, type, 0.9));
  let blob = await encode("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await encode("image/png");
  if (!blob) throw new Error("This image could not be converted. Try a JPG or PNG.");
  return blob;
}
// Opens the crop dialog; resolves with the cropped icon, or null if cancelled.
function cropSeasonIcon(picture, season, title) {
  const dialog = $("seasonIconCropper"), canvas = $("iconCropCanvas"), zoom = $("iconCropZoom");
  const opener = document.activeElement;
  const minZoom = Math.min(picture.width, picture.height) / Math.max(picture.width, picture.height);
  zoom.min = String(Math.round(minZoom * 100) / 100);
  const crop = { zoom: 1, x: 0, y: 0 };
  const paint = () => { zoom.value = String(crop.zoom); $("iconCropZoomValue").textContent = Math.round(crop.zoom * 100) + "%"; drawIcon(canvas, picture, crop); };
  const nudge = (dx, dy) => { crop.x = Math.max(-1, Math.min(1, crop.x + dx)); crop.y = Math.max(-1, Math.min(1, crop.y + dy)); paint(); };
  $("iconCropTitle").textContent = title || "Crop the icon for " + season.name;
  dialog.hidden = false;
  paint();
  canvas.focus();
  return new Promise(resolve => {
    const controller = new AbortController(), on = (element, type, handler) => element.addEventListener(type, handler, { signal: controller.signal });
    const finish = value => { controller.abort(); dialog.hidden = true; opener?.focus?.({ preventScroll: true }); resolve(value); };
    on(zoom, "input", () => { crop.zoom = Number(zoom.value); paint(); });
    on($("iconCropZoomOut"), "click", () => { crop.zoom = Math.max(Number(zoom.min), Math.round((crop.zoom - 0.1) * 100) / 100); paint(); });
    on($("iconCropZoomIn"), "click", () => { crop.zoom = Math.min(Number(zoom.max), Math.round((crop.zoom + 0.1) * 100) / 100); paint(); });
    for (const [id, dx, dy] of [["iconCropLeft", -0.03, 0], ["iconCropRight", 0.03, 0], ["iconCropUp", 0, -0.03], ["iconCropDown", 0, 0.03]]) on($(id), "click", () => nudge(dx, dy));
    on($("iconCropReset"), "click", () => { crop.zoom = 1; crop.x = 0; crop.y = 0; paint(); });
    on(canvas, "keydown", event => {
      const step = event.shiftKey ? 0.1 : 0.02;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[event.key]) { event.preventDefault(); nudge(...moves[event.key]); }
      else if (event.key === "+" || event.key === "=") { event.preventDefault(); $("iconCropZoomIn").click(); }
      else if (event.key === "-") { event.preventDefault(); $("iconCropZoomOut").click(); }
    });
    let drag = null;
    on(canvas, "pointerdown", event => { drag = { x: event.clientX, y: event.clientY }; canvas.setPointerCapture(event.pointerId); canvas.classList.add("dragging"); });
    on(canvas, "pointermove", event => {
      if (!drag) return;
      const box = canvas.getBoundingClientRect().width || 1;
      nudge((event.clientX - drag.x) / box, (event.clientY - drag.y) / box);
      drag = { x: event.clientX, y: event.clientY };
    });
    const stop = () => { drag = null; canvas.classList.remove("dragging"); };
    on(canvas, "pointerup", stop);
    on(canvas, "pointercancel", stop);
    on(canvas, "wheel", event => { event.preventDefault(); crop.zoom = Math.max(Number(zoom.min), Math.min(Number(zoom.max), crop.zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08))); paint(); }, { passive: false });
    on($("iconCropCancel"), "click", () => finish(null));
    on($("iconCropClose"), "click", () => finish(null));
    on(dialog, "keydown", event => { if (event.key === "Escape") { event.preventDefault(); finish(null); } });
    on(dialog, "click", event => { if (event.target === dialog) finish(null); });
    on($("iconCropSave"), "click", async () => {
      try { finish(await encodeIcon(picture, crop)); }
      catch (error) { $("seasonIconStatus").textContent = error.message; finish(null); }
    });
  });
}
async function saveSeasonIcon(season, file) {
  if (seasonIconBusy || seasonLockBusy || !seasonEditingAllowed()) return;
  const status = $("seasonIconStatus");
  let body = null;
  if (file) {
    let picture;
    try { picture = await loadIconImage(file); }
    catch (error) { status.textContent = error.message; return; }
    try { body = await cropSeasonIcon(picture, season); }
    finally { URL.revokeObjectURL(picture.url); }
    if (!body) return;
    if (body.size > 2_000_000) { status.textContent = "This image is too large. Try a smaller one."; return; }
  }
  seasonIconBusy = true;
  status.textContent = file ? "Saving icon…" : "Removing icon…";
  renderSeasons();
  try {
    const query = new URLSearchParams({ season: season.id, name: season.name });
    const response = await fetch("/api/library/season-icon?" + query, body ? { method: "PUT", headers: { "content-type": body.type }, body } : { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The icon could not be saved. Try again.");
    customLibrary.seasonIcons = { ...(customLibrary.seasonIcons || {}) };
    if (data.icon) customLibrary.seasonIcons[season.id] = data.icon;
    else delete customLibrary.seasonIcons[season.id];
    customLibrary.seasonDraftChanged = true;
    status.textContent = data.icon ? "Icon saved for " + season.name + "." : "Icon removed from " + season.name + ".";
  } catch (error) {
    status.textContent = error?.message || "The icon could not be saved. Try again.";
  } finally {
    seasonIconBusy = false;
    renderSeasons();
  }
}
// "Push to live site": lists every change in the draft with a checkbox, so the editor picks what
// goes live. Unticked changes stay in the draft. Resolves to the chosen change ids, or null.
const seasonName = id => allSeasons({ deleted: true }).find(season => season.id === id)?.name || id;
// Sections inside a season: renamed and deleted ones come from the season settings ("<season>/<section>").
const knownSectionNames = new Map();
const sectionKey = (seasonId, sectionId) => seasonId + "/" + sectionId;
function originalSectionName(seasonId, sectionId) {
  return knownSectionNames.get(sectionKey(seasonId, sectionId))
    || customLibrary.categories?.find(category => category.id === sectionId)?.name
    || sectionId.replace(/^custom-category-/u, "").replace(/-[a-z0-9]{6,}$/u, "").replace(/-/gu, " ").replace(/^./u, letter => letter.toUpperCase());
}
function sectionName(seasonId, sectionId) {
  return customLibrary.sectionNames?.[sectionKey(seasonId, sectionId)] || originalSectionName(seasonId, sectionId);
}
const sectionDeleted = (seasonId, sectionId) => Boolean(customLibrary.sectionDeleted?.[sectionKey(seasonId, sectionId)]);
async function saveSection(seasonId, sectionId, change, message) {
  const status = $("libraryEditStatus");
  status.textContent = "Saving draft…";
  try {
    const data = await seasonRequest("/api/library/section", { seasonId, sectionId, ...change });
    const key = sectionKey(seasonId, sectionId);
    if ("name" in change) { customLibrary.sectionNames = { ...(customLibrary.sectionNames || {}) }; if (data.name) customLibrary.sectionNames[key] = data.name; else delete customLibrary.sectionNames[key]; }
    if ("deleted" in change) { customLibrary.sectionDeleted = { ...(customLibrary.sectionDeleted || {}) }; if (data.deleted) customLibrary.sectionDeleted[key] = true; else delete customLibrary.sectionDeleted[key]; }
    customLibrary.seasonDraftChanged = true;
    renderLibrary();
    $("libraryEditStatus").textContent = message + " Saved as a draft: push it to the live site from Edit seasons.";
  } catch (error) {
    status.textContent = error.message || "The change could not be saved. Try again.";
  }
}
function editSectionName(service, header) {
  const seasonId = selectedSeason;
  const input = document.createElement("input");
  input.type = "text"; input.className = "section-title-input"; input.maxLength = 80;
  input.value = sectionName(seasonId, service.id);
  input.setAttribute("aria-label", "Section title");
  const save = document.createElement("button");
  save.type = "button"; save.className = "button button-gold section-title-save"; save.textContent = "Save";
  const cancel = document.createElement("button");
  cancel.type = "button"; cancel.className = "button button-outline section-title-save"; cancel.textContent = "Cancel";
  const form = document.createElement("div");
  form.className = "section-title-form";
  form.append(input, save, cancel);
  header.replaceWith(form);
  input.focus(); input.select();
  const done = () => {
    const value = input.value.replace(/\s+/gu, " ").trim();
    if (!value) { alert("Type a title for this section."); input.focus(); return; }
    const original = originalSectionName(seasonId, service.id);
    void saveSection(seasonId, service.id, { name: value === original ? null : value }, "Section renamed.");
  };
  save.onclick = done;
  cancel.onclick = () => renderLibrary();
  input.addEventListener("keydown", event => { if (event.key === "Enter") done(); if (event.key === "Escape") renderLibrary(); });
}
function sectionTools(service, header) {
  const tools = document.createElement("div");
  tools.className = "section-tools";
  const rename = document.createElement("button");
  rename.type = "button"; rename.className = "section-tool"; rename.textContent = "Rename";
  rename.setAttribute("aria-label", "Rename the section " + sectionName(selectedSeason, service.id));
  rename.onclick = () => editSectionName(service, header.parentElement);
  const remove = document.createElement("button");
  remove.type = "button"; remove.className = "section-tool section-tool-danger"; remove.textContent = "Delete section";
  remove.setAttribute("aria-label", "Delete the section " + sectionName(selectedSeason, service.id));
  remove.onclick = () => {
    if (!confirm("Delete the section \u201c" + sectionName(selectedSeason, service.id) + "\u201d? Its hymns are hidden with it. You can restore it later.")) return;
    void saveSection(selectedSeason, service.id, { deleted: true }, "Section deleted.");
  };
  tools.append(rename, remove);
  return tools;
}
function describeSeasonChange(change) {
  if (change.kind === "cantorPhoto") { const who = cantorDisplay(change.cantor); return { title: !change.after ? "Remove the photo of " + who : change.before ? "Change the photo of " + who : "Add a photo of " + who, detail: "Cantor's Corner" }; }
  if (change.kind === "cantorName") {
    const original = cantorOriginal(change.cantor);
    if (!original) return { title: change.after ? (change.before ? "Rename the cantor " + change.before + " to " + change.after : "Add the cantor " + change.after) : "Remove the cantor " + change.before, detail: "Cantor's Corner" };
    return { title: change.after ? "Rename the cantor " + (change.before || original) + " to " + change.after : "Change the cantor " + change.before + " back to " + original, detail: "Cantor's Corner" };
  }
  if (change.kind === "cantorOrder") return { title: "New cantor order", detail: "Cantor's Corner · " + change.after.slice(0, 4).map(cantorDisplay).join(", ") + (change.after.length > 4 ? "…" : "") };
  if (change.kind === "cantorDelete") return change.after
    ? { title: "Delete the cantor " + cantorDisplay(change.cantor), detail: "Hidden from Cantor's Corner and the hymns. It can be restored." }
    : { title: "Restore the cantor " + cantorDisplay(change.cantor), detail: "Shown in Cantor's Corner again" };
  const name = seasonName(change.seasonId);
  if (change.kind === "icon") return { title: !change.after ? "Remove the icon from " + name : change.before ? "Change the icon of " + name : "Add an icon to " + name };
  if (change.kind === "addSection") return { title: "New section: " + change.name + " (" + name + ")", detail: "A new section on the live site." };
  if (change.kind === "sectionName") {
    const original = originalSectionName(change.seasonId, change.sectionId);
    return { title: change.after ? "Rename the section " + (change.before || original) + " to " + change.after : "Change the section " + change.before + " back to " + original, detail: name };
  }
  if (change.kind === "sectionDelete") return change.after
    ? { title: "Delete the section " + sectionName(change.seasonId, change.sectionId), detail: name + " · hidden from the live site with its hymns. It can be restored." }
    : { title: "Restore the section " + sectionName(change.seasonId, change.sectionId), detail: name + " · shown on the live site again" };
  if (change.kind === "add") return { title: "New season: " + (change.name || name), detail: "A new season on the live site. It shows Coming Soon! until it is unlocked." };
  if (change.kind === "name") return { title: change.after ? "Rename " + (change.before || originalSeasonName(change.seasonId)) + " to " + change.after : "Change " + change.before + " back to " + originalSeasonName(change.seasonId) };
  if (change.kind === "delete") return change.after
    ? { title: "Delete " + name, detail: "Hidden from the live site with its hymns. It can be restored." }
    : { title: "Restore " + name, detail: "Shown on the live site again" };
  if (change.kind === "lock") {
    const locked = change.after === null ? !DEFAULT_PUBLIC_SEASONS.has(change.seasonId) : change.after;
    return { title: locked ? "Lock " + name : "Unlock " + name, detail: locked ? "Shows Coming Soon! on the live site" : "Open to everyone on the live site" };
  }
  const shown = change.after.filter(id => !customLibrary.seasonDeleted?.[id]);
  const names = shown.slice(0, 4).map(seasonName).join(", ") + (shown.length > 4 ? "…" : "");
  return { title: "New season order", detail: names };
}
function seasonChangeItem(change) {
  const item = document.createElement("li");
  const label = document.createElement("label");
  label.className = "season-change";
  const box = document.createElement("input");
  box.type = "checkbox"; box.checked = true; box.value = change.id;
  const text = document.createElement("span");
  text.className = "season-change-text";
  const { title, detail } = describeSeasonChange(change);
  const strong = document.createElement("strong"); strong.textContent = title; text.append(strong);
  if (detail) { const small = document.createElement("small"); small.textContent = detail; text.append(small); }
  label.append(box, text);
  if (change.kind === "icon") {
    const preview = document.createElement("span");
    preview.className = "season-change-icons";
    preview.setAttribute("aria-hidden", "true");
    for (const [src, cls] of [[change.before, "before"], [change.after, "after"]]) {
      if (!src && cls === "before" && !change.after) continue;
      if (cls === "after" && change.before) preview.append(Object.assign(document.createElement("span"), { className: "season-change-arrow", textContent: "→" }));
      const slot = document.createElement("span");
      slot.className = "season-change-icon " + cls;
      if (src) slot.append(Object.assign(document.createElement("img"), { src, alt: "" }));
      else slot.textContent = "—";
      if (src || cls === "after") preview.append(slot);
    }
    label.append(preview);
  }
  item.append(label);
  return item;
}
function askPushSeasons() {
  const dialog = $("seasonPublishDialog"), opener = document.activeElement;
  const items = $("seasonChangeItems"), all = $("seasonChangeAll"), push = $("seasonPublishLive"), error = $("seasonPublishError");
  items.replaceChildren(); error.hidden = true; all.checked = true; all.indeterminate = false;
  $("seasonChangeList").open = true;
  $("seasonChangeSummary").textContent = "Loading changes…";
  push.disabled = true; push.textContent = "Push to live site";
  dialog.hidden = false;
  $("seasonPublishDraft").focus();
  const boxes = () => [...items.querySelectorAll("input[type=checkbox]")];
  const update = () => {
    const list = boxes(), chosen = list.filter(box => box.checked).length;
    $("seasonChangeSummary").textContent = list.length ? chosen + " of " + list.length + " changes selected" : "No changes to push";
    all.checked = list.length > 0 && chosen === list.length;
    all.indeterminate = chosen > 0 && chosen < list.length;
    all.disabled = !list.length;
    push.disabled = chosen === 0;
    push.textContent = chosen === 1 ? "Push 1 change to live site" : chosen > 1 ? "Push " + chosen + " changes to live site" : "Push to live site";
  };
  fetch("/api/library/season-changes").then(async response => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The changes could not be loaded. Try again.");
    items.replaceChildren(...data.changes.map(seasonChangeItem));
    if (!data.changes.length) customLibrary.seasonDraftChanged = false;
    update();
    push.focus();
  }).catch(err => { $("seasonChangeSummary").textContent = "No changes to push"; error.textContent = err.message; error.hidden = false; });
  return new Promise(resolve => {
    const controller = new AbortController(), on = (element, type, handler) => element.addEventListener(type, handler, { signal: controller.signal });
    const finish = value => { controller.abort(); dialog.hidden = true; opener?.focus?.({ preventScroll: true }); resolve(value); };
    on(items, "change", update);
    on(all, "change", () => { for (const box of boxes()) box.checked = all.checked; update(); });
    on(push, "click", () => { const ids = boxes().filter(box => box.checked).map(box => box.value); if (ids.length) finish(ids); });
    on($("seasonPublishDraft"), "click", () => finish(null));
    on($("seasonPublishClose"), "click", () => finish(null));
    on(dialog, "keydown", event => { if (event.key === "Escape") { event.preventDefault(); finish(null); } });
    on(dialog, "click", event => { if (event.target === dialog) finish(null); });
  });
}
async function publishSeasons(action, changes) {
  if (seasonLockBusy || seasonIconBusy || !seasonEditingAllowed()) return;
  if (action === "discard" && !confirm("Throw away the season changes that aren't on the live site? The seasons go back to how the live site shows them.")) return;
  const status = $("seasonIconStatus");
  seasonLockBusy = true;
  status.textContent = action === "discard" ? "Discarding draft…" : "Pushing to the live site…";
  renderSeasons();
  try {
    const data = await seasonRequest("/api/library/season-publish", changes ? { action, changes } : { action });
    customLibrary.seasonDraftChanged = Boolean(data.remaining);
    if (action === "discard") status.textContent = "Draft discarded.";
    else if (data.remaining) status.textContent = (data.pushed === 1 ? "1 change is" : data.pushed + " changes are") + " now on the live site. " + (data.remaining === 1 ? "1 change stays" : data.remaining + " changes stay") + " in the draft.";
    else status.textContent = "Season changes are now on the live site.";
    if (action === "discard") await refreshLibraryState(true);
  } catch (error) {
    status.textContent = error?.message || "The change could not be saved. Try again.";
  } finally {
    seasonLockBusy = false;
    renderSeasons();
    // Other pages (Cantor's Corner) refresh their own Push button.
    document.dispatchEvent(new Event("mm:season-draft"));
  }
}
async function offerPushSeasons() {
  const ids = await askPushSeasons();
  if (ids) await publishSeasons("publish", ids);
  else if (customLibrary.seasonDraftChanged) $("seasonIconStatus").textContent = "Saved as a draft. It isn't on the live site yet.";
  else renderSeasons();
}
$("editSeasonIconsBtn").addEventListener("click", async () => {
  if (!seasonEditingAllowed() || seasonIconBusy || seasonLockBusy) return;
  if (!editingSeasonIcons) { editingSeasonIcons = true; $("seasonIconStatus").textContent = ""; renderSeasons(); return; }
  editingSeasonIcons = false;
  renderSeasons();
  if (customLibrary.seasonDraftChanged) await offerPushSeasons();
});
$("seasonDraftPush").addEventListener("click", () => { if (!seasonLockBusy && !seasonIconBusy) void offerPushSeasons(); });
$("seasonDraftDiscard").addEventListener("click", () => { void publishSeasons("discard"); });
$("seasonIconInput").addEventListener("change", event => {
  const file = event.target.files?.[0], season = seasonIconTarget;
  seasonIconTarget = null;
  if (file && season) void saveSeasonIcon(season, file);
});
function isDoxology(hymn, service) {
  if (seasonServices.some(item => item.id === "doxologies" && item.replacesDoxologies)) return service.id === "doxologies";
  return !/^(?:intro(?:duction)?|conclusion)\b.*doxolog/iu.test(hymn.name) && (/\bdoxology\b/iu.test(hymn.name) || /^doxologies$/iu.test(service.name));
}
function doxologyFolderCard(count) {
  const item = document.createElement("article");
  item.className = "hymn-card hymn-folder-card";
  const link = document.createElement("a");
  link.className = "hymn-card-link";
  link.href = "#/folder/annual/doxologies";
  const icon = document.createElement("span");
  icon.className = "folder-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>';
  const title = document.createElement("strong");title.textContent = "Doxologies";
  const detail = document.createElement("span");detail.textContent = count + " doxologies · Open folder";
  link.append(icon, title, detail);item.append(link);return item;
}
function renderLibrary() {
  const list = $("hymnList");
  list.replaceChildren();
  const query = $("search").value.trim().toLocaleLowerCase();
  let count = 0, folderShown = false, officesGroup = null, officesGrid = null;
  const inFolder = selectedFolder === "doxologies";
  const edit = canEdit && editingLibrary;
  const doxologies = seasonServices.flatMap(service => service.hymns.filter(h => (edit || readerLibraryHymn(h)) && isDoxology(h, service) && !hymnLibraryState[h.id]?.removed));
  $("editLibraryBtn").hidden = !canEdit;
  $("editLibraryBtn").disabled = librarySaving;
  $("editLibraryBtn").setAttribute("aria-pressed", String(edit));
  $("editLibraryBtn").setAttribute("aria-label", edit ? "Done editing hymn boxes" : "Edit hymn boxes");
  $("editLibraryLabel").textContent = edit ? "Done" : "Edit";
  $("libraryEditHelp").hidden = !edit;
  const allServices = inFolder ? [{ id: "doxologies", name: "Doxologies", hymns: doxologies }] : seasonServices.filter(service => !(service.id === "doxologies" && service.replacesDoxologies));
  for (const service of allServices) knownSectionNames.set(sectionKey(selectedSeason, service.id), service.name);
  const sectionEditing = edit && !inFolder && customLibrary.seasonEditing && customLibrary.editingHere !== false;
  const removedSections = inFolder ? [] : allServices.filter(service => sectionDeleted(selectedSeason, service.id));
  const services = allServices.filter(service => !removedSections.includes(service));
  for (const service of services) {
    const visible = service.hymns.filter(h => !hymnLibraryState[h.id]?.removed && (edit || readerLibraryHymn(h))).map((h, index) => ({ h, index, order: hymnLibraryState[h.id]?.[inFolder ? "folderOrder" : "order"] }));
    visible.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.index - b.index);
    const matches = visible.map(row => row.h).filter(h => displayHymnName(h).toLocaleLowerCase().includes(query));
    const showFolder = !inFolder && selectedSeason === "annual" && service.id === "matins-11" && (!query || "doxologies".includes(query) || doxologies.some(h => h.name.toLocaleLowerCase().includes(query)));
    // While editing, an empty section still shows so a new one can be renamed or deleted.
    if (!matches.length && !showFolder && !(sectionEditing && !query && !service.hymns.length)) continue;
    const combinedOffices = !inFolder && selectedSeason === "annual" && /^(Vespers|Matins)$/iu.test(service.name);
    const group = combinedOffices && officesGroup ? officesGroup : document.createElement("section");
    group.className = "service-group";
    const header = document.createElement("h3");
    header.className = "service-name";
    const shownName = sectionName(selectedSeason, service.id);
    header.textContent = combinedOffices ? "Vespers and Matins" : edit ? shownName : shownName.replace(/^Recordings · /u, "");
    const grid = document.createElement("div");
    grid.className = "hymn-grid";
    for (const h of matches) {
      count++;
      const item = document.createElement("article");
      item.className = "hymn-card";
      item.dataset.hymnId = h.id;
      if (edit) item.classList.add("hymn-card-editable");
      const link = document.createElement("a");
      link.className = "hymn-card-link";
      link.href = "#/hymn/" + h.id;
      const title = document.createElement("strong");
      title.textContent = displayHymnName(h);
      const detail = document.createElement("span");
      detail.textContent = edit && h.source === "Tasbeha" ? "Recording" : hazzatHtml(h) || h.hazzat || h.hazzatPages?.length ? "Hazzat" : "Text";
      if (completedProjects.has(h.id)) detail.textContent += " · Synced and ready";
      link.append(title, detail);
      item.append(link);
      if (edit) {
        const handle = document.createElement("button");
        handle.className = "hymn-drag-handle";
        handle.type = "button";
        handle.draggable = true;
        handle.textContent = "⠿";
        handle.title = "Drag to reorder this hymn";
        handle.setAttribute("aria-label", "Move " + displayHymnName(h));
        handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight");
        handle.disabled = librarySaving;
        const move = targetId => moveLibraryCard(visible.map(row => row.h), h.id, targetId, inFolder);
        handle.addEventListener("keydown", event => {
          if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
          event.preventDefault();
          const index = visible.findIndex(row => row.h.id === h.id);
          const target = visible[index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1)];
          if (target) void move(target.h.id);
        });
        bindTouchCardDrag(handle, item, grid, move);
        handle.addEventListener("dragstart", event => {
          event.dataTransfer?.setData("text/plain", h.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          item.classList.add("dragging");
        });
        handle.addEventListener("dragend", () => item.classList.remove("dragging"));
        const remove = document.createElement("button");
        remove.className = "hymn-remove-button";
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", "Remove " + displayHymnName(h) + " from the library");
        remove.disabled = librarySaving;
        remove.addEventListener("click", async () => {
          try {
            await saveHymnLibraryChange({ action: "remove", hymnId: h.id });
            hymnLibraryState[h.id] = { ...(hymnLibraryState[h.id] || {}), removed: true };
            renderLibrary();
          } catch (error) { alert(error.message || "Could not remove this hymn."); }
        });
        const rename = document.createElement("button");
        rename.type = "button";rename.className = "hymn-title-edit";rename.textContent = "Edit title";
        rename.setAttribute("aria-label", "Edit title of " + displayHymnName(h));
        rename.disabled = librarySaving;
        rename.addEventListener("click", () => editCardTitle(h, item, link, rename));
        item.append(handle, remove, rename);
      }
      grid.append(item);
    }
    if (showFolder) { grid.append(doxologyFolderCard(doxologies.length)); folderShown = true; }
    if (edit) {
      grid.addEventListener("dragover", event => {
        if (event.target.closest(".hymn-card[data-hymn-id]")) event.preventDefault();
      });
      grid.addEventListener("drop", async event => {
        const target = event.target.closest(".hymn-card[data-hymn-id]");
        const draggedId = event.dataTransfer?.getData("text/plain");
        if (!target || !draggedId || draggedId === target.dataset.hymnId) return;
        event.preventDefault();
        await moveLibraryCard(visible.map(row => row.h), draggedId, target.dataset.hymnId, inFolder);
      });
    }
    if (combinedOffices) {
      if (!officesGroup) {
        officesGroup = group;
        officesGrid = document.createElement("div");
        officesGrid.className = "hymn-grid";
        group.append(header, officesGrid);
        list.append(group);
      }
      // Keep each source category's reorder controls bound to its own hymns.
      grid.style.display = "contents";
      officesGrid.append(grid);
    } else if (sectionEditing) {
      const bar = document.createElement("div");
      bar.className = "section-head";
      bar.append(header, sectionTools(service, header));
      group.append(bar, grid);
      list.append(group);
    } else {
      group.append(header, grid);
      list.append(group);
    }
  }
  if (sectionEditing) {
    const add = document.createElement("button");
    add.type = "button"; add.className = "button button-outline section-add"; add.textContent = "+ Add section";
    add.onclick = () => openLibraryDialog("category", selectedSeason);
    list.append(add);
    if (removedSections.length) {
      const panel = document.createElement("details");
      panel.className = "removed-sections";
      const summary = document.createElement("summary");
      summary.textContent = "Deleted sections (" + removedSections.length + ")";
      panel.append(summary);
      for (const service of removedSections) {
        const row = document.createElement("div");
        row.className = "removed-section";
        const label = document.createElement("span");
        label.textContent = sectionName(selectedSeason, service.id);
        const restore = document.createElement("button");
        restore.type = "button"; restore.className = "section-tool"; restore.textContent = "Restore";
        restore.onclick = () => void saveSection(selectedSeason, service.id, { deleted: false }, "Section restored.");
        row.append(label, restore);
        panel.append(row);
      }
      list.append(panel);
    }
  }
  if (!count && !folderShown) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = inFolder ? (query ? "No matching doxologies." : "No doxologies in this folder yet.") : query ? "No matching hymns in this season." : "No hymns in this season.";
    list.append(empty);
  }
  $("hymnCount").textContent = String(count);
  $("seasonTitle").textContent = inFolder ? "Doxologies" : allSeasons().find(s => s.id === selectedSeason)?.name || "Hymns";
  // The season's icon beside its title: the same saved icon as its card on the home page.
  const titleIcon = $("seasonTitleIcon"), iconUrl = inFolder ? null : customLibrary.seasonIcons?.[selectedSeason];
  titleIcon.hidden = !iconUrl;
  if (iconUrl && titleIcon.firstElementChild.getAttribute("src") !== iconUrl) titleIcon.firstElementChild.src = iconUrl;
  fitSeasonTitle();
  $("libraryEyebrow").textContent = inFolder ? "Annual · Matins" : "Season";
  $("librarySummary").textContent = inFolder ? "Choose an individual doxology." : count + " hymns";
  $("libraryBack").href = inFolder ? "#/season/annual" : "#/seasons";
  $("libraryBack").textContent = inFolder ? "← Annual" : "← All seasons";
  $("search").placeholder = inFolder ? "Search doxologies" : "Search hymns in this season";
  $("librarySearchLabel").textContent = inFolder ? "Search doxologies" : "Search hymns in this season";
  renderRemovedHymns(query);
}
function displayHymnName(h) { return hymnLibraryState[h.id]?.title || h.name; }
function readerLibraryHymn(h) {
  return h.source !== "Tasbeha" || completedProjects.has(h.id) || Boolean(hymnText(h).trim() || hymnCopticText(h).trim() || hazzatHtml(h) || h.hazzat || h.hazzatPages?.length);
}
async function moveLibraryCard(hymns, draggedId, targetId, inFolder) {
  if (!canEdit || !editingLibrary || librarySaving) return;
  const ordered = [...hymns], from = ordered.findIndex(h => h.id === draggedId), to = ordered.findIndex(h => h.id === targetId);
  if (from < 0 || to < 0 || from === to) return;
  ordered.splice(to, 0, ordered.splice(from, 1)[0]);
  const parts = ordered[0].id.split("/");
  librarySaving = true;$("editLibraryBtn").disabled = true;$("libraryEditStatus").textContent = "Saving order…";
  try {
    await saveHymnLibraryChange({ action: "reorder", seasonId: parts[0], ...(inFolder ? { folderId: "doxologies" } : { categoryId: parts[1] }), hymnIds: ordered.map(h => h.id) });
    ordered.forEach((h,index) => { hymnLibraryState[h.id] = { ...hymnLibraryState[h.id], [inFolder ? "folderOrder" : "order"]: index }; });
    $("libraryEditStatus").textContent = "Order saved.";
  } catch (error) { $("libraryEditStatus").textContent = error.message || "Could not save the new order. Try again."; }
  finally {
    librarySaving = false;renderLibrary();
    Array.from($("hymnList").querySelectorAll("[data-hymn-id]")).find(item => item.dataset.hymnId === draggedId)?.querySelector(".hymn-drag-handle")?.focus({ preventScroll: true });
  }
}
function bindTouchCardDrag(handle, item, grid, move, { selector = ".hymn-card[data-hymn-id]", key = "hymnId", busy = () => librarySaving } = {}) {
  let start = null, targetId = null, dragging = false;
  const clear = () => { dragEdgeScroll.stop();start = null;targetId = null;dragging = false;item.classList.remove("dragging");grid.querySelectorAll(".drop-target").forEach(card => card.classList.remove("drop-target")); };
  handle.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" || busy()) return;
    start = [event.clientX,event.clientY];handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", event => {
    if (!start) return;
    if (!dragging && Math.hypot(event.clientX-start[0],event.clientY-start[1]) < 8) return;
    dragging = true;item.classList.add("dragging");
    const card = document.elementFromPoint(event.clientX,event.clientY)?.closest(selector);
    targetId = card && grid.contains(card) && card !== item ? card.dataset[key] : null;
    grid.querySelectorAll(".drop-target").forEach(other => other.classList.toggle("drop-target", other === card && Boolean(targetId)));
    dragEdgeScroll.update(event.clientY);
  });
  handle.addEventListener("pointerup", () => { const target = targetId;clear();if (target) void move(target); });
  handle.addEventListener("pointercancel", clear);
}
function editCardTitle(h, item, link, button) {
  if (librarySaving || item.querySelector("form")) return;
  const form = document.createElement("form");form.className = "hymn-title-form";
  const label = document.createElement("label");label.textContent = "Hymn title";
  const input = document.createElement("input");input.type = "text";input.required = true;input.maxLength = 240;input.value = displayHymnName(h);
  label.append(input);
  const save = document.createElement("button");save.type = "submit";save.textContent = "Save";
  const cancel = document.createElement("button");cancel.type = "button";cancel.textContent = "Cancel";
  const note = document.createElement("span");note.setAttribute("role", "status");
  const close = () => { form.remove();link.hidden = false;button.hidden = false;button.focus(); };
  cancel.addEventListener("click", close);
  input.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault();close(); } });
  form.addEventListener("submit", async event => {
    event.preventDefault();if (librarySaving) return;
    if (!input.value.trim()) { note.textContent = "Enter a title.";input.focus();return; }
    librarySaving = true;save.disabled = true;cancel.disabled = true;input.disabled = true;$("editLibraryBtn").disabled = true;note.textContent = "Saving…";
    try {
      const data = await saveHymnLibraryChange({ action: "rename", hymnId: h.id, title: input.value });
      hymnLibraryState[h.id] = { ...hymnLibraryState[h.id], title: data.title };
      $("libraryEditStatus").textContent = "Title saved.";
      librarySaving = false;renderLibrary();
    } catch (error) { note.textContent = error.message || "Could not save this title."; }
    finally { librarySaving = false;save.disabled = false;cancel.disabled = false;input.disabled = false;$("editLibraryBtn").disabled = false; }
  });
  form.append(label, save, cancel, note);link.hidden = true;button.hidden = true;item.prepend(form);input.focus();input.select();
}
$("editLibraryBtn").addEventListener("click", () => {
  if (!canEdit || librarySaving) return;
  editingLibrary = !editingLibrary;$("libraryEditStatus").textContent = "";renderLibrary();
});
async function saveHymnLibraryChange(change) {
  const response = await fetch("/api/library/hymn-state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Could not save the library change.");
  return data;
}
function renderRemovedHymns(query) {
  const panel = $("removedHymnsPanel"), list = $("removedHymnList");
  if (!panel || !list) return;
  const removed = seasonServices.flatMap(service => service.hymns.filter(h => hymnLibraryState[h.id]?.removed && (!selectedFolder || isDoxology(h, service)) && displayHymnName(h).toLocaleLowerCase().includes(query)).map(h => ({ h, service })));
  panel.hidden = !canEdit || !editingLibrary || !removed.length;
  panel.open = showRemovedHymns;
  $("removedHymnsSummary").textContent = "Removed hymns (" + removed.length + ")";
  list.replaceChildren();
  for (const { h, service } of removed) {
    const card = document.createElement("article");
    card.className = "hymn-card removed-hymn-card";
    const link = document.createElement("a");
    link.className = "hymn-card-link";
    link.href = "#/hymn/" + h.id;
    const title = document.createElement("strong");
    title.textContent = displayHymnName(h);
    const detail = document.createElement("span");
    detail.textContent = service.name;
    link.append(title, detail);
    const restore = document.createElement("button");
    restore.className = "hymn-restore-button";
    restore.type = "button";
    restore.textContent = "Restore";
    restore.addEventListener("click", async () => {
      try {
        await saveHymnLibraryChange({ action: "restore", hymnId: h.id });
        hymnLibraryState[h.id] = { ...(hymnLibraryState[h.id] || {}), removed: false };
        renderLibrary();
      } catch (error) { alert(error.message || "Could not restore this hymn."); }
    });
    card.append(link, restore);
    list.append(card);
  }
  panel.onToggle = () => { showRemovedHymns = panel.open; };
}
function renderHazzatPages(h) {
  const score = document.createElement("div");
  score.className = "hazzat-score hazzat-image-score";
  let position = 0;
  for (const page of h.hazzatPages || []) {
    const frame = document.createElement("div");
    frame.className = "hazzat-image-page";
    const image = document.createElement("img");
    image.src = page.imageUrl;
    image.alt = "Hazzat score page " + (page.page + 1);
    image.loading = page.page > 1 ? "lazy" : "eager";
    frame.append(image);
    for (const line of page.lines || []) {
      const lineIndex = position++;
      const stack = document.createElement("button");
      stack.type = "button";
      stack.className = "hazzat-stack hazzat-image-stack";
      stack.dataset.position = String(lineIndex);
      stack.style.top = (line.top * 100) + "%";
      stack.style.height = (line.height * 100) + "%";
      stack.classList.toggle("timed", Number.isFinite(h.hazzatLineTimings?.[lineIndex]));
      stack.classList.toggle("marking", aligning);
      stack.classList.toggle("next-to-mark", aligning && alignmentKey === "hazzatLineTimings" && alignmentCursor === lineIndex);
      stack.setAttribute("aria-label", "Hazzat stack " + (lineIndex + 1) + (Number.isFinite(h.hazzatLineTimings?.[lineIndex]) ? ", " + stamp(h.hazzatLineTimings[lineIndex]) : ""));
      const useStack = () => {
        if (aligning) { activateTiming(h, "hazzatLineTimings", lineIndex); return; }
        playFrom(h.hazzatLineTimings?.[lineIndex], "hazzat", "This stack has no timing yet.");
      };
      stack.addEventListener("click", useStack);
      stack.addEventListener("keydown", event => {
        if (["Enter", " "].includes(event.key) && !(aligning && event.key === " ")) { event.preventDefault(); useStack(); }
      });
      frame.append(stack);
    }
    score.append(frame);
  }
  h.hazzatGroupCount = 0;
  h.hazzatLineCount = position;
  return score;
}
function hazzatHitTokens(text) {
  // Dots separate stacks even when the source omits whitespace.
  // Keep punctuation and repeat endings attached to their preceding stack.
  return text.split(/(\s+)/u).flatMap(part => part.split(/(?<=\.)(?=[^\s).])/u));
}
function expandHazzatTimings(values, counts) {
  return counts.flatMap((count, index) => [values?.[index] ?? null, ...Array(count - 1).fill(null)]);
}
function migrateHazzatHitBoxes(h, html, counts) {
  const marker = "<!-- hazzat-hit-boxes:v2 -->";
  if (html.includes(marker) || h.id === "annual/liturgy-of-the-word/al-el-qorban" || counts.every(n => n === 1)) return;
  const starts = [0];
  for (const count of counts) starts.push(starts.at(-1) + count);
  h.hazzatTimings = expandHazzatTimings(h.hazzatTimings, counts);
  h.repeatSections = (h.repeatSections || []).map(section => {
    if (section.key !== "hazzatTimings") return section;
    const { startIndex, endIndex } = section;
    if (starts[startIndex] === undefined || starts[endIndex + 1] === undefined) return section;
    return { ...section, startIndex: starts[startIndex], endIndex: starts[endIndex + 1] - 1,
      passes: section.passes.map(values => expandHazzatTimings(values, counts.slice(startIndex, endIndex + 1))) };
  });
  // Persist the index format with the notation on the next ordinary editor save.
  h.notationHtml = html + marker;
}
function safeHazzat(html, h) {
  const source = new DOMParser().parseFromString("<div>" + html + "</div>", "text/html").body.firstElementChild;
  const counts = [...source.querySelectorAll(".HazzatFont, .HazzatVFont")].flatMap(span =>
    (span.textContent || "").split(/\s+/u).filter(Boolean).map(token => hazzatHitTokens(token).filter(Boolean).length));
  migrateHazzatHitBoxes(h, html, counts);
  const output = document.createElement("div");
  output.className = "hazzat-score";
  let index = 0;
  const markSizes = [];
  const noteRuns = [];
  const noteSymbols = [];
  let line = document.createElement("div");
  line.className = "hazzat-line";
  output.append(line);
  const walk = (node, parent) => {
    const target = parent === output ? line : parent;
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(document.createTextNode(node.textContent));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const name = node.tagName.toLowerCase();
    if (name === "br") {
      line = document.createElement("div");
      line.className = "hazzat-line";
      output.append(line);
      return;
    }
    const className = node.classList.contains("HazzatFont") ? "HazzatFont"
      : node.classList.contains("HazzatVFont") ? "HazzatVFont"
      : node.classList.contains("CopticFont") ? "CopticFont"
      : node.classList.contains("EnglishFont") ? "EnglishFont"
      : node.classList.contains("ArabicFont") ? "ArabicFont" : "";
    const tag = ["span", "div", "b", "i"].includes(name) ? name : "span";
    const element = document.createElement(tag);
    if (className) element.className = className;
    for (const child of node.childNodes) walk(child, element);
    if (className === "HazzatFont" || className === "HazzatVFont") {
      for (const token of hazzatHitTokens(element.textContent || "", h.id)) {
        if (!token) continue;
        if (/^\s+$/u.test(token)) { target.append(document.createTextNode(token)); continue; }
        const mark = document.createElement("button");
        const position = index++;
        markSizes[position] = token.replace(/[.\s]/gu, "").length || 1;
        mark.type = "button";
        mark.dataset.position = String(position);
        mark.className = "hazza-mark" + (Number.isFinite(h.hazzatTimings?.[position]) ? " timed" : "") + (h.hazzatNoteTimings?.[position]?.some?.(Number.isFinite) ? " notes-timed" : "") + (aligning ? " marking" : "");
        mark.setAttribute("aria-label", "Hazzat passage " + (position + 1) + (Number.isFinite(h.hazzatTimings?.[position]) ? ", " + stamp(h.hazzatTimings[position]) : ""));
        const glyphs = document.createElement("span");
        glyphs.className = className;
        glyphs.textContent = token;
        if (className === "HazzatFont") ({ runs: noteRuns[position], symbols: noteSymbols[position] } = hazzatNotes(token));
        mark.append(glyphs);
        mark.addEventListener("click", () => {
          if (!aligning && Number.isFinite(h.hazzatTimings?.[position])) practiceFrom(h, position, h.hazzatTimings[position]);
          if (!aligning && !Number.isFinite(h.hazzatTimings?.[position])) {
            const filled = fillTimingGaps(h.hazzatTimings || [], h.hazzatMarkSizes)[position];
            if (Number.isFinite(filled)) { practiceFrom(h, position, filled); playFrom(filled, "hazzat"); return; }
            showPlayer("hazzat");
            setHelp("This passage has no timing yet. You can play the recording from the controls.");
            return;
          }
          activateTiming(h, "hazzatTimings", position);
        });
        target.append(mark);
      }
    } else target.append(element);
  };
  for (const child of source.childNodes) walk(child, output);
  h.hazzatMarkSizes = markSizes;
  h.hazzatNoteRuns = noteRuns;
  h.hazzatNoteCounts = noteRuns.map(runs => runs?.length || 0);
  h.hazzatNoteSymbols = noteSymbols;
  const rows = [...output.children];
  output.replaceChildren();
  const stacks = [];
  let stack = null;
  for (const row of rows) {
    if (!row.textContent.trim()) { stack = null; continue; }
    if (!stack) {
      stack = document.createElement("div");
      stack.className = "hazzat-stack";
      output.append(stack);
      stacks.push(stack);
    }
    stack.append(row);
  }
  stacks.forEach((box, stackIndex) => {
    box.dataset.position = String(stackIndex);
    box.classList.toggle("timed", Number.isFinite(h.hazzatLineTimings?.[stackIndex]));
    box.classList.toggle("marking", aligning);
    box.setAttribute("role", "button");
    box.setAttribute("tabindex", "0");
    box.setAttribute("aria-label", "Hazzat stack " + (stackIndex + 1));
    const useStack = () => {
      if (aligning) { activateTiming(h, "hazzatLineTimings", stackIndex); return; }
      const start = Number.isFinite(h.hazzatLineTimings?.[stackIndex])
        ? h.hazzatLineTimings[stackIndex]
        : [...box.querySelectorAll(".hazza-mark")]
            .map(mark => h.hazzatTimings?.[Number(mark.dataset.position)])
            .find(Number.isFinite);
      playFrom(start, "hazzat", "This stack has no timing yet.");
    };
    box.playFromStart = useStack;
    box.addEventListener("click", event => {
      if (event.target.closest(".hazza-mark")) return;
      useStack();
    });
    box.addEventListener("keydown", event => {
      if (event.target !== box || !["Enter", " "].includes(event.key)) return;
      if (aligning && event.key === " ") return;
      event.preventDefault();
      useStack();
    });
  });
  tagHazzatLetters(output);
  h.hazzatGroupCount = index;
  h.hazzatLineCount = stacks.length;
  return output;
}
// In Hazzat notation a syllable is written just before the marks it is sung on ({vio}[cd.xx]{m}[.]),
// so each run of letters lights up with the marks that follow it. Marks that open a line before any
// letter are the previous syllable carried over the line break. Letters after a line's last mark
// (with no marks of their own) go with that last mark.
function tagHazzatLetters(score) {
  for (const stack of score.querySelectorAll(".hazzat-stack")) {
    const groups = [];
    let group = null;
    for (const line of stack.querySelectorAll(".hazzat-line")) {
      let lineLast;
      const lineGroups = [];
      for (const node of line.querySelectorAll(".hazza-mark, .CopticFont")) {
        if (node.classList.contains("hazza-mark")) {
          const position = Number(node.dataset.position);
          if (group) { group.first ??= position; group.last = position; }
          lineLast = position;
          continue;
        }
        if (node.closest(".hazza-mark") || !node.textContent.trim()) continue;
        if (!group || group.first !== undefined) { groups.push(group = { letters: [] }); lineGroups.push(group); }
        group.letters.push(node);
      }
      for (const trailing of lineGroups) {
        if (trailing.first !== undefined || lineLast === undefined) continue;
        trailing.first = trailing.last = lineLast;
        if (trailing === group) group = null; // finished; the next line's marks are not its
      }
    }
    for (const { letters, first, last } of groups) {
      if (first === undefined) continue;
      for (const letter of letters) {
        letter.classList.add("hazza-letter");
        letter.dataset.firstMark = String(first);
        letter.dataset.lastMark = String(last);
        // tapping a syllable does what tapping its first hazza does: select it and play from there
        letter.setAttribute("role", "button");
        letter.tabIndex = 0;
        const useMark = event => {
          if (aligning) return;
          const mark = score.querySelector('.hazza-mark[data-position="' + first + '"]');
          if (!mark) return;
          event.stopPropagation();
          event.preventDefault();
          mark.click();
        };
        letter.addEventListener("click", useMark);
        letter.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") useMark(event); });
      }
    }
  }
}
function playFrom(start, kind = "hazzat", unavailable = "This part has no timing yet.") {
  showPlayer(kind);
  const player = players[kind];
  if (!Number.isFinite(start) || !player.src) { setHelp(player.src ? unavailable : "No recording is attached to this section yet.", kind); return; }
  if (chooseRepeatPoint(start, kind)) return;
  clipEnd = null;
  const range = recordingRange(current(), kind);
  playAtTime(kind, Math.max(range.start, Math.min(start, range.end || start)));
}
// The hazza a reader tapped while practising: it stays selected, and "Replay from hazza" goes back to it.
let practiceMark = null;
function practiceFrom(h, position, start) {
  practiceMark = { hymnId: h.id, position, start };
  flashPracticeMark();
  updatePracticeControl();
}
// The chosen hazza flashes a gold outline that fades out, so it never stays in the way.
function flashPracticeMark() {
  for (const mark of $("readerContent").querySelectorAll(".hazza-mark.practice-start")) mark.classList.remove("practice-start");
  const mark = practiceMark && $("readerContent").querySelector('.hazza-mark[data-position="' + practiceMark.position + '"]');
  if (!mark) return;
  void mark.offsetWidth; // restart the fade
  mark.classList.add("practice-start");
}
function updatePracticeControl() {
  const button = $("replayFromBtn");
  if (button) button.hidden = !(practiceMark && !aligning && view === "hazzat" && practiceMark.hymnId === current()?.id);
}
function renderReader() {
  updatePracticeControl();
  const h = current();
  const content = $("readerContent");
  content.replaceChildren();
  content.classList.toggle("completed-hymn", Boolean(h && (h.projectStatus === "complete" || completedProjects.has(h.id))));
  const sourcePanel = $("sourcePanel");
  sourcePanel.replaceChildren();
  sourcePanel.hidden = true;
  if (!h) {
    hidePlayer();
    $("hymnCategory").textContent = "Season";
    $("hymnTitle").textContent = seasonIndex.find(s => s.id === selectedSeason)?.name || "Season";
    $("hymnSubtitle").textContent = "No hymn selected.";
    $("timingBtn").disabled = $("exportBtn").disabled = true;
    $("alignStatus").textContent = "Choose a hymn";
    return;
  }
  $("timingBtn").disabled = $("exportBtn").disabled = false;
  const section = seasonServices.find(service => service.hymns.includes(h));
  $("hymnCategory").textContent = section && h.season ? sectionName(h.season, section.id).replace(/^Recordings · /u, "") : h.category || "Hymn";
  $("hymnTitle").textContent = displayHymnName(h);
  const englishText = hymnText(h);
  const copticText = hymnCopticText(h);
  const notation = hazzatHtml(h);
  const hasWords = Boolean(englishText.trim() || copticText.trim());
  const hasHazzat = Boolean(h.hazzatPages?.length || (notation || "").replace(/<[^>]*>/gu, "").replace(/&nbsp;/giu, " ").trim() || (typeof h.hazzat === "string" && h.hazzat.trim()));
  const hasRecording = Object.keys(players).some(kind => audioFor(h, kind));
  const editing = canEdit && workspace.classList.contains("editing");
  // The editor chooses which views a hymn offers; while editing, every view it has stays open.
  const viewsChoice = hymnLibraryState[h.id]?.views;
  const offerWords = hasWords && (editing || viewsChoice !== "hazzat" || !hasHazzat);
  const offerHazzat = hasHazzat && (editing || viewsChoice !== "text" || !hasWords);
  if (openingViewPending) {
    const opening = openingView(hasHazzat, copticText, englishText);
    view = opening.view;
    if (opening.textLanguage) textLanguage = opening.textLanguage;
  }
  if (view === "words" && !offerWords) view = offerHazzat ? "hazzat" : "recording";
  else if (view === "hazzat" && !offerHazzat) view = offerWords ? "words" : "recording";
  else if (view === "recording" && (hasWords || hasHazzat)) view = hasWords ? "words" : "hazzat";
  if (view === "recording") aligning = false;
  $("hymnSubtitle").textContent = !hasWords && !hasHazzat
    ? editing && hasRecording ? "Recording available. Words and Hazzat have not been added yet." : "Words and Hazzat have not been added yet."
    : hasRecording ? editing ? "Play from the top, or tap a timed part to start there. The current part lights up as it plays." : "Tap a timed part to listen. The current part lights up as it plays." : "";
  $("readerToolbar").hidden = !hasWords && !hasHazzat;
  $("wordsTab").hidden = !offerWords;
  $("hazzatTab").hidden = !offerHazzat;
  // The Text | Hazzat switch only shows on a hymn that offers both.
  $("wordsTab").parentElement.hidden = !(offerWords && offerHazzat);
  fillHymnSettings(h);
  $("wordsTab").classList.toggle("active", view === "words");
  $("hazzatTab").classList.toggle("active", view === "hazzat");
  $("wordsTab").setAttribute("aria-selected", String(view === "words"));
  $("hazzatTab").setAttribute("aria-selected", String(view === "hazzat"));
  // The words that play along are Coptic when it's shown, otherwise English.
  const copticShown = copticText.trim() && shownLanguages.coptic, englishShown = englishText.trim() && shownLanguages.english;
  if (!aligning) textLanguage = copticShown ? "coptic" : englishShown ? "english" : copticText.trim() ? "coptic" : "english";
  if (textLanguage === "english" && !englishText.trim()) textLanguage = "coptic";
  if (textLanguage === "coptic" && !copticText.trim()) textLanguage = "english";
  const arabicAvailable = hymnArabicText(h).split("\n").some(line => line.trim());
  const chips = { coptic: Boolean(copticText.trim()), copticEnglish: Boolean(copticText.trim()), english: Boolean(englishText.trim()), arabic: arabicAvailable };
  for (const [language, present] of Object.entries(chips)) {
    const chip = $(language + "LanguageBtn");
    chip.hidden = !present;
    chip.setAttribute("aria-pressed", String(Boolean(shownLanguages[language])));
    chip.disabled = language === "copticEnglish" && !shownLanguages.coptic;
  }
  $("textLanguageWrap").hidden = view !== "words" || Object.values(chips).filter(Boolean).length < 2;
  $("hazzatRecordingLabel").textContent = hasHazzat ? "Hazzat recording" : "Recording";
  showPlayer(visiblePlayerKind(h));
  if (view === "hazzat") {
    const html = notation;
    if (h.hazzatPages?.length) content.append(renderHazzatPages(h));
    else if (html) content.append(safeHazzat(html, h));
    else if (h.hazzat) {
      const notes = document.createElement("div");
      notes.className = "hazzat-content";
      notes.textContent = h.hazzat;
      content.append(notes);
    } else {
      const message = document.createElement("p");
      message.className = "note-empty";
      message.textContent = "Hazzat notation is not available for this hymn.";
      content.append(message);
    }
    if (hasHazzat) {
      const attribution = document.createElement("p");
      attribution.className = "hazzat-attribution";
      attribution.append("Hazzat sourced from ");
      const source = document.createElement("a");
      source.href = "https://hazzat.com";
      source.textContent = "hazzat.com";
      attribution.append(source);
      content.append(attribution);
    }
  } else if (view === "words") {
    if (!englishText.trim() && !copticText.trim()) {
      const message = document.createElement("p");
      message.className = "note-empty";
      message.textContent = "Hymn words have not been added yet.";
      content.append(message);
      updateStatus();
      refreshAlignmentTarget();
      updateKaraoke();
      return;
    }
    const block = document.createElement("div");
    block.className = "word-line words-grid";
    const englishLines = englishText.split("\n");
    const copticLines = copticText.split("\n");
    const choice = textLanguage;
    // Arabic comes from the library text, paragraph by paragraph; show it only while it still lines up.
    const arabicLines = hymnArabicText(h).split("\n");
    const lineCount = Math.max(englishLines.length, copticLines.length);
    // An editor's own Arabic is shown line by line; library Arabic only while it still lines up.
    const hasArabic = arabicLines.some(line => line.trim()) && (Boolean(h.arabicTextOverride) || arabicLines.length === lineCount);
    const available = [copticText.trim() && "coptic", englishText.trim() && "english", hasArabic && "arabic"].filter(Boolean);
    let columns = available.filter(column => shownLanguages[column]);
    if (!columns.length) columns = available.slice(0, 1);
    const showCopticEnglish = columns.includes("coptic") && shownLanguages.copticEnglish;
    const columnTemplate = columns.map(column => column === "coptic" ? "minmax(0,1.25fr)" : "minmax(0,1fr)").join(" ");
    block.style.setProperty("--word-columns", columnTemplate);
    const head = document.createElement("div");
    head.className = "words-columns-head";
    head.setAttribute("aria-hidden", "true");
    head.style.setProperty("--word-columns", columnTemplate);
    for (const column of columns) {
      const label = document.createElement("span");
      label.className = "words-column-label words-column-" + column;
      label.textContent = column === "coptic" ? (showCopticEnglish ? "Coptic · Coptic English" : "Coptic") : column === "english" ? "English" : "Arabic";
      head.append(label);
    }
    if (columns.length > 1) content.append(head);
    const staticCell = (line, language) => {
      const cell = document.createElement("div");
      cell.className = "word-cell word-cell-" + language;
      if (language === "coptic" && h.textEncoding === "unicode") cell.classList.add("coptic-unicode");
      cell.lang = language === "coptic" ? "cop" : language === "arabic" ? "ar" : "en";
      if (language === "arabic") cell.dir = "rtl";
      if (language === "coptic" && showCopticEnglish) {
        const sounded = copticEnglishWords(h, staticLineIndex, line);
        words(line).forEach((word, index) => {
          const stack = document.createElement("span");
          stack.className = "word-stack";
          const glyphs = document.createElement("span");
          glyphs.textContent = word;
          const english = document.createElement("span");
          english.className = "word-ce"; english.lang = "en"; english.textContent = sounded[index] || "";
          stack.append(glyphs, english);
          cell.append(stack, " ");
        });
      } else cell.textContent = line.trim();
      return cell;
    };
    let staticLineIndex = 0;
    let englishIndex = 0;
    let copticIndex = 0;
    const addRow = (holder, line, language, firstWord, otherFirstWord, lineIndex) => {
      const key = language === "coptic" ? "copticTimings" : "timings";
      const row = document.createElement("div");
      row.className = "word-row" + (language === "coptic" ? " coptic-row" : "");
      if (language === "coptic" && h.textEncoding === "unicode") row.classList.add("coptic-unicode");
      row.lang = language === "coptic" ? "cop" : "en";
      row.dataset.position = String(firstWord);
      let index = firstWord;
      const sounded = language === "coptic" && showCopticEnglish ? copticEnglishWords(h, lineIndex, line) : null;
      if (sounded) row.classList.add("with-coptic-english");
      for (const word of words(line)) {
        const position = index++;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.position = String(position);
        button.className = "word" + (Number.isFinite(h[key]?.[position]) ? " timed" : "") + (aligning ? " marking" : "");
        button.textContent = word;
        button.setAttribute("aria-label", language + " " + word + (Number.isFinite(h[key]?.[position]) ? ", " + stamp(h[key][position]) : ""));
        button.addEventListener("click", () => {
          if (!aligning && !Number.isFinite(h[key]?.[position])) {
            playFrom(undefined, language, "This word has no timing yet.");
            return;
          }
          activateTiming(h, key, position);
        });
        if (sounded) {
          // Coptic English sits under its Coptic word.
          const stack = document.createElement("span");
          stack.className = "word-stack";
          const english = document.createElement("span");
          english.className = "word-ce"; english.lang = "en"; english.setAttribute("aria-hidden", "true");
          english.textContent = sounded[position - firstWord] || "";
          stack.append(button, english);
          row.append(stack, document.createTextNode(" "));
        } else row.append(button, document.createTextNode(" "));
      }
      if (index === firstWord) return;
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      row.setAttribute("aria-label", language + " text line " + (lineIndex + 1));
      row.classList.toggle("timed", Number.isFinite(h[key]?.[firstWord]));
      const playLine = () => {
        if (aligning) { activateTiming(h, key, firstWord); return; }
        const start = h[key]?.[firstWord];
        playFrom(start, language, "This line has no timing yet.");
      };
      row.addEventListener("click", event => { if (!event.target.closest(".word")) playLine(); });
      row.addEventListener("keydown", event => {
        if (event.target !== row || !["Enter", " "].includes(event.key)) return;
        if (aligning && event.key === " ") return;
        event.preventDefault();
        playLine();
      });
      holder.append(row);
    };
    for (let i = 0; i < lineCount; i++) {
      const englishLine = englishLines[i] || "";
      const copticLine = copticLines[i] || "";
      const lines = { coptic: copticLine, english: englishLine, arabic: hasArabic ? arabicLines[i] || "" : "" };
      const pair = document.createElement("div");
      pair.className = "bilingual-pair";
      if (columns.some(column => lines[column].trim())) {
        // The language chosen above is the one that plays along; the others sit beside it as plain text.
        staticLineIndex = i;
        for (const column of columns) {
          if (column === choice && lines[column].trim()) addRow(pair, lines[column], column, column === "coptic" ? copticIndex : englishIndex, column === "coptic" ? englishIndex : copticIndex, i);
          else pair.append(staticCell(lines[column], column));
        }
        block.append(pair);
      }
      englishIndex += words(englishLine).length;
      copticIndex += words(copticLine).length;
    }
    content.append(block);
  } else if (!editing || !hasRecording) {
    const message = document.createElement("p");
    message.className = "note-empty";
    message.textContent = "Words and Hazzat have not been added yet.";
    content.append(message);
  }
  updateStatus();
  refreshAlignmentTarget();
  updateKaraoke();
  updateRepeatAlignmentControl();
  renderRepeatSections();
}
function updateStatus() {
  const h = current();
  if (!h) return;
  const countTimed = (key, total) => Array.from({ length: total }, (_, i) => h[key]?.[i]).filter(Number.isFinite).length;
  $("alignBtn").disabled = view === "recording";
  if (view === "recording") {
    $("alignStatus").textContent = "Add words or Hazzat to begin aligning";
  } else if (view === "hazzat") {
    const passages = h.hazzatGroupCount || 0;
    const stacks = h.hazzatLineCount || 0;
    $("alignStatus").textContent = countTimed("hazzatTimings", passages) + " of " + passages + " passages timed · " + countTimed("hazzatLineTimings", stacks) + " of " + stacks + " stacks";
  } else {
    const english = words(hymnText(h)).length;
    const coptic = words(hymnCopticText(h)).length;
    $("alignStatus").textContent = "English " + countTimed("timings", english) + " of " + english + " words" + (coptic ? " · Coptic " + countTimed("copticTimings", coptic) + " of " + coptic + " words" : "");
  }
  $("alignBtn").textContent = aligning ? "Finish aligning" : "Start aligning";
  globalThis.NoteTapping?.refresh?.();
}
function activateTiming(h, key, index) {
  const kind = key === "timings" ? "english" : key === "copticTimings" ? "coptic" : "hazzat";
  if (aligning && alignmentBounds && (key !== alignmentBounds.key || index < alignmentBounds.start || index > alignmentBounds.end)) {
    setHelp("This repeat alignment is limited to the selected part of the hymn.", kind);
    return;
  }
  const wasHidden = $("recordingGrid").hidden || $("recordingGrid").querySelector('[data-recording-section="' + kind + '"]').hidden;
  showPlayer(kind);
  const player = players[kind];
  if (aligning) {
    if (!player.src || !Number.isFinite(player.currentTime)) { setHelp("Choose this section’s recording before marking it.", kind); return; }
    if (wasHidden || player.paused) { setHelp("Play this recording, then tap the part again when it begins.", kind); return; }
    h[key] ||= [];
    if (repeatPass && key !== repeatPass.key) { setHelp("Mark the selected repeat parts only.", kind); return; }
    markTiming(h, key, index, heardTime(player));
    alignmentScope = view === "words" ? textLanguage : "hazzat";
    alignmentKey = key;
    alignmentCursor = index + 1;
    markUnsaved();
    renderReader();
    focusAlignmentTarget();
    return;
  }
  const start = h[key]?.[index];
  if (!Number.isFinite(start)) { setHelp("This passage has no timing yet. Use Align recording to mark it.", kind); return; }
  playFrom(start, kind);
}
async function loadSeason(id, sequence) {
  if (id !== selectedSeason) $("search").value = "";
  selectedSeason = id;
  aligning = false;
  hidePlayer();
  clipEnd = null;
  $("hymnList").textContent = "Loading hymns…";
  try {
    if (!seasonCache.has(id)) {
      let services = [];
      if (seasonIndex.some(season => season.id === id)) {
        const catalog = await loadSeasonAsset(id);
        services = catalog.map(service => ({ ...service, hymns: (service.hymns || []).map(hymn => ({ ...hymn })) }));
      }
      if (id === "annual") services.sort((a, b) => Number(b.id === "midnight-psalmody-4") - Number(a.id === "midnight-psalmody-4"));
      for (const service of services) {
        service.hymns = service.hymns.map(hymn => ({
          ...hymn, id: id + "/" + service.id + "/" + hymn.id,
          category: service.name, season: id, source: hymn.source || "Hazzat", timings: [], copticTimings: [], hazzatTimings: [], hazzatLineTimings: []
        }));
      }
      const albums = new Map();
      for (const track of extraRecordings(id)) {
        const album = track.album || "Other recordings";
        if (!albums.has(album)) albums.set(album, []);
        albums.get(album).push(track);
      }
      for (const [album, tracks] of albums) {
        const serviceId = "recordings-" + shortSlug(album) + "-" + shortHash(album);
        services.push({
          id: serviceId,
          name: "Recordings · " + album,
          hymns: tracks.map(track => ({
            id: id + "/" + serviceId + "/" + shortSlug(track.title) + "-" + shortHash(track.url),
            name: track.title, category: "Recordings · " + album, season: id,
            source: "Tasbeha", trackMeta: track, recordingUrl: track.url,
            timings: [], copticTimings: [], hazzatTimings: [], hazzatLineTimings: []
          }))
        });
      }
      const customCategories = customCategoriesForSeason(id);
      for (const category of customCategories) {
        if (!services.some(service => service.id === category.id)) services.push({ id: category.id, name: category.name, hymns: [] });
      }
      for (const customHymn of customHymnsForSeason(id)) {
        const hymn = applyCustomProject(customHymn);
        let service = services.find(item => item.id === hymn.category);
        if (!service) { service = { id: hymn.category, name: hymn.category, hymns: [] }; services.push(service); }
        service.hymns.push(hymn);
      }
      seasonCache.set(id, services);
    }
    if (sequence !== routeSequence) return false;
    seasonServices = seasonCache.get(id);
    renderLibrary();
    $("backToHymns").href = selectedFolder ? "#/folder/annual/doxologies" : "#/season/" + id;
    $("backToHymns").textContent = selectedFolder ? "← Doxologies" : "← Hymns";
    return true;
  } catch {
    $("hymnList").textContent = "Could not load this season. Try again.";
    return false;
  }
}
function selectHymn(id) {
  globalThis.AlignmentReview?.leave();
  resetRepeat();
  selectedId = id;
  openingViewPending = true;
  aligning = false;
  clipEnd = null;
  hidePlayer();
  const h = current();
  $("textInput").value = h?.textOverride || "";
  $("copticInput").value = h?.copticTextOverride || "";
  $("arabicInput").value = h?.arabicTextOverride || "";
  $("copticEnglishInput").value = h?.copticEnglishOverride || "";
  $("notationInput").value = notationForEditor(h?.notationHtml || "");
  const track = h && (h.trackMeta || chosenAudio.get(h.id) || audioMatches[h.id]);
  for (const kind of Object.keys(players)) setPlayerSource(h, kind);
  renderRecordingPicker(h, track);
  $("projectState").textContent = "Checking saved project…";
  renderReader();
  if (h) void loadProject(h);
}
function showScreen(name) {
  $("seasonsView").hidden = name !== "seasons";
  $("hymnsView").hidden = name !== "hymns";
  $("projectsView").hidden = name !== "projects";
  $("updatesView").hidden = name !== "updates";
  $("syncView").hidden = name !== "sync";
  $("pageView").hidden = name !== "page";
  $("readerView").hidden = name !== "reader";
  if (name !== "reader") {
    hidePlayer();
    clipEnd = null;
    aligning = false;
    workspace.classList.remove("editing");
    $("timingLabel").textContent = "Edit hymn";
  }
  window.scrollTo(0, 0);
}
// Address changes before the library has loaded are handled once it has (load calls route itself).
let routeReady = false;
async function route() {
  if (!routeReady) return;
  const sequence = ++routeSequence;
  editingLibrary = false;
  $("libraryEditStatus").textContent = "";
  if (autosaveTimer && current()?.dirty) {
    const pending = current();
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    void saveDraft(pending);
  }
  const path = decodeURIComponent(location.hash.slice(2));
  const requestedSeason = path.startsWith("season/") ? path.slice(7) : path.startsWith("hymn/") || path.startsWith("folder/") ? path.split("/")[1] : null;
  if (!canEdit && requestedSeason && !seasonIsPublic(requestedSeason)) {
    location.hash = "#/seasons";
    showScreen("seasons");
    return;
  }
  if (!path || path === "seasons") { showScreen("seasons"); globalThis.UpdateLog?.refreshHome(); return; }
  if (path === "projects") {
    if (!canEdit) { location.hash = "#/seasons"; return; }
    showScreen("projects");
    await loadProjects();
    return;
  }
  if (path === "sync" || path.startsWith("sync/")) {
    if (!canEdit || !customLibrary.liveSync) { location.hash = "#/seasons"; return; }
    showScreen("sync");
    await globalThis.LiveSync?.show(path.slice(5));
    return;
  }
  if (path === "updates" || path === "updates/pending") {
    if (path === "updates/pending" && !canEdit) { location.hash = "#/updates"; return; }
    showScreen("updates");
    await globalThis.UpdateLog?.show(path === "updates/pending");
    return;
  }
  if (path === "folder/annual/doxologies") {
    selectedFolder = "doxologies";$("search").value = "";
    if (await loadSeason("annual", sequence) && sequence === routeSequence) showScreen("hymns");
    return;
  }
  if (path.startsWith("season/")) {
    if (selectedFolder) $("search").value = "";
    selectedFolder = null;
    const id = path.slice(7);
    if (!allSeasons().some(s => s.id === id)) { location.hash = "#/seasons"; return; }
    if (await loadSeason(id, sequence) && sequence === routeSequence) showScreen("hymns");
    return;
  }
  if (path.startsWith("hymn/")) {
    const id = path.slice(5);
    const season = id.split("/")[0];
    if (season !== "annual") selectedFolder = null;
    if (!allSeasons().some(s => s.id === season)) { location.hash = "#/seasons"; return; }
    if (!(await loadSeason(season, sequence)) || sequence !== routeSequence) return;
    if (!allHymns().some(h => h.id === id)) { location.hash = "#/season/" + season; return; }
    selectHymn(id);
    showScreen("reader");
    const pushLink = $("pushHymnBtn");
    pushLink.hidden = !(canEdit && customLibrary.liveSync);
    pushLink.href = "#/sync/" + encodeURIComponent(selectedId || "");
    return;
  }
  if (globalThis.SitePages?.route(path)) return;
  location.hash = "#/seasons";
}
function renderRecordingPicker(h, selected) {
  for (const kind of Object.keys(players)) {
    const picker = playerElement(kind, "RecordingPicker");
    picker.replaceChildren(new Option("Choose a recording", ""));
    if (!h) continue;
    const tracks = recordingsBySeason[h.season] || [];
    for (const track of tracks) picker.add(new Option(track.title + " · " + track.album, track.url));
    if (kind === "hazzat" && selected && !tracks.some(track => track.url === selected.url)) picker.add(new Option(selected.title + " · " + selected.album, selected.url));
    const url = audioFor(h, kind);
    if (url && !tracks.some(track => track.url === url)) picker.add(new Option("Saved or uploaded recording", url));
    picker.value = url;
  }
}
function markUnsaved() {
  const h = current();
  if (!h || !canEdit) return;
  h.dirty = true;
  h.editVersion = (h.editVersion || 0) + 1;
  $("projectState").textContent = "Saving changes online…";
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { autosaveTimer = null; void saveDraft(h); }, 1000);
}
function applyProject(h, project) {
  h.dirty = false;
  if (project.status === "complete") completedProjects.add(h.id);
  else completedProjects.delete(h.id);
  renderSeasons();
  renderLibrary();
  h.timings = project.timings || [];
  h.copticTimings = project.copticTimings || [];
  h.hazzatTimings = project.hazzatTimings || [];
  h.hazzatLineTimings = project.hazzatLineTimings || [];
  h.hazzatNoteTimings = project.hazzatNoteTimings || [];
  h.recordingUrl = project.recordingUrl || "";
  h.englishRecordingUrl = project.englishRecordingUrl || "";
  h.copticRecordingUrl = project.copticRecordingUrl || "";
  h.notationHtml = project.notationHtml || "";
  h.textOverride = project.textContent || "";
  h.copticTextOverride = project.copticText || "";
  h.arabicTextOverride = project.arabicText || "";
  h.copticEnglishOverride = project.copticEnglishText || "";
  h.notationKey = project.notationKey || "";
  h.repeatSections = project.repeatSections || [];
  h.recordingClips = project.recordingClips || {};
  h.hazzatPages = project.hazzatPages || [];
  h.projectStatus = project.status;
  if (h.id !== selectedId) return;
  $("textInput").value = h.textOverride;
  $("copticInput").value = h.copticTextOverride;
  $("arabicInput").value = h.arabicTextOverride;
  $("copticEnglishInput").value = h.copticEnglishOverride;
  $("notationInput").value = notationForEditor(h.notationHtml);
  renderClipControls(h);
  for (const kind of Object.keys(players)) if (players[kind].getAttribute("src") !== audioFor(h, kind)) setPlayerSource(h, kind);
  const track = h.trackMeta || chosenAudio.get(h.id) || audioMatches[h.id];
  renderRecordingPicker(h, track);
  $("projectState").textContent = project.status === "complete" ? "Complete and ready for listeners" : "Draft saved online";
  renderReader();
  if (canEdit) void globalThis.AlignmentReview?.load(h);
}
async function loadProject(h) {
  try {
    const params = new URLSearchParams({ hymnId: h.id, title: h.name, season: h.season, service: h.category,
      recordingUrl: audioFor(h), englishRecordingUrl: audioFor(h, "english"), copticRecordingUrl: audioFor(h, "coptic") });
    if (h.source === "Coptic Reader") params.delete("title");
    const response = await fetch("/api/project?" + params);
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (data.project && !h.dirty) applyProject(h, data.project);
    else if (h.id === selectedId) $("projectState").textContent = "Not saved yet";
    if (h.id === selectedId) openingViewPending = false;
    if (canEdit) void globalThis.AlignmentReview?.load(h);
  } catch {
    if (h.id === selectedId) { openingViewPending = false; $("projectState").textContent = "Could not check cloud storage"; }
  }
}
async function readProjectResponse(response) {
  let data;
  try { data = await response.json(); } catch {
    if (response.redirected || response.status === 401 || response.status === 403) throw new Error("Your sign-in has expired. Sign in again, then retry the upload.");
    if (response.status === 413) throw new Error("This file is too large. Choose a smaller file and try again.");
    throw new Error("The server could not finish saving. Your changes are still on this page; try again.");
  }
  if (!response.ok) throw new Error(data.error || "Could not save. Your changes are still on this page; try again.");
  if (!data || !data.project) throw new Error("The server did not confirm the save. Your changes are still on this page; try again.");
  return data;
}

async function saveDraft(h = current()) {
  if (!canEdit || !h) return false;
  if (h.id === selectedId) $("projectState").textContent = "Saving online…";
  const prior = savePromise;
  const task = (async () => {
    if (prior) await prior.catch(() => {});
    const version = h.editVersion || 0;
    const response = await fetch("/api/project?hymnId=" + encodeURIComponent(h.id), {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: h.name, season: h.season, service: h.category, repeatSections: h.repeatSections || [],
        timings: h.timings || [], copticTimings: h.copticTimings || [], hazzatTimings: h.hazzatTimings || [], hazzatLineTimings: h.hazzatLineTimings || [], hazzatNoteTimings: h.hazzatNoteTimings || [],
        recordingUrl: audioFor(h), englishRecordingUrl: audioFor(h, "english"), copticRecordingUrl: audioFor(h, "coptic"), notationHtml: h.notationHtml || "", notationKey: h.notationKey || "",
        textContent: h.textOverride || "", copticText: h.copticTextOverride || "",
        arabicText: h.arabicTextOverride || "", copticEnglishText: h.copticEnglishOverride || ""
      })
    });
    const data = await readProjectResponse(response);
    if (!response.ok) throw new Error(data.error || "Could not save the project.");
    if ((h.editVersion || 0) === version) applyProject(h, data.project);
    else {
      h.dirty = true;
      if (!autosaveTimer) autosaveTimer = setTimeout(() => { autosaveTimer = null; void saveDraft(h); }, 1000);
    }
    return true;
  })();
  savePromise = task;
  try {
    return await task;
  } catch (error) {
    if (h.id === selectedId) $("projectState").textContent = error.message || "Could not save. Try again.";
    return false;
  } finally { if (savePromise === task) savePromise = null; }
}
function completeMap(values, count) {
  return count > 0 && Array.from({ length: count }, (_, i) => values?.[i]).every(Number.isFinite);
}
async function completeProject() {
  const h = current();
  if (!canEdit || !h) return;
  const hasTiming = values => Array.isArray(values) && values.some(Number.isFinite);
  const ready = (audioFor(h) && (hasTiming(h.hazzatTimings) || hasTiming(h.hazzatLineTimings))) ||
    (audioFor(h, "english") && hasTiming(h.timings)) || (audioFor(h, "coptic") && hasTiming(h.copticTimings));
  if (!ready) { $("projectState").textContent = "Choose a recording and time at least one part in that section before completing. Other passages may stay untimed."; return; }
  if (!await saveDraft()) return;
  try {
    const response = await fetch("/api/project/complete?hymnId=" + encodeURIComponent(h.id), { method: "POST" });
    const data = await readProjectResponse(response);
    if (!response.ok) throw new Error(data.error || "Could not complete the project.");
    applyProject(h, data.project);
  } catch (error) { $("projectState").textContent = error.message || "Could not complete the project."; }
}

async function uploadProjectFile(kind, file, section = "hazzat") {
  const h = current();
  if (!canEdit || !h || !file) return;
  if (kind === "audio" && file.size > 100_000_000) { $("projectState").textContent = "Recording exceeds 100 MB."; return; }
  if (kind === "hazzat" && file.size > 1_000_000) { $("projectState").textContent = "Hazzat file exceeds 1 MB."; return; }
  clearTimeout(autosaveTimer); autosaveTimer = null;
  if (!await saveDraft(h)) return;
  aligning = false; renderReader();
  const editorControls = [...document.querySelectorAll(".timing-panel input, .timing-panel textarea, .timing-panel select, .timing-panel button")];
  editorControls.forEach(control => { control.dataset.uploadDisabled = String(control.disabled); control.disabled = true; });
  $("projectState").textContent = "Uploading " + (kind === "audio" ? "recording" : "Hazzat") + "…";
  try {
    const response = await fetch("/api/upload/" + kind + "?hymnId=" + encodeURIComponent(h.id) + "&section=" + encodeURIComponent(section), {
      method: "PUT", headers: { "content-type": file.type || "application/octet-stream" }, body: file
    });
    const data = await readProjectResponse(response);
    if (!response.ok) throw new Error(data.error || "Upload failed.");
    applyProject(h, data.project);
    void globalThis.AlignmentReview?.load(h);
    if (kind === "audio") await fillCantorFromFile(h, file, section);
  } catch (error) { $("projectState").textContent = error.message || "Upload failed. Try again."; }
  finally { editorControls.forEach(control => { control.disabled = control.dataset.uploadDisabled === "true"; delete control.dataset.uploadDisabled; }); }
}
// After a recording upload, read who sings it from the file's own label (or its name) and put it in the
// hymn's empty Text or Hazzat cantor box. A name already in the box is kept; the editor is told if they differ.
async function fillCantorFromFile(h, file, section) {
  await loadCantorCatalog();
  const tag = await globalThis.CantorTags?.readCantorFromFile(file, cantorCatalog.cantors || []);
  if (!tag?.name) return;
  const name = globalThis.CantorTags.canonicalCantor(tag.name, cantorCatalog.cantors || []);
  const part = section === "hazzat" ? "hazzat" : "text", state = hymnLibraryState[h.id] || {};
  const changes = cantorFill(state, part === "hazzat" ? { hazzat: name } : { text: name });
  const status = $("hymnSettingsStatus");
  if (!changes.length) {
    const current = part === "hazzat" ? state.hazzatCantor || state.cantor : state.cantor;
    if (current && cantorKeyOf(current) !== cantorKeyOf(name) && status) status.textContent = "The uploaded file says it is sung by " + name + ". The " + (part === "hazzat" ? "Hazzat" : "Text") + " cantor box still says " + current + ".";
    return;
  }
  for (const change of changes) await saveHymnSetting({ action: "cantor", ...change }, (change.part === "hazzat" ? "Hazzat" : "Text") + " cantor set to " + name + ", from the file’s " + tag.from + ". It shows on the live site too.");
  if (h.id === selectedId) fillHymnSettings(h);
}
let pdfJsPromise = null;
async function pdfJs() {
  if (!pdfJsPromise) pdfJsPromise = import("./pdf.min.mjs").then(module => {
    module.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", document.baseURI).href;
    return module;
  });
  return pdfJsPromise;
}
function canvasBlob(canvas, type = "image/jpeg", quality = 0.9) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("The score page could not be prepared.")), type, quality));
}
function detectScoreLines(canvas) {
  const { width, height } = canvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const pixels = context.getImageData(0, 0, width, height).data;
  const stride = Math.max(1, Math.floor(width / 1200));
  const sampleWidth = Math.ceil(width / stride);
  const rowInk = new Uint16Array(height);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x += stride) {
      const p = (y * width + x) * 4;
      if ((pixels[p] * 3 + pixels[p + 1] * 6 + pixels[p + 2]) / 10 < 190) count++;
    }
    rowInk[y] = count;
  }
  const threshold = Math.max(2, Math.ceil(sampleWidth * 0.0015));
  const active = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    let sum = 0, count = 0;
    for (let at = Math.max(0, y - 2); at <= Math.min(height - 1, y + 2); at++) { sum += rowInk[at]; count++; }
    active[y] = sum / count >= threshold ? 1 : 0;
  }
  const groups = [];
  let start = -1, last = -1;
  const mergeGap = Math.max(8, Math.round(height * 0.012));
  for (let y = 0; y < height; y++) {
    if (active[y]) { if (start < 0) start = y; last = y; }
    else if (start >= 0 && y - last > mergeGap) {
      if (last - start >= Math.max(2, height * 0.002)) groups.push([start, last + 1]);
      start = -1;
    }
  }
  if (start >= 0 && last - start >= Math.max(2, height * 0.002)) groups.push([start, last + 1]);
  if (groups.length < 2 || groups.length > 80) return Array.from({ length: 6 }, (_, index) => ({ top: index / 6 + 0.005, height: 1 / 6 - 0.01 }));
  return groups.map(([top, bottom]) => {
    const pad = Math.max(0.006, Math.min(0.02, (bottom - top) / height * 0.22));
    const normalizedTop = Math.max(0, top / height - pad);
    const normalizedBottom = Math.min(1, bottom / height + pad);
    return { top: normalizedTop, height: normalizedBottom - normalizedTop };
  });
}
function pageFromCanvas(canvas) {
  return canvasBlob(canvas).then(blob => {
    const page = { blob, lines: detectScoreLines(canvas), previewUrl: URL.createObjectURL(blob) };
    return page;
  });
}
function imageToCanvas(file) {
  const bitmapPromise = typeof createImageBitmap === "function" ? createImageBitmap(file) : new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => { URL.revokeObjectURL(url); resolve({ width: image.naturalWidth, height: image.naturalHeight, image, close() {} }); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("This image could not be opened.")); };
    image.src = url;
  });
  return bitmapPromise.then(bitmap => {
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap.image || bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas;
  });
}
async function pdfToPages(file) {
  const pdf = await pdfJs();
  const documentRef = await pdf.getDocument({ data: await file.arrayBuffer() }).promise;
  if (documentRef.numPages > 30) throw new Error("This PDF has more than 30 pages. Split it into smaller uploads.");
  const pages = [];
  for (let index = 1; index <= documentRef.numPages; index++) {
    const page = await documentRef.getPage(index);
    const original = page.getViewport({ scale: 1 });
    const scale = Math.min(1.7, 2400 / Math.max(original.width, original.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    pages.push(await pageFromCanvas(canvas));
    page.cleanup();
  }
  await documentRef.destroy();
  return pages;
}
function renderHazzatImportPreview() {
  const preview = $("hazzatImportPreview");
  preview.replaceChildren();
  hazzatImportPages.forEach((page, pageIndex) => {
    const card = document.createElement("section");
    card.className = "hazzat-import-page";
    const heading = document.createElement("strong");
    heading.textContent = "Page " + (pageIndex + 1) + " · " + page.lines.length + " detected stacks";
    const imageBox = document.createElement("div");
    imageBox.className = "hazzat-import-image";
    const image = document.createElement("img");
    image.src = page.previewUrl;
    image.alt = "Score page preview " + (pageIndex + 1);
    imageBox.append(image);
    page.lines.forEach((line, lineIndex) => {
      const row = document.createElement("span");
      row.className = "hazzat-import-line";
      row.style.top = (line.top * 100) + "%";
      row.style.height = (line.height * 100) + "%";
      row.textContent = String(lineIndex + 1);
      imageBox.append(row);
    });
    const controls = document.createElement("div");
    controls.className = "hazzat-import-page-controls";
    const label = document.createElement("label");
    label.textContent = "If detection missed the lines, divide evenly into";
    const count = document.createElement("input");
    count.type = "number"; count.min = "1"; count.max = "80"; count.value = String(page.lines.length);
    count.setAttribute("aria-label", "Number of Hazzat stacks on page " + (pageIndex + 1));
    label.append(" ", count, " stacks");
    const divide = document.createElement("button");
    divide.type = "button"; divide.className = "button button-outline"; divide.textContent = "Divide evenly";
    divide.addEventListener("click", () => {
      const amount = Math.max(1, Math.min(80, Number(count.value) || 1));
      page.lines = Array.from({ length: amount }, (_, index) => ({ top: index / amount + 0.004, height: 1 / amount - 0.008 }));
      renderHazzatImportPreview();
    });
    controls.append(label, divide);
    card.append(heading, imageBox, controls);
    preview.append(card);
  });
}
function clearHazzatImport() {
  for (const page of hazzatImportPages) URL.revokeObjectURL(page.previewUrl);
  hazzatImportPages = [];
  $("hazzatImport").hidden = true;
  $("hazzatImportPreview").replaceChildren();
  $("hazzatScoreUpload").value = "";
  $("saveHazzatScore").disabled = true;
}
async function prepareHazzatImport(file) {
  if (!file || !canEdit) return;
  clearHazzatImport();
  $("hazzatImport").hidden = false;
  $("hazzatImportStatus").textContent = "Reading the score and finding its lines…";
  try {
    if (file.size > 50_000_000) throw new Error("Choose a score smaller than 50 MB.");
    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) hazzatImportPages = await pdfToPages(file);
    else {
      if (!/^image\/(jpeg|png|webp)$/u.test(file.type)) throw new Error("Choose a PDF, JPG, PNG, or WebP score.");
      const canvas = await imageToCanvas(file);
      hazzatImportPages = [await pageFromCanvas(canvas)];
    }
    if (!hazzatImportPages.length) throw new Error("No score pages were found.");
    renderHazzatImportPreview();
    $("hazzatImportStatus").textContent = "Preview the detected stacks. Each shaded row becomes clickable and can be timed separately.";
    $("saveHazzatScore").disabled = false;
  } catch (error) {
    $("hazzatImportStatus").textContent = error.message || "Could not read this score file.";
    $("saveHazzatScore").disabled = true;
  }
}
async function saveHazzatImport() {
  const h = current();
  if (!canEdit || !h || !hazzatImportPages.length) return;
  if (!await saveDraft(h)) return;
  if (hazzatImportPages.some(page => page.blob.size > 8_000_000) || hazzatImportPages.reduce((sum, page) => sum + page.blob.size, 0) > 35_000_000) {
    $("projectState").textContent = "The prepared pages are too large. Upload fewer pages or divide the PDF into smaller files.";
    $("saveHazzatScore").disabled = false;
    return;
  }
  const form = new FormData();
  form.append("pages", JSON.stringify(hazzatImportPages.map(page => ({ lines: page.lines }))));
  hazzatImportPages.forEach((page, index) => form.append("page" + index, page.blob, "hazzat-page-" + (index + 1) + ".jpg"));
  $("saveHazzatScore").disabled = true;
  $("projectState").textContent = "Saving interactive Hazzat pages online…";
  try {
    const response = await fetch("/api/upload/hazzat-score?hymnId=" + encodeURIComponent(h.id), { method: "POST", body: form });
    const data = await readProjectResponse(response);
    if (!response.ok) throw new Error(data.error || "Could not save the score.");
    applyProject(h, data.project);
    clearHazzatImport();
    $("projectState").textContent = "Hazzat pages saved online. Each stack is ready to time.";
  } catch (error) {
    $("projectState").textContent = error.message || "Could not save the score.";
    $("saveHazzatScore").disabled = false;
  }
}
async function saveRecordingClip(kind, clear = false) {
  const h = current();
  if (!canEdit || !h) return;
  const body = { section: kind, action: clear ? "clear" : "save" };
  if (!clear) {
    const suffix = kind[0].toUpperCase() + kind.slice(1), player = players[kind];
    const start = parseClipTime($("clipStart" + suffix).value);
    const endInput = $("clipEnd" + suffix).value.trim();
    const end = endInput ? parseClipTime(endInput) : player.duration;
    if (!Number.isFinite(player.duration) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > player.duration || end - start < 0.5) {
      $("projectState").textContent = "Enter a start and end within this recording (for example, 1:12 to 2:35).";
      return;
    }
    body.start = start;
    body.end = end;
  }
  if (!await saveDraft(h)) return;
  try {
    const response = await fetch("/api/recording-clip?hymnId=" + encodeURIComponent(h.id), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save this recording part.");
    applyProject(h, data.project);
    const range = recordingRange(h, kind);
    if (Number.isFinite(playerDuration(kind))) players[kind].currentTime = range.start;
    $("projectState").textContent = clear ? "Using the full recording" : "Using selected recording part · " + stamp(range.end - range.start);
  } catch (error) { $("projectState").textContent = error.message || "Could not save this recording part."; }
}
function playerDuration(kind) { return players[kind].duration; }
function renderProjects() {
  const list = $("projectList");
  list.replaceChildren();
  const query = $("projectSearch").value.trim().toLocaleLowerCase();
  const matches = allProjects.filter(p => (p.title + " " + p.season + " " + p.service).toLocaleLowerCase().includes(query));
  for (const project of matches) {
    const card = document.createElement("a");
    card.className = "hymn-card";
    card.href = "#/hymn/" + project.hymn_id;
    const title = document.createElement("strong");
    title.textContent = project.title;
    const detail = document.createElement("span");
    detail.textContent = (seasonIndex.find(s => s.id === project.season)?.name || project.season) + " · " + (project.status === "complete" ? "Complete" : "Draft");
    card.append(title, detail);
    list.append(card);
  }
  if (!matches.length) list.textContent = query ? "No projects match your search." : "No saved projects yet. Open a hymn and save its alignment to start one.";
}
async function loadProjects() {
  $("projectList").textContent = "Loading projects…";
  try {
    const response = await fetch("/api/projects");
    if (!response.ok) throw new Error();
    allProjects = (await response.json()).projects || [];
    renderProjects();
  } catch { $("projectList").textContent = "Could not load projects. Try again."; }
}
async function copyTiming() {
  const h = current();
  if (!h) return;
  const data = {
    format: "mobile-maallim-timing", version: 3, id: h.id, title: h.name, season: h.season,
    repeatSections: h.repeatSections || [], words: hymnText(h), coptic: hymnCopticText(h), timings: h.timings || [], copticTimings: h.copticTimings || [], hazzatTimings: h.hazzatTimings || [], hazzatLineTimings: h.hazzatLineTimings || [], hazzatNoteTimings: h.hazzatNoteTimings || [],
    recording: audioFor(h), englishRecording: audioFor(h, "english"), copticRecording: audioFor(h, "coptic")
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(data));
    setHelp("Timing copied. Paste it into our chat so I can publish this hymn’s alignment.");
  } catch { setHelp("Copy was blocked by this browser. Please allow clipboard access and try again."); }
}
async function start() {
  try {
    const routePath = decodeURIComponent(location.hash.slice(2));
    const requestedSeason = routePath.startsWith("hymn/") ? routePath.split("/")[1] : routePath.startsWith("season/") ? routePath.slice(7) : "";
    if (/^[a-z0-9-]+$/u.test(requestedSeason)) void loadSeasonAsset(requestedSeason).catch(() => {});
    const [indexResponse, matchesResponse, recordingsResponse, libraryResponse, sessionResponse, projectsResponse] = await Promise.all([
      fetch("./catalog/index.json"), fetch("./catalog/audio-matches.json"), fetch("./catalog/recordings-by-season.json"), fetch("/api/library").catch(() => null), fetch("/api/session").catch(() => null), fetch("/api/projects").catch(() => null)
    ]);
    if (!indexResponse.ok || !matchesResponse.ok || !recordingsResponse.ok) throw new Error();
    seasonIndex = await indexResponse.json();
    audioMatches = await matchesResponse.json();
    recordingsBySeason = await recordingsResponse.json();
    if (libraryResponse?.ok) {
      const libraryData = await libraryResponse.json();
      customLibrary = libraryData;
      hymnLibraryState = libraryData.hymnState || {};
    }
    let sessionData = null;
    try { sessionData = sessionResponse?.ok ? await sessionResponse.json() : null; } catch {}
    canEdit = Boolean(sessionData?.canEdit) || Boolean(projectsResponse?.ok);
    $("projectsLink").hidden = !canEdit;
    $("signOutLink").hidden = !canEdit;
    $("securityLink").hidden = !canEdit;
    $("accountMenu").hidden = !canEdit;
    // On the live site editors see the public view: all editing happens on staging.
    const editingHere = customLibrary.editingHere !== false;
    $("syncLink").hidden = !(canEdit && customLibrary.liveSync);
    $("stagingLink").hidden = !(canEdit && !editingHere);
    $("projectsLink").hidden = !(canEdit && editingHere);
    $("libraryTools").hidden = !(canEdit && editingHere);
    $("timingBtn").hidden = !(canEdit && editingHere);
    globalThis.UpdateLog?.init(canEdit && editingHere);
    renderSeasons();
    routeReady = true;
    await route();
    void fetch("/api/completed").then(response => response.ok ? response.json() : null).then(data => {
      if (!data) return;
      completedProjects = new Set(data.hymnIds || []);
      if (!$("seasonsView").hidden) renderSeasons();
      else if (!$("hymnsView").hidden && !editingLibrary) renderLibrary();
    }).catch(() => {});
  } catch { $("seasonNav").textContent = "The hymn library could not load."; }
}
function changeReaderScale(amount) {
  readerScale = Math.max(0.75, Math.min(2, Math.round((readerScale + amount) * 8) / 8));
  $("readerContent").style.setProperty("--reader-scale", String(readerScale));
  $("sizeValue").textContent = Math.round(readerScale * 100) + "%";
  $("decreaseSize").disabled = readerScale <= 0.75;
  $("increaseSize").disabled = readerScale >= 2;
}
window.addEventListener("hashchange", route);
// Cantors: a hymn names who sings its Text recording (cantor) and its Hazzat recording (hazzatCantor).
// Cantor's Corner (staging) can rename, delete or give a photo to a cantor; those are keyed by the name in lower case.
const cantorKeyOf = name => String(name || "").replace(/\s+/gu, " ").trim().toLowerCase();
const cantorHidden = name => Boolean(customLibrary.cantorDeleted?.[cantorKeyOf(name)]);
// The name as a hymn spells it (the settings only keep it in lower case).
function cantorOriginal(key) {
  for (const state of Object.values(hymnLibraryState)) for (const name of [state?.cantor, state?.hazzatCantor]) if (name && cantorKeyOf(name) === key) return name.replace(/\s+/gu, " ").trim();
  return null;
}
const cantorDisplay = name => customLibrary.cantorNames?.[cantorKeyOf(name)] || cantorOriginal(cantorKeyOf(name)) || String(name || "").replace(/\s+/gu, " ").trim();
// The cantor for what's on screen: the Hazzat view shows the Hazzat cantor (or the Text cantor if there is none).
function shownCantor(state) {
  const name = view === "hazzat" ? state.hazzatCantor || state.cantor : state.cantor || state.hazzatCantor;
  return name && !cantorHidden(name) ? name : "";
}
// Hymn settings in the editor: which views the reader offers and the cantors' names. Saved straight away.
function fillHymnSettings(h) {
  const state = hymnLibraryState[h.id] || {};
  if (document.activeElement !== $("hymnViewsSelect")) $("hymnViewsSelect").value = state.views || "";
  if (document.activeElement !== $("hymnCantorInput")) $("hymnCantorInput").value = state.cantor || "";
  if (document.activeElement !== $("hymnHazzatCantorInput")) $("hymnHazzatCantorInput").value = state.hazzatCantor || "";
  // Suggest the names already in use, so a cantor is spelled the same way on every hymn.
  const list = $("cantorNameList"), names = [...new Set(Object.values(hymnLibraryState).flatMap(item => [item?.cantor, item?.hazzatCantor]).filter(Boolean).concat(Object.values(customLibrary.cantorNames || {})))].sort();
  if (list && list.childElementCount !== names.length) list.replaceChildren(...names.map(value => Object.assign(document.createElement("option"), { value })));
  const cantor = $("hymnCantorLine"), name = shownCantor(state);
  if (cantor) {
    cantor.hidden = !name;
    $("hymnCantorPart").textContent = state.cantor && state.hazzatCantor && cantorKeyOf(state.cantor) !== cantorKeyOf(state.hazzatCantor) ? (view === "hazzat" ? "Hazzat sung by" : "Text sung by") : "Sung by";
    cantor.querySelector("a").textContent = cantorDisplay(name);
    cantor.querySelector("a").href = "#/cantors/" + encodeURIComponent(cantorKeyOf(name));
  }
}
// Who sings a recording, as far as Claude knows: its label in catalog/cantors.json, else a cantor named in its address.
function suggestedCantor(url) {
  if (!url) return "";
  const listed = cantorCatalog.recordings?.[url]?.cantor;
  return listed || globalThis.CantorTags?.cantorFromUrl(url, cantorCatalog.cantors || []) || "";
}
// What to fill in for one hymn: only empty boxes, never a name an editor typed. The Hazzat cantor is left
// blank when it is the same person as the Text cantor (the editor's "leave blank if it's the same cantor").
function cantorFill(state = {}, { text = "", hazzat = "" } = {}) {
  const changes = [];
  let textName = state.cantor || "";
  if (text && !textName) { changes.push({ part: "text", cantor: text }); textName = text; }
  if (hazzat && !state.hazzatCantor && cantorKeyOf(hazzat) !== cantorKeyOf(textName)) changes.push({ part: "hazzat", cantor: hazzat });
  return changes;
}
async function saveHymnSetting(change, message) {
  const h = current();
  if (!h) return;
  const status = $("hymnSettingsStatus");
  status.textContent = "Saving…";
  try {
    const data = await saveHymnLibraryChange({ hymnId: h.id, ...change });
    hymnLibraryState[h.id] = { ...(hymnLibraryState[h.id] || {}), ...("views" in change ? { views: data.views || undefined } : change.part === "hazzat" ? { hazzatCantor: data.cantor || undefined } : { cantor: data.cantor || undefined }) };
    status.textContent = message;
    renderReader();
  } catch (error) {
    status.textContent = error.message || "Could not save. Try again.";
  }
}
$("hymnViewsSelect").addEventListener("change", event => void saveHymnSetting({ action: "views", views: event.target.value || null }, "Saved. Visitors see this once the hymn is pushed to the live site."));
$("hymnCantorInput").addEventListener("change", event => void saveHymnSetting({ action: "cantor", part: "text", cantor: event.target.value }, "Text cantor saved. It shows on the live site too."));
$("hymnHazzatCantorInput").addEventListener("change", event => void saveHymnSetting({ action: "cantor", part: "hazzat", cantor: event.target.value }, "Hazzat cantor saved. It shows on the live site too."));
// A title that wraps keeps a box as wide as the column, which pushed the season icon far from the words.
// Shrink the box to its widest line so the icon always sits the same distance from the title.
function fitSeasonTitle() {
  const title = $("seasonTitle");
  if (!title) return;
  title.style.width = "";
  if (!title.offsetParent) return;
  const range = document.createRange();
  range.selectNodeContents(title);
  const lines = [...range.getClientRects()].filter(rect => rect.width);
  if (lines.length < 2) return;
  const width = Math.max(...lines.map(rect => rect.right)) - Math.min(...lines.map(rect => rect.left));
  title.style.width = Math.ceil(width) + 1 + "px";
}
window.addEventListener("resize", () => requestAnimationFrame(fitSeasonTitle));
document.fonts?.ready.then(fitSeasonTitle);
new MutationObserver(() => requestAnimationFrame(fitSeasonTitle)).observe($("seasonTitle"), { childList: true, characterData: true, subtree: true });
// Another tab or editor may have renamed, added or removed hymns: refresh the library when this tab is shown again.
async function refreshLibraryState() {
  if (editingLibrary || document.visibilityState !== "visible") return;
  try {
    const response = await fetch("/api/library", { cache: "no-store" });
    if (!response.ok || editingLibrary) return;
    const data = await response.json();
    customLibrary = data;
    hymnLibraryState = data.hymnState || {};
    if (!$("seasonsView").hidden) renderSeasons();
    else if (!$("hymnsView").hidden) renderLibrary();
    else if (!$("readerView").hidden && current()) $("hymnTitle").textContent = displayHymnName(current());
  } catch {}
}
document.addEventListener("visibilitychange", () => { void refreshLibraryState(); });
$("seasonSearch").addEventListener("input", renderSeasons);
$("search").addEventListener("input", renderLibrary);
$("projectSearch").addEventListener("input", renderProjects);
$("decreaseSize").addEventListener("click", () => changeReaderScale(-0.125));
$("increaseSize").addEventListener("click", () => changeReaderScale(0.125));
$("timingBtn").addEventListener("click", () => {
  workspace.classList.toggle("editing");
  if (workspace.classList.contains("editing")) globalThis.AlignmentReview?.syncChannel();
  $("timingLabel").textContent = workspace.classList.contains("editing") ? "Close editor" : "Edit hymn";
  if (!workspace.classList.contains("editing")) { stopRepeatAlignment(); hidePlayer(); }
  renderReader();
});
$("wordsTab").addEventListener("click", () => { if (view !== "words") { if (repeatPass || repeatAlignment || repeatAlignmentLoop) stopRepeatAlignment(); hidePlayer(); globalThis.AlignmentReview?.stopPreview(); } openingViewPending = false; view = "words"; renderReader(); });
$("hazzatTab").addEventListener("click", () => { if (view !== "hazzat") { if (repeatPass || repeatAlignment || repeatAlignmentLoop) stopRepeatAlignment(); hidePlayer(); globalThis.AlignmentReview?.stopPreview(); } openingViewPending = false; view = "hazzat"; renderReader(); });
// Language switches: turn Coptic, Coptic English, English and Arabic on or off (at least one stays on).
for (const language of ["coptic", "copticEnglish", "english", "arabic"]) $(language + "LanguageBtn").addEventListener("click", () => {
  const next = { ...shownLanguages, [language]: !shownLanguages[language] };
  const h = current();
  const present = { coptic: Boolean(h && hymnCopticText(h).trim()), english: Boolean(h && hymnText(h).trim()), arabic: Boolean(h && hymnArabicText(h).trim()) };
  if (!["coptic", "english", "arabic"].some(name => next[name] && present[name])) return;
  const before = textLanguage;
  Object.assign(shownLanguages, next);
  try { localStorage.setItem("mm-shown-languages", JSON.stringify(shownLanguages)); } catch {}
  openingViewPending = false;
  renderReader();
  if (textLanguage !== before) { if (repeatPass || repeatAlignment || repeatAlignmentLoop) stopRepeatAlignment(); hidePlayer(); globalThis.AlignmentReview?.stopPreview(); renderReader(); }
});
for (const kind of Object.keys(players)) {
  const suffix = kind[0].toUpperCase() + kind.slice(1);
  $("setClipStart" + suffix).addEventListener("click", () => {
    if (Number.isFinite(players[kind].currentTime)) $("clipStart" + suffix).value = clipTimeText(players[kind].currentTime);
  });
  $("setClipEnd" + suffix).addEventListener("click", () => {
    if (Number.isFinite(players[kind].currentTime)) $("clipEnd" + suffix).value = clipTimeText(players[kind].currentTime);
  });
  $("saveClip" + suffix).addEventListener("click", () => void saveRecordingClip(kind));
  $("clearClip" + suffix).addEventListener("click", () => void saveRecordingClip(kind, true));
}
document.addEventListener("keydown", event => {
  if (!aligning && !reportingError && event.key === " ") {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || $("readerView").hidden) return;
    if (event.target instanceof Element) {
      if (event.target.closest("input, textarea, select, a, audio, video, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='dialog'], dialog")) return;
      const button = event.target.closest("button, [role='button']");
      if (button && !button.matches(".word, .word-row, .hazza-mark, .hazzat-stack, .play-button")) return;
    }
    const kind = Object.keys(players).find(name => !players[name].paused) || activePlaybackKind;
    if (!kind || !players[kind].getAttribute("src")) return;
    event.preventDefault();
    // Handle Space before a focused hymn part can replay its start time.
    event.stopImmediatePropagation();
    if (!event.repeat) {
      const player = players[kind];
      if (player.paused) player.play().catch(() => setHelp("Playback could not resume.", kind));
      else player.pause();
    }
    return;
  }
}, true);
document.addEventListener("keydown", event => {
  const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
  if (!aligning || (event.key !== " " && !direction) || event.altKey || event.ctrlKey || event.metaKey || $("readerView").hidden) return;
  const target = event.target;
  if (target instanceof Element) {
    if (target.closest("textarea, select, a, [contenteditable='true'], input:not([type='range'])")) return;
    const button = target.closest("button");
    if (event.key === " " && button && !button.matches("#alignBtn, .word, .hazza-mark, .hazzat-image-stack, .play-button")) return;
  }
  event.preventDefault();
  const h = current();
  if (!h || view === "recording") return;
  if (!alignmentKey || alignmentScope !== (view === "words" ? textLanguage : "hazzat")) refreshAlignmentTarget();
  const key = alignmentKey;
  const count = alignmentCount(h, key);
  const kind = key === "timings" ? "english" : key === "copticTimings" ? "coptic" : "hazzat";
  const player = players[kind];
  if (direction) {
    if (!count) { setHelp("Add parts to this section before aligning.", kind); return; }
    const low = alignmentBounds?.key === key ? alignmentBounds.start : 0;
    const high = alignmentBounds?.key === key ? alignmentBounds.end : count - 1;
    alignmentCursor = Math.max(low, Math.min(high, alignmentCursor + direction));
    updateStatus();
    refreshAlignmentTarget();
    focusAlignmentTarget();
    setHelp("Use ← and → to choose a part. Press Space while the recording plays to mark it.", kind);
    return;
  }
  if (event.repeat) return;
  if (!count) { setHelp("Add clickable parts to this section before aligning.", kind); return; }
  if (alignmentBounds?.key === key && (alignmentCursor < alignmentBounds.start || alignmentCursor > alignmentBounds.end)) { setHelp("This repeat alignment is limited to the selected part of the hymn.", kind); return; }
  if (alignmentCursor >= count) { setHelp("All parts in this section are marked. Choose another section or tap a part to revise it.", kind); return; }
  if (!player.src || player.paused) { setHelp("Play this section’s recording, then press Space as the selected part begins.", kind); return; }
  const marked = alignmentCursor;
  h[key] ||= [];
  markTiming(h, key, marked, heardTime(player));
  alignmentCursor++;
  markUnsaved();
  renderReader();
  focusAlignmentTarget();
  setHelp("Marked part " + (marked + 1) + " of " + count + ". Use arrows to move, or press Space for the next part.", kind);
});
$("textInput").addEventListener("input", event => {
  const h = current();
  if (!h || !canEdit) return;
  globalThis.AlignmentReview?.stopPreview();
  h.textOverride = event.target.value;
  h.timings = [];
  h.repeatSections = (h.repeatSections || []).filter(s => s.key !== "timings");
  resetRepeat();
  markUnsaved();
  renderReader();
});
$("copticInput").addEventListener("input", event => {
  const h = current();
  if (!h || !canEdit) return;
  globalThis.AlignmentReview?.stopPreview();
  h.copticTextOverride = event.target.value;
  h.copticTimings = [];
  h.repeatSections = (h.repeatSections || []).filter(s => s.key !== "copticTimings");
  resetRepeat();
  markUnsaved();
  renderReader();
});
$("copticUpload").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file || !canEdit) return;
  if (file.size > 100_000) { $("projectState").textContent = "Coptic text file exceeds 100 KB."; event.target.value = ""; return; }
  $("copticInput").value = await file.text();
  $("copticInput").dispatchEvent(new Event("input", { bubbles: true }));
  event.target.value = "";
});
$("notationInput").addEventListener("input", event => {
  const h = current();
  if (!h || !canEdit) return;
  globalThis.AlignmentReview?.stopPreview();
  h.notationHtml = notationFromEditor(event.target.value);
  h.notationKey = "";
  h.hazzatPages = [];
  h.hazzatTimings = [];
  h.hazzatLineTimings = [];
  h.hazzatNoteTimings = [];
  h.repeatSections = (h.repeatSections || []).filter(s => !s.key.startsWith("hazzat"));
  resetRepeat();
  markUnsaved();
  renderReader();
});
for (const kind of Object.keys(players)) {
  playerElement(kind, "RecordingPicker").addEventListener("change", event => {
    const h = current();
    if (!h) return;
    globalThis.AlignmentReview?.stopPreview();
    const previousUrl = audioFor(h, kind), hadClip = Boolean(h.recordingClips?.[kind]);
    const chosenUrl = event.target.value;
    const track = (recordingsBySeason[h.season] || []).find(item => item.url === chosenUrl);
    if (kind === "hazzat") {
      if (track) chosenAudio.set(h.id, track);
      else chosenAudio.delete(h.id);
      h.recordingUrl = chosenUrl;
    } else h[kind + "RecordingUrl"] = chosenUrl;
    if (previousUrl !== chosenUrl && hadClip) {
      h.recordingClips = { ...(h.recordingClips || {}) };
      delete h.recordingClips[kind];
    }
    setPlayerSource(h, kind);
    markUnsaved();
    renderReader();
    if (previousUrl !== chosenUrl && hadClip) void (async () => {
      if (!await saveDraft(h)) return;
      const response = await fetch("/api/recording-clip?hymnId=" + encodeURIComponent(h.id), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "clear", section: kind }) });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.project) applyProject(h, data.project);
    })();
  });
  playerElement(kind, "AudioUpload").addEventListener("change", async event => {
    await uploadProjectFile("audio", event.target.files?.[0], kind);
    event.target.value = "";
  });
}
$("hazzatUpload").addEventListener("change", async event => {
  await uploadProjectFile("hazzat", event.target.files?.[0]);
  event.target.value = "";
});
$("hazzatScoreUpload").addEventListener("change", event => { void prepareHazzatImport(event.target.files?.[0]); });
$("saveHazzatScore").addEventListener("click", () => void saveHazzatImport());
$("cancelHazzatScore").addEventListener("click", clearHazzatImport);
$("saveDraftBtn").addEventListener("click", () => saveDraft());
$("completeBtn").addEventListener("click", completeProject);
$("repeatAlignmentBtn").addEventListener("click", () => {
  if (repeatAlignment?.hymnId === current()?.id && !repeatAlignmentLoop) {
    repeatAlignment = null;
    $("repeatAlignmentHelp").textContent = "Repeat alignment selection canceled. No timings were changed.";
    updateRepeatAlignmentControl();
    return;
  }
  const kind = view === "hazzat" ? "hazzat" : textLanguage;
  const key = view === "hazzat" ? "hazzatLineTimings" : textLanguage === "coptic" ? "copticTimings" : "timings";
  if (repeatAlignmentLoop?.hymnId === current()?.id) {
    stopRepeatAlignment();
    $("repeatAlignmentHelp").textContent = "Repeat alignment stopped. No other parts of the hymn were changed.";
    renderReader();
    return;
  }
  if (!current() || !players[kind].src) { setHelp("Add a recording to this section before repeating alignment.", kind); return; }
  resetRepeat();
  aligning = false;
  pausePlayers();
  if (players[kind].readyState === 0) players[kind].load();
  repeatAlignmentLoop = null;
  alignmentBounds = null;
  repeatAlignment = { hymnId: current().id, kind, key, stage: "start" };
  showPlayer(kind);
  updateRepeatAlignmentControl();
  $("repeatAlignmentHelp").textContent = "Tap the first word, Hazzat passage, or stack to redo (timed or untimed), then tap the last part to include. Only timings inside that range will be cleared.";
  setHelp("Choose the first aligned part you want to redo.", kind);
});
$("alignBtn").addEventListener("click", () => {
  const kind = view === "hazzat" ? "hazzat" : textLanguage;
  if (repeatPass) { repeatPass = null; alignmentBounds = null; aligning = false; renderReader(); return; }
  if (repeatAlignmentLoop || repeatAlignment) { stopRepeatAlignment(); renderReader(); return; }
  aligning = !aligning;
  alignmentScope = null;
  alignmentKey = null;
  alignmentCursor = 0;
  lastAlignmentTarget = "";
  clipEnd = null;
  renderReader();
  if (aligning) focusAlignmentTarget();
  setHelp(aligning ? players[kind].src ? "Use arrows to choose a part. Play the recording and press Space to mark its time." : "Use arrows to choose a part. Add this section’s recording before marking times." : "Timings captured. Tap a timed part to check it.", kind);
});
$("clearTimesBtn").addEventListener("click", () => {
  const h = current();
  if (!h || !confirm("Clear this hymn’s timings?")) return;
  h.repeatSections = [];
  h.timings = [];
  h.copticTimings = [];
  h.hazzatTimings = [];
  h.hazzatLineTimings = [];
  h.hazzatNoteTimings = [];
  h.repeatSections = (h.repeatSections || []).filter(s => !s.key.startsWith("hazzat"));
  resetRepeat();
  markUnsaved();
  renderReader();
});
$("exportBtn").addEventListener("click", copyTiming);
for (const [kind, player] of Object.entries(players)) {
  if (kind === "hazzat") $("replayFromBtn")?.addEventListener("click", () => {
    primeOutputLatency();
    if (practiceMark && practiceMark.hymnId === current()?.id) { flashPracticeMark(); playFrom(practiceMark.start, "hazzat"); }
  });
  playerElement(kind, "RepeatBtn").addEventListener("click", () => {
    if (!current() || !player.src) { setHelp("Add a recording to this section before setting a repeat.", kind); return; }
    if (repeatSelection?.kind === kind || repeatLoop?.kind === kind) {
      repeatSelection = null;
      repeatLoop = null;
      repeatHymnId = null;
      updateRepeatControl(kind);
      highlightRepeatRange();
      setHelp("Repeat cleared. Tap a part to play from there.", kind);
      return;
    }
    aligning = false;
    if (player.readyState === 0) player.load();
    repeatSelection = { kind, stage: "start" };
    repeatLoop = null;
    repeatHymnId = current().id;
    updateRepeatControl(kind);
    setHelp("Tap a timed word or Hazzat part to choose where the repeat begins.", kind);
  });
  playerElement(kind, "PlayBtn").addEventListener("click", () => {
    primeOutputLatency();
    if (!player.src) { setHelp("No recording is attached to this section yet.", kind); return; }
    clipEnd = null;
    const range = recordingRange(current(), kind);
    const loop = playbackLoop(kind);
    if (player.paused) {
      let target = player.currentTime;
      if (loop && (target < loop.start || target >= loop.end)) target = loop.start;
      else if (player.readyState === 0 || target < range.start || target >= range.end) target = loop?.start ?? range.start;
      playAtTime(kind, target);
    }
    else player.pause();
  });
  player.addEventListener("play", () => {
    for (const other of Object.values(players)) if (other !== player) other.pause();
    const range = recordingRange(current(), kind);
    const loop = playbackLoop(kind);
    if (loop && (player.currentTime < loop.start || player.currentTime >= loop.end)) player.currentTime = loop.start;
    else if (player.currentTime < range.start || player.currentTime >= range.end) player.currentTime = range.start;
    activePlaybackKind = kind;
    playerElement(kind, "PlayBtn").textContent = "Ⅱ";
    updateKaraoke();
    runKaraokeFrames();
  });
  player.addEventListener("pause", () => { playerElement(kind, "PlayBtn").textContent = "▶"; updateKaraoke(); });
  player.addEventListener("loadedmetadata", () => {
    const range = recordingRange(current(), kind);
    playerElement(kind, "Duration").textContent = stamp(range.end - range.start);
    if (current()?.recordingClips?.[kind]) player.currentTime = range.start;
    renderClipControls(current());
  });
  player.addEventListener("timeupdate", () => {
    const range = recordingRange(current(), kind);
    const loop = playbackLoop(kind);
    if (loop && !player.paused && player.currentTime >= loop.end - 0.04) {
      player.currentTime = loop.start;
      if (repeatAlignmentLoop === loop) { alignmentCursor = alignmentBounds.start; updateStatus(); refreshAlignmentTarget(); }
    }
    playerElement(kind, "CurrentTime").textContent = stamp(Math.max(0, player.currentTime - range.start));
    playerElement(kind, "Duration").textContent = stamp(range.end - range.start);
    playerElement(kind, "Seek").value = range.end > range.start ? String(Math.round((player.currentTime - range.start) / (range.end - range.start) * 1000)) : "0";
    syncSeekProgress(playerElement(kind, "Seek"));
    if (!loop && !player.paused && player.currentTime >= range.end) { player.currentTime = range.end; player.pause(); }
    if (activePlaybackKind === kind) updateKaraoke();
  });
  playerElement(kind, "Seek").addEventListener("input", event => {
    syncSeekProgress(event.target);
    if (!Number.isFinite(player.duration)) { if (player.src) player.load(); return; }
    const range = recordingRange(current(), kind);
    player.currentTime = range.start + Number(event.target.value) / 1000 * (range.end - range.start);
    if (activePlaybackKind === kind) updateKaraoke();
  });
  player.addEventListener("seeked", updateKaraoke);
  player.addEventListener("ended", () => { const loop = playbackLoop(kind); if (loop) { if (repeatAlignmentLoop === loop) alignmentCursor = alignmentBounds.start; playAtTime(kind, loop.start); return; } if (activePlaybackKind === kind) activePlaybackKind = null; updateKaraoke(); });
  playerElement(kind, "Speed").addEventListener("change", event => { player.playbackRate = Number(event.target.value); });
}

let libraryDialogMode = "";
let libraryStep = 1;
const LIBRARY_NOTES = {
  season: "A new season stays private until it has a completed hymn.",
  category: "A new category stays private until it has a completed hymn.",
  hymn: "The hymn stays a private draft. You'll add recordings and sync it in the hymn editor next."
};
function closeLibraryDialog() {
  $("libraryDialog").hidden = true;
  $("libraryForm").reset();
  libraryDialogMode = "";
  libraryStep = 1;
}
function setLibraryNote(message, error = false) {
  $("libraryFormNote").textContent = message || "";
  $("libraryFormNote").classList.toggle("error", Boolean(error));
}
function showLibraryStep(step) {
  const hymn = libraryDialogMode === "hymn";
  libraryStep = hymn ? step : 1;
  $("libraryStep1").hidden = libraryStep !== 1;
  $("libraryStep2").hidden = libraryStep !== 2;
  $("libraryStepLabel").hidden = !hymn;
  $("libraryStepLabel").textContent = libraryStep === 1 ? "Step 1 of 2 · Where it goes" : "Step 2 of 2 · Words and Hazzat";
  $("libraryStepBack").hidden = libraryStep !== 2;
  $("librarySubmit").textContent = hymn && libraryStep === 1 ? "Next" : "Create";
  setLibraryNote(libraryStep === 2 || !hymn ? LIBRARY_NOTES[libraryDialogMode] : "");
  for (const id of ["librarySeasonField", "libraryCategoryField", "libraryName"]) $(id).closest(".field").classList.remove("field-error");
  (libraryStep === 1 ? (libraryDialogMode === "season" ? $("libraryName") : $("librarySeasonSelect")) : $("libraryEnglishText")).focus();
}
function libraryStepOneProblem() {
  const field = id => $(id).closest(".field");
  if (libraryDialogMode !== "season" && !$("librarySeasonSelect").value) return [field("librarySeasonField"), "Choose a season."];
  if (libraryDialogMode === "hymn" && !$("libraryCategorySelect").value) return [field("libraryCategoryField"), "Choose a category."];
  if (!$("libraryName").value.trim()) return [field("libraryName"), "Enter a name."];
  return null;
}
function refreshLibrarySeasonOptions() {
  const select = $("librarySeasonSelect");
  const currentValue = select.value;
  select.replaceChildren(new Option("Choose a season", ""));
  allSeasons().forEach(season => select.add(new Option(season.name, season.id)));
  if (currentValue && [...select.options].some(option => option.value === currentValue)) select.value = currentValue;
}
async function refreshLibraryCategoryOptions() {
  const select = $("libraryCategorySelect");
  const seasonId = $("librarySeasonSelect").value;
  select.replaceChildren(new Option("Choose a category", ""));
  if (!seasonId) return;
  const categories = [...customCategoriesForSeason(seasonId)];
  let services = seasonCache.get(seasonId) || [];
  if (!services.length && seasonIndex.some(season => season.id === seasonId)) {
    try {
      const response = await fetch("./catalog/" + seasonId + ".json");
      if (response.ok) services = await response.json();
    } catch {}
  }
  const seen = new Set();
  [...services.map(service => ({ id: service.id, name: service.name })), ...categories].forEach(category => {
    if (seen.has(category.id)) return;
    seen.add(category.id);
    select.add(new Option(category.name, category.id));
  });
}
function openLibraryDialog(mode) {
  if (!canEdit) return;
  libraryDialogMode = mode;
  $("libraryForm").reset();
  $("libraryDialogTitle").textContent = mode === "season" ? "Add a season" : mode === "category" ? "Add a section" : "Add a hymn";
  $("librarySeasonField").hidden = mode === "season";
  $("libraryCategoryField").hidden = mode !== "hymn";
  $("libraryNameLabel").textContent = mode === "season" ? "Season name" : mode === "category" ? "Section name" : "Hymn name";
  $("libraryName").placeholder = mode === "season" ? "e.g. Feast of Saint Mark" : mode === "category" ? "e.g. Vespers" : "e.g. Tenen";
  $("libraryNameHint").textContent = mode === "hymn" ? "Use the name people search for, e.g. its Coptic title." : "";
  refreshLibrarySeasonOptions();
  if (mode === "category" || mode === "hymn") {
    $("librarySeasonSelect").value = selectedSeason || "";
    void refreshLibraryCategoryOptions();
  }
  $("libraryDialog").hidden = false;
  showLibraryStep(1);
}
async function createLibraryItem(event) {
  event.preventDefault();
  if (!canEdit || !libraryDialogMode) return;
  const mode = libraryDialogMode;
  if (libraryStep === 1) {
    const problem = libraryStepOneProblem();
    if (problem) { problem[0].classList.add("field-error"); setLibraryNote(problem[1], true); problem[0].querySelector("input,select")?.focus(); return; }
    if (mode === "hymn") { showLibraryStep(2); return; }
  }
  const name = $("libraryName").value.trim();
  const seasonId = $("librarySeasonSelect").value;
  const categoryId = $("libraryCategorySelect").value;
  const body = { name };
  if (mode !== "season") body.seasonId = seasonId;
  if (mode === "hymn") {
    body.categoryId = categoryId;
    body.textContent = $("libraryEnglishText").value;
    body.copticText = $("libraryCopticText").value;
    body.notationHtml = notationFromEditor($("libraryHazzatText").value);
  }
  const button = $("librarySubmit");
  button.disabled = true;
  try {
    const response = await fetch("/api/library/" + mode, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not add this item.");
    if (mode === "season") {
      customLibrary.seasons.push({ ...data.node, id: data.node.id, name: data.node.name });
      // A new season waits in the season draft until it is pushed to the live site.
      if (customLibrary.liveSync) customLibrary.seasonDraftChanged = true;
    }
    if (mode === "category") {
      customLibrary.categories.push({ ...data.node, id: data.node.id, season: data.node.season, name: data.node.name });
      seasonCache.delete(data.node.season);
      if (customLibrary.liveSync) customLibrary.seasonDraftChanged = true;
      // Show the new section straight away when it was added from inside its season.
      if (!$("hymnsView").hidden && selectedSeason === data.node.season) void loadSeason(selectedSeason, routeSequence);
    }
    if (mode === "hymn") {
      customLibrary.hymns.push({ id: data.node.id, name: data.node.name, season: data.node.season, category: data.node.category, custom: true, project: data.project });
      seasonCache.delete(data.node.season);
      // What the reader shows, and the cantor, chosen while adding the hymn.
      const views = $("libraryViewsSelect").value, cantor = $("libraryCantorInput").value.trim(), hazzatCantor = $("libraryHazzatCantorInput").value.trim();
      try {
        if (views) { const saved = await saveHymnLibraryChange({ hymnId: data.node.id, action: "views", views }); hymnLibraryState[data.node.id] = { ...(hymnLibraryState[data.node.id] || {}), views: saved.views || undefined }; }
        if (cantor) { const saved = await saveHymnLibraryChange({ hymnId: data.node.id, action: "cantor", part: "text", cantor }); hymnLibraryState[data.node.id] = { ...(hymnLibraryState[data.node.id] || {}), cantor: saved.cantor || undefined }; }
        if (hazzatCantor) { const saved = await saveHymnLibraryChange({ hymnId: data.node.id, action: "cantor", part: "hazzat", cantor: hazzatCantor }); hymnLibraryState[data.node.id] = { ...(hymnLibraryState[data.node.id] || {}), hazzatCantor: saved.cantor || undefined }; }
      } catch {
        // The hymn exists; these can be set again from the editor's Settings tab.
      }
    }
    renderSeasons();
    closeLibraryDialog();
    if (mode === "hymn") { selectedSeason = seasonId; location.hash = "#/hymn/" + data.node.id; }
  } catch (error) {
    setLibraryNote(error.message || "Could not add this item. Try again.", true);
  } finally { button.disabled = false; }
}
$("addSeasonBtn").addEventListener("click", () => openLibraryDialog("season"));
$("addCategoryBtn").addEventListener("click", () => openLibraryDialog("category"));
$("addHymnBtn").addEventListener("click", () => openLibraryDialog("hymn"));
$("librarySeasonSelect").addEventListener("change", () => void refreshLibraryCategoryOptions());
$("libraryStepBack").addEventListener("click", () => showLibraryStep(1));
for (const id of ["librarySeasonSelect", "libraryCategorySelect", "libraryName"]) $(id).addEventListener("input", () => { $(id).closest(".field").classList.remove("field-error"); if ($("libraryFormNote").classList.contains("error")) setLibraryNote(""); });
$("libraryDialogClose").addEventListener("click", closeLibraryDialog);
$("libraryDialogCancel").addEventListener("click", closeLibraryDialog);
$("libraryDialog").addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeLibraryDialog(); } });
$("libraryForm").addEventListener("submit", createLibraryItem);
start();
if (document.modelContext?.registerTool) {
  const register = tool => Promise.resolve(document.modelContext.registerTool(tool)).catch(() => {});
  register({
    name: "set_passage_timings",
    title: "Set passage timings",
    description: "Set English word, Coptic word, hazzat passage, or stack start times in seconds and save the selected hymn project.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["words", "coptic", "hazzat", "lines"] }, timings: { type: "array", items: { type: ["number", "null"] } } }, required: ["kind", "timings"], additionalProperties: false },
    annotations: { readOnlyHint: false, untrustedContentHint: false },
    async execute(input) {
      const h = current();
      if (!canEdit || !h || !input || !["words", "coptic", "hazzat", "lines"].includes(input.kind) || !Array.isArray(input.timings) || input.timings.some(t => t !== null && (!Number.isFinite(t) || t < 0))) throw new Error("Select a hymn and provide nonnegative passage times as the editor.");
      const count = input.kind === "words" ? words(hymnText(h)).length : input.kind === "coptic" ? words(hymnCopticText(h)).length : input.kind === "hazzat" ? h.hazzatGroupCount || 0 : h.hazzatLineCount || 0;
      if (input.timings.length !== count) throw new Error("Provide one timing or null per passage.");
      h[input.kind === "words" ? "timings" : input.kind === "coptic" ? "copticTimings" : input.kind === "hazzat" ? "hazzatTimings" : "hazzatLineTimings"] = input.timings.map(t => t === null ? undefined : t);
      markUnsaved();
      renderReader();
      if (!await saveDraft()) throw new Error("Could not save the timing project.");
      return { title: h.name, kind: input.kind, timed: input.timings.filter(Number.isFinite).length };
    }
  });
}

function timingTarget(element) {
  const mark = element.closest('.hazza-mark, .word') || element.closest('.hazzat-stack');
  if (!mark) return null;
  const key = mark.matches('.hazza-mark') ? 'hazzatTimings' : mark.matches('.hazzat-stack') ? 'hazzatLineTimings' : textLanguage === 'coptic' ? 'copticTimings' : 'timings';
  return { key, index: Number(mark.dataset.position), kind: key === 'timings' ? 'english' : key === 'copticTimings' ? 'coptic' : 'hazzat' };
}
function consumeSelection(event) { event.preventDefault(); event.stopImmediatePropagation(); }
function selectListenPoint(element, event) {
  const target = timingTarget(element), h = current();
  if (!target || !repeatSelection || target.kind !== repeatSelection.kind || repeatHymnId !== h?.id) return false;
  consumeSelection(event);
  const time = h[target.key]?.[target.index];
  if (!Number.isFinite(time)) { setHelp('Choose a timed part.', target.kind); return true; }
  if (repeatSelection.stage === 'start') {
    repeatSelection = { ...target, startIndex: target.index, start: time, stage: 'end' };
    setHelp('Start selected. Tap the last part to include in the repeat.', target.kind);
  } else {
    if (target.key !== repeatSelection.key || target.index < repeatSelection.startIndex) { setHelp('Choose the same type of part at or after the start.', target.kind); return true; }
    const end = (h[target.key] || []).slice(target.index + 1).find(t => Number.isFinite(t) && t > time) ?? recordingRange(h, target.kind).end;
    if (!(end > repeatSelection.start)) { setHelp('Wait for the recording to load, then choose the end again.', target.kind); return true; }
    repeatLoop = { ...repeatSelection, endIndex: target.index, end };
    repeatSelection = null;
    setHelp('Selected section highlighted. Press Play to repeat it.', target.kind);
  }
  updateRepeatControl(target.kind); highlightRepeatRange(); return true;
}
function highlightRepeatRange() {
  const content = $('readerContent');
  content.querySelectorAll('.repeat-selected').forEach(e => e.classList.remove('repeat-selected'));
  const h = current();
  const range = repeatPass || (repeatAlignmentLoop?.hymnId === h?.id ? repeatAlignmentLoop : repeatAlignment?.hymnId === h?.id ? repeatAlignment : null) || (repeatHymnId === h?.id ? repeatLoop || repeatSelection : null) || sectionSelection;
  if (!range?.key || !Number.isInteger(range.startIndex)) return;
  const selector = range.key === 'hazzatTimings' ? '.hazza-mark' : range.key === 'hazzatLineTimings' ? '.hazzat-stack' : '.word';
  if (view === 'words' && range.key !== (textLanguage === 'coptic' ? 'copticTimings' : 'timings')) return;
  if ((view === 'hazzat') !== range.key.startsWith('hazzat')) return;
  content.querySelectorAll(selector).forEach(e => { const i = Number(e.dataset.position); if (i >= range.startIndex && i <= (range.endIndex ?? range.startIndex)) e.classList.add('repeat-selected'); });
}
function markTiming(h, key, index, time) {
  const value = Math.round(time * 100) / 100;
  if (repeatPass) h.repeatSections[repeatPass.section].passes[repeatPass.pass][index - repeatPass.startIndex] = value;
  else h[key][index] = value;
}
function playbackTimings(h, key, time) {
  let result = h[key] || [], latest = -Infinity, active = null;
  for (const section of h.repeatSections || []) {
    if (section.key !== key) continue;
    for (let pass = 0; pass < section.passes.length; pass++) {
      const values = section.passes[pass], start = values.find(Number.isFinite);
      if (Number.isFinite(start) && start <= time + .03 && start > latest) {
        // Stop this occurrence at the next normally timed part or the next repeat pass.
        const next = [...(h[key] || []).slice(section.endIndex + 1), ...section.passes.slice(pass + 1).flat()].filter(t => Number.isFinite(t) && t > start);
        const end = next.length ? Math.min(...next) : recordingRange(h, key.startsWith('hazzat') ? 'hazzat' : key === 'timings' ? 'english' : 'coptic').end;
        if (time >= end) continue;
        result = Array(section.endIndex + 1).fill(null);
        values.forEach((t, i) => { result[section.startIndex + i] = t; });
        latest = start; active = { section, pass };
      }
    }
  }
  const badge = $('repeatProgress');
  if (active) {
    badge.hidden = !workspace.classList.contains('editing'); badge.textContent = 'Sing ' + (active.section.passes.length + 1) + ' times · ' + (active.pass + 2) + ' of ' + (active.section.passes.length + 1);
    const selector = key === 'hazzatTimings' ? '.hazza-mark' : key === 'hazzatLineTimings' ? '.hazzat-stack' : '.word';
    const first = $('readerContent').querySelector(selector + '[data-position="' + active.section.startIndex + '"]');
    const token = key + ':' + latest;
    if (badge.dataset.pass !== token) { badge.dataset.pass = token; first?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  }
  return result;
}
function selectSectionPoint(element, event) {
  if (!sectionSelection || !canEdit) return false;
  const target = timingTarget(element); if (!target) return false;
  consumeSelection(event);
  if (!sectionSelection.key) { sectionSelection = { ...target, startIndex: target.index }; $('sectionRepeatHelp').textContent = 'Tap the last part of the repeated section.'; highlightRepeatRange(); return true; }
  if (target.key !== sectionSelection.key || target.index < sectionSelection.startIndex) { $('sectionRepeatHelp').textContent = 'Choose an end at or after the start, using the same type of part.'; return true; }
  const h = current(); h.repeatSections ||= [];
  h.repeatSections.push({ key: target.key, startIndex: sectionSelection.startIndex, endIndex: target.index, passes: [Array(target.index - sectionSelection.startIndex + 1).fill(null)] });
  sectionSelection = null; markUnsaved(); renderReader(); $('sectionRepeatHelp').textContent = 'Sing twice saved. Align pass 2 at its actual place in the recording.'; return true;
}
function renderRepeatSections() {
  const h = current(), list = $('sectionRepeatList'), badge = $('repeatProgress'); list.replaceChildren(); badge.hidden = true;
  const key = view === 'hazzat' ? null : textLanguage === 'coptic' ? 'copticTimings' : 'timings';
  (h?.repeatSections || []).forEach((section, sectionIndex) => {
    if (view === 'hazzat' ? !section.key.startsWith('hazzat') : section.key !== key) return;
    const row = document.createElement('div'); row.className = 'section-repeat-row';
    const label = document.createElement('span'); label.textContent = 'Sing ' + (section.passes.length + 1) + ' times · parts ' + (section.startIndex + 1) + '–' + (section.endIndex + 1); row.append(label);
    const action = (text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'button button-outline'; b.textContent = text; b.onclick = fn; row.append(b); };
    section.passes.forEach((values, pass) => action('Align pass ' + (pass + 2), () => {
      resetRepeat(); aligning = true; alignmentKey = section.key; alignmentScope = section.key.startsWith('hazzat') ? 'hazzat' : section.key === 'timings' ? 'english' : 'coptic';
      repeatPass = { ...section, section: sectionIndex, pass }; alignmentBounds = { key: section.key, start: section.startIndex, end: section.endIndex }; alignmentCursor = section.startIndex;
      renderReader(); focusAlignmentTarget(); $('sectionRepeatHelp').textContent = 'Seek to pass ' + (pass + 2) + ' in the recording, press Play, then mark these highlighted parts. Finish aligning when done.';
    }));
    action('Add pass', () => { if (section.passes.length >= 9) { $('sectionRepeatHelp').textContent = 'A section can be sung up to 10 times.'; return; } section.passes.push(Array(section.endIndex - section.startIndex + 1).fill(null)); markUnsaved(); renderReader(); });
    action('Remove repeat', () => { resetRepeat(); aligning = false; h.repeatSections.splice(sectionIndex, 1); markUnsaved(); renderReader(); }); list.append(row);
    if (badge.hidden && workspace.classList.contains('editing')) { badge.hidden = false; badge.textContent = 'Sing ' + (section.passes.length + 1) + ' times · 1 of ' + (section.passes.length + 1); }
  });
  highlightRepeatRange();
}
$('addSectionRepeat').addEventListener('click', () => {
  if (!canEdit || !current()) return;
  const cancel = Boolean(sectionSelection); resetRepeat(); aligning = false; sectionSelection = cancel ? null : {};
  $('sectionRepeatHelp').textContent = cancel ? 'Selection canceled.' : 'Tap the first part, then the last part of the section that is sung twice.';
  highlightRepeatRange();
});

// Reporting captures reader activation before playback or alignment handlers.
let reportingError = false;
const reportDialog = document.createElement("dialog");
reportDialog.className = "error-report-dialog";
reportDialog.innerHTML = `<form><h2>Report an error</h2><p id="reportPart"></p><label for="reportMessage">What is wrong with this part?</label><textarea id="reportMessage" required minlength="5" maxlength="2000" rows="5"></textarea><p id="reportFeedback" role="status"></p><div class="report-buttons"><button type="button" id="reportCancel" class="button button-outline">Cancel</button><button id="reportSend" class="button button-gold">Send report</button></div></form>`;
document.body.append(reportDialog);
let reportTarget = null;
function stopReporting() {
  reportingError = false;
  $("reportErrorLabel").textContent = "Report error";
  $("reportErrorBtn").setAttribute("aria-pressed", "false");
  $("readerContent").classList.remove("report-selecting");
}
$("reportErrorBtn").onclick = () => {
  if (!current()) return;
  if (reportingError) { stopReporting(); return; }
  reportingError = true;
  $("reportErrorLabel").textContent = "Cancel · select a part below";
  $("reportErrorBtn").setAttribute("aria-pressed", "true");
  $("readerContent").classList.add("report-selecting");
};
function selectReportPart(event) {
  if (!reportingError || (event.type === "keydown" && !["Enter", " "].includes(event.key))) return;
  const part = event.target.closest(".word, .hazza-mark, .hazzat-stack, .hazzat-content");
  if (!part || !current()) return;
  event.preventDefault(); event.stopImmediatePropagation();
  const section = part.classList.contains("word") ? (part.closest(".coptic-row") ? "coptic" : "english") : "hazzat";
  reportTarget = { hymnId: current().id, title: displayHymnName(current()), section,
    kind: part.classList.contains("word") ? "word" : part.classList.contains("hazza-mark") ? "passage" : "stack",
    position: Number(part.dataset.position || 0), excerpt: (part.textContent.trim() || part.getAttribute("aria-label") || "Hazzat").slice(0,500) };
  $("reportPart").textContent = reportTarget.title + " · " + section + " " + reportTarget.kind + " " + (reportTarget.position + 1) + " · " + reportTarget.excerpt;
  $("reportMessage").value = ""; $("reportFeedback").textContent = "";
  stopReporting(); reportDialog.showModal(); $("reportMessage").focus();
}
$("readerContent").addEventListener("click", selectReportPart, true);
$("readerContent").addEventListener("keydown", selectReportPart, true);
window.addEventListener("hashchange", stopReporting);
$("reportCancel").onclick = () => reportDialog.close();
reportDialog.querySelector("form").onsubmit = async event => {
  event.preventDefault(); $("reportSend").disabled = true;
  try {
    const response = await fetch("/api/error-reports", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({...reportTarget,message:$("reportMessage").value}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not send your report. Try again.");
    $("reportFeedback").textContent = "Thank you. Your report was saved for the editors.";
    $("reportMessage").value = "";
  } catch(error) { $("reportFeedback").textContent = error.message; }
  finally { $("reportSend").disabled = false; }
};
const inboxDialog = document.createElement("dialog");
inboxDialog.className = "error-report-dialog";
inboxDialog.innerHTML = `<h2>Error reports</h2><div class="report-inbox"></div><button class="button button-outline" type="button">Close</button>`;
document.body.append(inboxDialog);
inboxDialog.querySelector("button").onclick = () => inboxDialog.close();
fetch("/api/session").then(r=>r.json()).then(data=>{
  for (const id of ["reportInboxBtn", "homeReportsBtn", "projectReportsBtn"]) $(id).hidden=!data.canEdit;
}).catch(()=>{});
let reportCursor = null;
let inboxGeneration = 0;
const moreReports = document.createElement("button");
moreReports.type="button"; moreReports.className="button button-outline"; moreReports.textContent="Show more reports"; moreReports.hidden=true;
inboxDialog.querySelector(".report-inbox").after(moreReports);
async function loadOpenReports(reset = false) {
  const list = inboxDialog.querySelector(".report-inbox");
  if(reset) { inboxGeneration++; reportCursor=null; list.textContent="Loading…"; moreReports.hidden=true; }
  const generation=inboxGeneration;
  moreReports.disabled=true;
  try {
    const response=await fetch("/api/error-reports" + (reportCursor ? "?cursor="+encodeURIComponent(reportCursor) : ""));
    const data=await response.json();
    if(!response.ok) throw new Error(data.error);
    if(generation!==inboxGeneration) return;
    if(reset) list.replaceChildren();
    reportCursor=data.nextCursor;
    moreReports.hidden=!reportCursor;
    for(const report of data.reports) {
      const item=document.createElement("article");
      const heading=document.createElement("h3"); heading.textContent=report.title+" · "+report.section+" "+report.kind+" "+(report.position+1);
      const excerpt=document.createElement("p"); excerpt.textContent=report.excerpt;
      const message=document.createElement("p"); message.textContent=report.message;
      const link=document.createElement("a"); link.href="#/hymn/"+report.hymn_id; link.textContent="Open hymn"; link.onclick=()=>inboxDialog.close();
      const resolve=document.createElement("button"); resolve.type="button"; resolve.textContent="Mark resolved"; resolve.className="button button-outline";
      resolve.onclick=async()=>{
        resolve.disabled=true;
        try {
          const r=await fetch("/api/error-reports",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({id:report.id})});
          if(!r.ok) throw new Error();
          item.remove();
          if(!list.children.length && !reportCursor) list.textContent="No open reports.";
        } catch { resolve.disabled=false; resolve.textContent="Try resolving again"; }
      };
      item.append(heading,excerpt,message,link,resolve); list.append(item);
    }
    if(!list.children.length && !reportCursor) list.textContent="No open reports.";
  } catch(error) {
    if(generation!==inboxGeneration) return;
    if(reset) list.textContent=error.message||"Could not load reports.";
    else moreReports.textContent="Could not load more. Try again";
  } finally { if(generation===inboxGeneration) moreReports.disabled=false; }
}
function openReportInbox() { if(!inboxDialog.open) inboxDialog.showModal(); void loadOpenReports(true); }
for(const id of ["reportInboxBtn","homeReportsBtn","projectReportsBtn"]) $(id).onclick=openReportInbox;
moreReports.onclick=()=>loadOpenReports();
// Editor: a hymn's own Arabic and Coptic English. Saved with the hymn like the other text.
$("arabicInput").addEventListener("input", event => {
  const h = current();
  if (!h || !canEdit) return;
  h.arabicTextOverride = event.target.value;
  markUnsaved();
  renderReader();
});
$("copticEnglishInput").addEventListener("input", event => {
  const h = current();
  if (!h || !canEdit) return;
  h.copticEnglishOverride = event.target.value;
  markUnsaved();
  renderReader();
});
$("copticEnglishFill").addEventListener("click", () => {
  const h = current();
  if (!h || !canEdit || !globalThis.CopticEnglish) return;
  const coptic = hymnCopticText(h);
  if (!coptic.trim()) { $("projectState").textContent = "Add the Coptic text first."; return; }
  if ($("copticEnglishInput").value.trim() && !confirm("Replace the Coptic English you've written with a fresh copy from the Coptic?")) return;
  $("copticEnglishInput").value = coptic.split("\n").map(line => globalThis.CopticEnglish.line(line).join(" ")).join("\n");
  $("copticEnglishInput").dispatchEvent(new Event("input", { bubbles: true }));
});
// Editor drawer: tabs (Sync, Recordings, Words & Hazzat, Settings), a close button, drop zones and Paste buttons.
(() => {
  const tabs = [...document.querySelectorAll("[data-editor-tab]")];
  const choose = (name, focus = false) => {
    for (const tab of tabs) {
      const active = tab.dataset.editorTab === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    }
    for (const section of document.querySelectorAll("[data-editor-section]")) section.hidden = section.dataset.editorSection !== name;
    document.querySelector(".editor-scroll")?.scrollTo({ top: 0 });
    try { sessionStorage.setItem("mm-editor-tab", name); } catch {}
  };
  for (const tab of tabs) {
    tab.addEventListener("click", () => choose(tab.dataset.editorTab));
    tab.addEventListener("keydown", event => {
      const index = tabs.indexOf(tab);
      const next = event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : event.key === "ArrowLeft" ? tabs[(index - 1 + tabs.length) % tabs.length] : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : null;
      if (!next) return;
      event.preventDefault();
      choose(next.dataset.editorTab, true);
    });
  }
  try { const saved = sessionStorage.getItem("mm-editor-tab"); if (saved && tabs.some(tab => tab.dataset.editorTab === saved)) choose(saved); } catch {}
  $("editorCloseBtn")?.addEventListener("click", () => { if (workspace.classList.contains("editing")) $("timingBtn").click(); });

  // Upload boxes are drop zones: the file input covers the whole box, so a dropped file lands in it.
  for (const label of document.querySelectorAll(".editor-drawer .upload-label")) {
    const input = label.querySelector("input[type=file]");
    if (!input) continue;
    label.classList.add("drop-zone");
    const name = document.createElement("span");
    name.className = "drop-zone-hint";
    name.textContent = "Drop a file here or click to choose";
    label.append(name);
    for (const type of ["dragenter", "dragover"]) label.addEventListener(type, () => label.classList.add("is-dragging"));
    for (const type of ["dragleave", "drop"]) label.addEventListener(type, () => label.classList.remove("is-dragging"));
    input.addEventListener("change", () => { name.textContent = input.files?.[0] ? input.files[0].name : "Drop a file here or click to choose"; });
  }

  // A Paste button on each text box, for pasting copied words without a keyboard shortcut.
  for (const area of document.querySelectorAll(".editor-drawer .editor-field textarea")) {
    if (area.id === "pasteTimingsInput") continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "paste-button";
    button.textContent = "Paste";
    button.setAttribute("aria-label", "Paste into " + (area.closest("label")?.firstChild?.textContent?.trim() || "this box"));
    button.addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        area.value = area.value.trim() ? area.value.replace(/\s*$/u, "\n") + text : text;
        area.dispatchEvent(new Event("input", { bubbles: true }));
        area.focus();
      } catch {
        area.focus();
        button.textContent = "Press Ctrl+V";
        setTimeout(() => { button.textContent = "Paste"; }, 1800);
      }
    });
    area.closest("label").classList.add("has-paste");
    area.before(button);
  }
})();
