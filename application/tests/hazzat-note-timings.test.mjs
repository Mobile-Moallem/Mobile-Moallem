// Hazzat note times: an optional start for each note inside a mark, saved as how far through the mark it
// starts (hazzat_note_timings_json). Without them the follow-along shares the mark by line length.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, readdirSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import app from '../dist/server/index.js';

const source = readFileSync(new URL('../dist/client/site.js', import.meta.url), 'utf8');
const noteSource = source.slice(source.indexOf('const HAZZAT_GLYPHS'), source.indexOf('function inkHazzatRun('));
function notes() { const c = {Array, Number, Math, Object, Map}; runInNewContext(noteSource, c); return c; }
const json = value => JSON.stringify(value);
const round = list => list.map(v => Math.round(v * 1000) / 1000);

test('without note times every mark lights exactly as before', () => {
  const c = notes();
  for (const token of ['c', 'xx', 'zqw', '+xx', '-cd', 'cJq', 'xS', 'AS', 'bg.']) {
    const runs = c.hazzatRuns(token);
    if (runs.length < 2) continue;
    const lengths = c.hazzatNoteLengths(runs), total = lengths.reduce((a, b) => a + b, 0);
    const old = time => {                       // the rule before note times: share the mark by length
      const end = Math.min(10 + total / 1100 * 0.6, 13);   // a mark lasts at most about its notes' length
      const reached = Math.max(0, (time - 10) / (end - 10)) * total;
      let sum = 0;
      for (let i = 0; i < runs.length; i++) { sum += lengths[i]; if (reached < sum) return i; }
      return runs.length - 1;
    };
    for (let time = 10; time < 13; time += 0.01) {
      for (const shares of [undefined, [], null, runs.slice(1).map(() => null)]) {
        assert.equal(c.hazzatNoteIndex(runs, [10, 13], 0, time, shares), old(time), token + ' at ' + time.toFixed(2));
      }
    }
  }
});

test('saved note times move each note to where it is sung', () => {
  const c = notes();
  const runs = c.hazzatRuns('c');                      // three notes
  const filled = [10, 11.5];                           // the mark is sung from 10 to 11.5 s
  assert.equal(json(round(c.hazzatNoteBounds(runs, [0.1, 0.2]))), '[0.1,0.2]');
  assert.equal(c.hazzatNoteIndex(runs, filled, 0, 10.1, [0.1, 0.2]), 0);   // notes at 10.15 and 10.3 s
  assert.equal(c.hazzatNoteIndex(runs, filled, 0, 10.2, [0.1, 0.2]), 1);
  assert.equal(c.hazzatNoteIndex(runs, filled, 0, 10.4, [0.1, 0.2]), 2);
  assert.equal(c.hazzatNoteIndex(runs, filled, 0, 10.4), 0);               // by length it would still be the first
});

test('an untimed note sits between its timed neighbours, by length', () => {
  const c = notes();
  const runs = c.hazzatRuns('c');                      // three equal notes: by length at 1/3 and 2/3
  assert.equal(json(round(c.hazzatNoteBounds(runs, [null, null]))), json(round([1 / 3, 2 / 3])));
  assert.equal(json(round(c.hazzatNoteBounds(runs, [0.5, null]))), '[0.5,0.75]');
  assert.equal(json(round(c.hazzatNoteBounds(runs, [null, 0.4]))), '[0.2,0.4]');
});

test('a list that does not fit the mark is ignored, so the mark keeps its length split', () => {
  const c = notes();
  const runs = c.hazzatRuns('c'), byLength = json(round(c.hazzatNoteBounds(runs)));
  for (const shares of [[0.5], [0.2, 0.3, 0.4], [0.6, 0.3], [0, 0.5], [0.5, 1], [0.5, 'x'], [-0.1, 0.5]]) {
    assert.equal(json(round(c.hazzatNoteBounds(runs, shares))), byLength, json(shares));
  }
});

test('note times follow a repeated pass sung faster or slower', () => {
  const c = notes();
  const runs = c.hazzatRuns('c'), shares = [0.1, 0.2];
  // the same mark sung over 1.5 s and over 0.75 s: each note at the same share of it
  assert.equal(c.hazzatNoteIndex(runs, [10, 11.5], 0, 10.225, shares), 1);
  assert.equal(c.hazzatNoteIndex(runs, [20, 20.75], 0, 20.1125, shares), 1);
  assert.equal(c.hazzatNoteIndex(runs, [20, 20.75], 0, 20.2, shares), 2);
});

// ---- paste box ----
const paste = {};
runInNewContext(readFileSync(new URL('../dist/client/paste-timings.js', import.meta.url), 'utf8'), paste);
const {parseNotes, checkNotes, TARGETS} = paste.PasteTimings;

test('the paste box takes Hazzat note times as JSON and checks them against each mark', () => {
  assert.equal(TARGETS.hazzatNoteTimings, 'Hazzat notes');
  assert.equal(json(parseNotes('[[0.4], null, [0.3333, null], []]').values), '[[0.4],null,[0.333,null],null]');
  assert.equal(json(parseNotes('{"hazzatNoteTimings": [[0.5]]}').values), '[[0.5]]');
  for (const bad of ['0.4, 0.5', '[[1.2]]', '[[0.5, 0.4]]', '[[0]]', '["x"]', '{"other": []}', '']) assert.ok(parseNotes(bad).error, bad);
  const counts = [2, 1, 3];                          // notes in each mark
  assert.deepEqual({...checkNotes([[0.4], null, [0.3, null]], counts)}, {timed: 2, marks: 2, total: 3});
  assert.match(checkNotes([[0.4], null], counts).error, /2 marks but this Hazzat has 3/);
  assert.match(checkNotes([[0.4, 0.6], null, null], counts).error, /Mark 1 has 2 notes, so it takes 1 note timing, not 2/);
  assert.ok(checkNotes([], []).error);
});

// ---- server ----
function fixture() {
  const db = new DatabaseSync(':memory:');
  const directory = new URL('../drizzle/', import.meta.url);
  for (const file of readdirSync(directory).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, directory), 'utf8'));
  const wrap = (sql, values = []) => ({bind(...args) { return wrap(sql, args); }, async first() { return db.prepare(sql).get(...values) || null; }, async all() { return {results: db.prepare(sql).all(...values)}; }, async run() { return db.prepare(sql).run(...values); }});
  const objects = new Map();
  const BUCKET = {async put(key, body) { objects.set(key, body); }, async head(key) { return objects.has(key) ? {key} : null; }, async get(key) { return objects.has(key) ? {body: objects.get(key)} : null; }};
  const env = {BUCKET, DB: {prepare: wrap, async batch(stmts) { for (const s of stmts) await s.run(); }}, ASSETS: {fetch: () => new Response('asset')}};
  return {db, env};
}
const headers = {'content-type': 'application/json', origin: 'https://test.local', 'oai-authenticated-user-email': 'mikezaki174@gmail.com'};
const id = 'annual/vespers/note-times';
const body = extra => JSON.stringify({title: 'Note times', season: 'annual', service: 'vespers', timings: [], copticTimings: [], hazzatTimings: [1, 2], hazzatLineTimings: [], notationHtml: '<span class="HazzatFont">c x</span>', ...extra});
const put = (f, extra) => app.fetch(new Request('https://test.local/api/project?hymnId=' + id, {method: 'PUT', headers, body: body(extra)}), f.env);
const saved = f => f.db.prepare('SELECT hazzat_note_timings_json AS v FROM hymn_projects WHERE hymn_id = ?').get(id).v;

test('note times are saved and read back, and an older page that leaves them out keeps them', async () => {
  const f = fixture();
  let response = await put(f, {hazzatNoteTimings: [[0.2, 0.5], null]});
  assert.equal(response.status, 200);
  assert.equal(json((await response.json()).project.hazzatNoteTimings), '[[0.2,0.5],null]');
  assert.equal(saved(f), '[[0.2,0.5],null]');
  assert.equal((await put(f, {})).status, 200);                    // no hazzatNoteTimings key at all
  assert.equal(saved(f), '[[0.2,0.5],null]');
  assert.equal((await put(f, {hazzatNoteTimings: [null, [null]]})).status, 200);   // nothing timed: cleared
  assert.equal(saved(f), null);
  response = await put(f, {hazzatNoteTimings: []});
  assert.equal(json((await response.json()).project.hazzatNoteTimings), '[]');
});

test('malformed note times are refused and leave the saved ones alone', async () => {
  const f = fixture();
  await put(f, {hazzatNoteTimings: [[0.3]]});
  for (const bad of [[[0.5, 0.4]], [[1]], [[0]], [['x']], 'nope', [[0.2], 7], [Array(65).fill(null)]]) {
    assert.equal((await put(f, {hazzatNoteTimings: bad})).status, 400, json(bad));
  }
  assert.equal(saved(f), '[[0.3]]');
});

test('new Hazzat notation clears the note times with the mark times', async () => {
  const f = fixture();
  await put(f, {hazzatNoteTimings: [[0.3]]});
  const response = await app.fetch(new Request('https://test.local/api/upload/hazzat?hymnId=' + id, {method: 'PUT', headers: {...headers, 'content-type': 'text/plain'}, body: 'xx'}), f.env);
  assert.equal(response.status, 200);
  assert.equal(saved(f), null);
});

test('Staging vs live: the new column on staging alone is not a difference, and note times are compared', async () => {
  const staging = fixture(), live = fixture();
  const env = {...staging.env, LIVE_DB: live.env.DB, LIVE_MEDIA: live.env.BUCKET, SITE_ENVIRONMENT: 'staging'};
  const get = path => app.fetch(new Request('https://test.local' + path, {headers}), env);
  // staging's database gets the column first (loading the library with the live one attached adds it there too)
  await app.fetch(new Request('https://test.local/api/library', {headers}), staging.env);
  assert.ok(staging.db.prepare('PRAGMA table_info(hymn_projects)').all().some(c => c.name === 'hazzat_note_timings_json'));
  assert.ok(!live.db.prepare('PRAGMA table_info(hymn_projects)').all().some(c => c.name === 'hazzat_note_timings_json'));
  const row = {hymn_id: 'same', title: 'Same', season: 'annual', service: 'vespers', owner_email: 'mikezaki174@gmail.com', status: 'complete', timings_json: '[]', hazzat_timings_json: '[1]', updated_at: 1000};
  for (const db of [staging.db, live.db]) db.prepare(`INSERT INTO hymn_projects (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
  let report = await (await get('/api/sync/compare')).json();
  assert.equal(report.available, true);
  assert.ok(!report.differences.some(d => d.id === 'same'), json(report.differences));
  staging.db.prepare("UPDATE hymn_projects SET hazzat_note_timings_json = '[[0.5]]', updated_at = 2000 WHERE hymn_id = 'same'").run();
  report = await (await get('/api/sync/compare')).json();
  const same = report.differences.find(d => d.id === 'same');
  assert.ok(same && same.areas.includes('Hazzat timings'), json(report.differences));
});
