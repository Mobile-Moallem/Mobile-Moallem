import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../dist/client/site.js', import.meta.url), 'utf8');
const clockSource = source.slice(source.indexOf('let latencyContext'), source.indexOf('let karaokeFrame'));

function load(latency = 0) {
  class FakeContext { constructor() { this.outputLatency = latency; this.baseLatency = 0; this.state = 'running'; } }
  const c = {window: {AudioContext: FakeContext}, WeakMap, Math, Number, performance: {now: () => 0}};
  runInNewContext(clockSource, c);
  return c;
}
const player = (currentTime, extra = {}) => ({currentTime, paused: false, seeking: false, playbackRate: 1, ...extra});

test('a paused player shows exactly where it stopped', () => {
  const c = load(0.2);
  assert.equal(c.heardTime(player(12.5, {paused: true}), 0), 12.5);
});

test('glides between the browser\'s few position reports', () => {
  const c = load();
  const p = player(10);
  assert.equal(c.heardTime(p, 1000), 10);
  assert.ok(Math.abs(c.heardTime(p, 1100) - 10.1) < 1e-9); // no new report yet, still moves
  p.playbackRate = 0.5; p.currentTime = 10.2;
  assert.ok(Math.abs(c.heardTime(p, 1300) - 10.2) < 1e-9);
  assert.ok(Math.abs(c.heardTime(p, 1500) - 10.3) < 1e-9);
});

test('a late report never pulls the highlight backwards', () => {
  const c = load();
  const p = player(5);
  c.heardTime(p, 0);
  assert.ok(Math.abs(c.heardTime(p, 240) - 5.24) < 1e-9);
  p.currentTime = 5.2; // report arrives late
  assert.ok(c.heardTime(p, 241) >= 5.24);
});

test('steps back by the output delay, but not before where playback started', () => {
  const c = load(0.2);
  const p = player(30, {paused: true});
  c.heardTime(p, 0); // tapped a mark at 30 s
  p.paused = false;
  assert.equal(c.heardTime(p, 100), 30); // would be 29.9 without the floor
  p.currentTime = 31;
  assert.ok(Math.abs(c.heardTime(p, 1000) - 30.8) < 1e-9);
});

test('the output delay is capped at half a second', () => {
  const c = load(3);
  const p = player(20);
  c.heardTime(p, 0);
  p.currentTime = 50; // a loop or seek while playing resets the floor
  assert.equal(c.heardTime(p, 10), 50);
  p.currentTime = 51.99;
  assert.ok(Math.abs(c.heardTime(p, 2000) - 51.49) < 1e-9);
});

test('no audio context means no delay correction', () => {
  const c = {window: {}, WeakMap, Math, Number, performance: {now: () => 0}};
  runInNewContext(clockSource, c);
  const p = player(8);
  c.heardTime(p, 0);
  assert.equal(c.heardTime(p, 0), 8);
});

const fillSource = source.slice(source.indexOf('function fillTimingGaps('), source.indexOf('function hazzatPlaybackTimings('));
test('untimed marks between two timed ones get a time, so none is skipped', () => {
  const c = {Math, Number, Array};
  runInNewContext(fillSource, c);
  // equal sizes: evenly spaced
  assert.deepEqual([...c.fillTimingGaps([2, null, 4, null, null, 7])], [2, 3, 4, 5, 6, 7]);
  // a longer mark gets more of the time
  assert.deepEqual([...c.fillTimingGaps([0, null, 4], [3, 1, 1])], [0, 3, 4]);
  // leading and trailing untimed marks stay untimed; the saved array is not changed
  const saved = [null, 1, null, 3, null];
  assert.deepEqual([...c.fillTimingGaps(saved)], [null, 1, 2, 3, null]);
  assert.deepEqual(saved, [null, 1, null, 3, null]);
});

const noteSource = source.slice(source.indexOf('const HAZZAT_GLYPHS'), source.indexOf('function inkHazzatRun('));
function notes() { const c = {Array, Number, Math, Object}; runInNewContext(noteSource, c); return c; }

test('a long held note drawn with several letters is one note', () => {
  const c = notes();
  assert.equal(c.hazzatRuns('zz').length, 1);       // one long bottom line
  assert.equal(c.hazzatRuns('xx').length, 2);       // two long lines, the upper one stepped
  const zqw = c.hazzatRuns('zqw');                   // a long bottom line, then a short step up at the end
  assert.equal(zqw.length, 2);
  assert.deepEqual(JSON.stringify([zqw[0].level, zqw[1].level]), '[0,1]');
  assert.ok(zqw[0].x1 - zqw[0].x0 > 2000);
  assert.equal(JSON.stringify(c.hazzatRuns('c').map(r => r.level)), '[0,1,2]'); // a three-step staircase
  assert.equal(c.hazzatRuns('x.x').length, 4);      // a dot breaks the lines
});

test('each line of a mark gets time by its own length: a held line stays lit, every step gets its turn', () => {
  const c = notes();
  const zqw = c.hazzatRuns('zqw'), filled = [10, 13, 30];
  // the long bottom line holds for ~78% of the mark, then the short step up
  for (const t of [10, 10.5, 11.1]) assert.equal(c.hazzatNoteIndex(zqw, filled, 0, t), 0);
  assert.equal(c.hazzatNoteIndex(zqw, filled, 0, 11.3), 1);
  // a single line never changes
  assert.equal(c.hazzatNoteIndex(c.hazzatRuns('zz'), filled, 1, 14), 0);
  // a three-step staircase: equal thirds, so no step is a flash; a breath after it does not stretch it
  const cc = c.hazzatRuns('c');
  assert.equal(c.hazzatNoteIndex(cc, filled, 1, 13.3), 0);
  assert.equal(c.hazzatNoteIndex(cc, filled, 1, 13.9), 1);
  assert.equal(c.hazzatNoteIndex(cc, filled, 1, 14.5), 2);
  assert.equal(c.hazzatNoteIndex(cc, filled, 1, 25), 2);
});

// What the follow-along lit before symbols were taught to it: these marks must keep their notes and timing.
const plain = {
  z: [[10, 1153, 0]], zz: [[10, 2215, 0]], xx: [[10, 2215, 0], [210, 2415, 1]], zqw: [[10, 2174, 0], [1772, 2374, 1]],
  c: [[10, 1153, 0], [210, 1353, 1], [410, 1553, 2]], 'x.x': [[10, 1153, 0], [210, 1353, 1], [2272, 3415, 0], [2472, 3615, 1]],
  'cd.': [[10, 1153, 0], [210, 1353, 1], [410, 2547, 2]], 'xs.': [[10, 1153, 0], [210, 2347, 1]],
  xaz: [[10, 1153, 0], [210, 1353, 1], [2614, 3757, 0]], '+x': [[710, 1853, 0], [910, 2053, 1]],
  '-cc': [[822, 3027, 0], [1022, 3227, 1], [1222, 3427, 2]],
};
const lines = runs => JSON.stringify(runs.map(r => [r.x0, r.x1, r.level]));

test('marks with only lines keep the notes they had', () => {
  const c = notes();
  for (const [token, expected] of Object.entries(plain)) assert.equal(lines(c.hazzatRuns(token)), JSON.stringify(expected), token);
});

test('~ is a note of its own, one full note long, read in order of where it starts', () => {
  const c = notes();
  const xS = c.hazzatRuns('xS');                    // bottom line, top line, then the ~
  assert.equal(xS.length, 3);
  assert.equal(JSON.stringify(xS.map(r => r.level ?? r.ch)), '[0,1,"S"]');
  assert.deepEqual([xS[2].x0, xS[2].x1, xS[2].at], [1062 - 700, 1062 - 700 + 1143, 1062]);
  const Ad = c.hazzatRuns('Ad');                    // the ~ comes first, then the line
  assert.equal(JSON.stringify(Ad.map(r => r.level ?? r.ch)), '["A",2]');
  assert.deepEqual([Ad[0].x0, Ad[0].x1], [-900, 243]);
  const zAz = c.hazzatRuns('zAz');                  // the ~ does not break the held bottom line
  assert.equal(JSON.stringify(zAz.map(r => r.level ?? r.ch)), '[0,"A"]');
  assert.deepEqual([zAz[0].x0, zAz[0].x1], [10, 2215]);
});

test('directions take no time and light with the note they lead into', () => {
  const c = notes();
  const filled = [10, 13];
  // the note lit at each moment, as it was when the arrows were ignored (filled = [10, 13])
  const times = [10, 10.3, 10.6, 10.9, 11.2, 11.5, 11.8, 12.1, 12.5];
  const lit = {xaz: [0, 0, 0, 1, 1, 2, 2, 2, 2], '+x': [0, 0, 0, 1, 1, 1, 1, 1, 1], '-cc': [0, 0, 0, 0, 1, 1, 1, 2, 2]};
  for (const token of ['xaz', '+x', '-cc']) {
    const {runs, symbols} = c.hazzatNotes(token);
    assert.equal(lines(runs), JSON.stringify(plain[token]), token);
    assert.equal(JSON.stringify(times.map(t => c.hazzatNoteIndex(runs, filled, 0, t))), JSON.stringify(lit[token]), token);
    assert.equal(symbols.length, 1, token);
  }
  assert.equal(c.hazzatNotes('xaz').symbols[0].note, 2);  // the wavy arrow leads into the z after it
  assert.equal(c.hazzatNotes('+x').symbols[0].note, 0);   // the first (bottom) line of the x
  assert.equal(c.hazzatNotes('-cc').symbols[0].note, 0);  // the long bottom line
  const ca = c.hazzatNotes('ca');                          // nothing follows: the wavy arrow goes with the last line
  assert.equal(ca.symbols[0].note, ca.runs.length - 1);
  assert.deepEqual({...c.hazzatNotes('zj').symbols[0]}, {ch: 'j', at: 1062, note: 0, last: 0});  // the underline lights with the notes over it
  const xS = c.hazzatNotes('xS');                          // a ~ is drawn when its own note is sung
  assert.deepEqual({...xS.symbols[0]}, {ch: 'S', at: 1062, note: 2});
});

test('the many-line letters draw every line', () => {
  const c = notes();
  assert.equal(JSON.stringify(c.hazzatRuns('u').map(r => r.level)), '[0,1,2,3,4,5,6]');
  assert.equal(lines(c.hazzatRuns('u').slice(0, 1)), '[[10,612,0]]');
  assert.equal(lines(c.hazzatRuns('Z')), '[[1084,2285,6]]');
  assert.equal(JSON.stringify(c.hazzatRuns('X').map(r => r.level)), '[5,6]');
  assert.equal(JSON.stringify(c.hazzatRuns('N').map(r => r.level)), '[1,2,3,4,5,6]');
});

test('an up or down arrow stays lit while the notes after it climb or fall; the wavy arrow only with its note', () => {
  const c = notes();
  const lit = (token, symbol) => {
    const {runs, symbols} = c.hazzatNotes(token);
    return JSON.stringify(runs.map((_, note) => c.hazzatSymbolLit(symbols[symbol], note)));
  };
  assert.equal(lit('+x', 0), '[true,true]');                 // both lines of the x
  assert.equal(lit('+xx', 0), '[true,true]');                // to the end of the mark
  assert.equal(lit('-cc', 0), '[true,true,true]');
  assert.equal(lit('+x-x', 0), '[true,true,false,false]');   // until the next arrow
  assert.equal(lit('+x-x', 1), '[false,false,true,true]');
  assert.equal(lit('xaz', 0), '[false,false,true]');         // the wavy arrow: just the note it leads into
  assert.equal(lit('caw', 0), '[false,false,false,true,false]');
  assert.equal(lit('zj', 0), '[true]');                      // the underline: the whole mark
  assert.deepEqual({...c.hazzatNotes('-cc').symbols[0]}, {ch: '-', at: 0, note: 0, last: 2});
});

test('two ~ in a mark are two notes, sung in turn; a symbol on its own still lights whole', () => {
  const c = notes();
  const AS = c.hazzatRuns('AS');                             // stacked: the lower ~ first
  assert.equal(JSON.stringify(AS.map(r => r.ch)), '["A","S"]');
  assert.equal(c.hazzatLightsByNote(AS), true);
  const filled = [10, 13];
  assert.equal(c.hazzatNoteIndex(AS, filled, 0, 10.2), 0);
  assert.equal(c.hazzatNoteIndex(AS, filled, 0, 11), 1);
  assert.equal(c.hazzatLightsByNote(c.hazzatRuns('S')), false);   // one ~ alone
  assert.equal(c.hazzatLightsByNote(c.hazzatRuns('aS')), false);  // one ~ and an arrow
  assert.equal(c.hazzatLightsByNote(c.hazzatRuns('.')), false);   // a dot
  assert.equal(c.hazzatLightsByNote(c.hazzatRuns('z')), true);
});

test('the underlined part is sung fast: its notes share one full note of time', () => {
  const c = {Array, Number, Math, Object, Map};
  runInNewContext(noteSource, c);
  const fastRuns = token => JSON.stringify(c.hazzatRuns(token).map(r => r.fast !== undefined));
  assert.equal(fastRuns('cJ'), '[true,true,true]');           // all three steps are over the forward arrow
  assert.equal(fastRuns('xzzzj'), '[false,false]');           // the long held line is mostly not underlined
  assert.equal(JSON.stringify(c.hazzatNoteLengths(c.hazzatRuns('cJ')).map(Math.round)), '[381,381,381]');
  assert.equal(JSON.stringify(c.hazzatNoteLengths(c.hazzatRuns('zzJ')).map(Math.round)), '[1143]');
  // marks without an underline keep their lengths, so their timing is unchanged
  for (const token of ['c', 'zqw', 'xaz', '+x', '-cc']) {
    const runs = c.hazzatRuns(token);
    assert.equal(JSON.stringify(c.hazzatNoteLengths(runs)), JSON.stringify(runs.map(r => r.x1 - r.x0)), token);
    assert.ok(runs.every(r => !('fast' in r)), token);
  }
  // a fast part takes less of the mark: in "cJq" the three underlined steps pass quickly, then q holds
  const filled = [10, 13];
  const cJ = c.hazzatRuns('cJq');
  assert.equal(JSON.stringify(cJ.map(r => r.fast !== undefined)), '[true,true,true,false]');
  assert.equal(c.hazzatNoteIndex(cJ, filled, 0, 10.5), 2);    // the third quick step after half a second
  assert.equal(c.hazzatNoteIndex(cJ, filled, 0, 10.7), 3);    // and on q by 0.7 s
  assert.equal(c.hazzatNoteIndex(c.hazzatRuns('cq'), filled, 0, 10.7), 0); // without the arrow: still on the first line
});

test('the underline lights only while its fast notes are sung', () => {
  const c = notes();
  const lit = token => { const {runs, symbols} = c.hazzatNotes(token); return JSON.stringify(runs.map((_, note) => c.hazzatSymbolLit(symbols.find(y => 'jJ'.includes(y.ch)), note))); };
  assert.equal(lit('cJq'), '[true,true,true,false]');   // the three steps over the arrow, not the q after it
  assert.equal(lit('zj'), '[true]');
  assert.equal(lit('zzzzj'), '[true]');                  // nothing mostly under it: lit for the whole mark
});
