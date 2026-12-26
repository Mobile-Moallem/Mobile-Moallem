// Timing notes inside Hazzat marks by ear (note-tapping.js): each tap gives the next note of the mark
// playing, saved as how far through the mark it starts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const tapping = {};
runInNewContext(readFileSync(new URL('../dist/client/note-tapping.js', import.meta.url), 'utf8'), tapping);
const {tap, undo, withShares} = tapping.NoteTapping;
const source = readFileSync(new URL('../dist/client/site.js', import.meta.url), 'utf8');
const c = {Array, Number, Math, Object, Map};
runInNewContext(source.slice(source.indexOf('const HAZZAT_GLYPHS'), source.indexOf('function inkHazzatRun(')), c);
const json = value => JSON.stringify(value);

test('each tap gives the next note of the mark playing', () => {
  const mark = {index: 4, start: 10, end: 12, notes: 3};
  let r = tap(null, mark, 10.5);
  assert.equal(json(r.shares), '[0.25,null]'); assert.equal(r.note, 2);
  r = tap(r.state, mark, 11.2);
  assert.equal(json(r.shares), '[0.25,0.6]'); assert.equal(r.note, 3);
  assert.equal(tap(r.state, mark, 11.5).error, 'all-timed');          // a 3-note mark takes 2 taps
});

test('a tap outside the mark, too close, or on a one-note mark is refused', () => {
  const mark = {index: 0, start: 10, end: 12, notes: 3};
  assert.equal(tap(null, mark, 12).error, 'outside');
  assert.equal(tap(null, mark, 10).error, 'outside');
  assert.equal(tap(null, {index: 1, start: 10, end: 12, notes: 1}, 11).error, 'one-note');
  const first = tap(null, mark, 11);
  assert.equal(tap(first.state, mark, 10.9).error, 'too-close');      // before the note already tapped
  assert.equal(tap(first.state, mark, 11.0004).error, 'too-close');   // the same moment
});

test('moving on to another mark (or another pass of the same mark) starts its taps afresh', () => {
  const a = {index: 0, start: 10, end: 12, notes: 2}, b = {index: 1, start: 12, end: 15, notes: 3};
  let r = tap(null, a, 11);
  r = tap(r.state, b, 13.5);
  assert.equal(json(r.shares), '[0.5,null]');
  const again = {...a, start: 40, end: 42};                           // a repeat pass of mark 0
  assert.equal(json(tap(r.state, again, 41.5).shares), '[0.75]');
});

test('Backspace undoes the last tap', () => {
  const mark = {index: 2, start: 0, end: 4, notes: 3};
  let r = tap(tap(null, mark, 1).state, mark, 3);
  r = undo(r.state);
  assert.equal(json(r.shares), '[0.25,null]');
  r = tap(r.state, mark, 2);
  assert.equal(json(r.shares), '[0.25,0.5]');
  assert.equal(undo(undo(undo(r.state).state).state).error, 'nothing');
});

test("a mark's taps replace only that mark in the hymn's note times", () => {
  assert.equal(json(withShares([[0.2], null], 4, 2, [0.5, null])), '[[0.2],null,[0.5,null],null]');
  assert.equal(json(withShares([[0.2], [0.4]], 2, 1, [null])), '[[0.2],null]');
  assert.equal(json(withShares(undefined, 2, 0, null)), '[null,null]');
});

test('a mark with note times runs to the next mark, so a late note can be placed; without, unchanged', () => {
  const runs = c.hazzatRuns('c');                                     // three notes, about 1.9 s by length
  const filled = [10, 15];                                            // but the next mark starts at 15 s
  assert.equal(json(c.hazzatMarkSpan(runs, filled, 0)), json({start: 10, end: 10 + 3429 / 1100 * 0.6}));
  assert.equal(json(c.hazzatMarkSpan(runs, filled, 0, true)), '{"start":10,"end":15}');
  assert.equal(c.hazzatSharesFit(runs, [0.5, null]), true);
  for (const shares of [undefined, [null, null], [0.5], [0.6, 0.5]]) assert.equal(c.hazzatSharesFit(runs, shares), false, json(shares));
});

test('round trip: the follow-along moves to each note at the moment it was tapped', () => {
  for (const [token, filled, taps] of [['c', [10, 15], [10.8, 13.9]], ['zc', [3, 6.2], [4, 5.5]], ['+xx', [0, 4], [3.1]], ['cJq', [20, 22], [20.3, 20.6, 21.5]]]) {
    const runs = c.hazzatRuns(token), mark = {index: 0, ...c.hazzatMarkSpan(runs, filled, 0, true), notes: runs.length};
    let state = null, shares;
    for (const time of taps) ({state, shares} = tap(state, mark, time));
    taps.forEach((time, k) => {
      assert.equal(c.hazzatNoteIndex(runs, filled, 0, time - 0.01, shares), k, token + ' just before tap ' + (k + 1));
      assert.equal(c.hazzatNoteIndex(runs, filled, 0, time + 0.01, shares), k + 1, token + ' just after tap ' + (k + 1));
    });
  }
});

test('in the page the script offers refresh(), which site.js calls on every render', () => {
  const page = {document: {readyState: 'complete', getElementById: () => null, addEventListener() {}}, window: {addEventListener() {}}};
  runInNewContext(readFileSync(new URL('../dist/client/note-tapping.js', import.meta.url), 'utf8'), page);
  assert.equal(typeof page.NoteTapping.refresh, 'function');
  page.NoteTapping.refresh();                                         // no panel on the page: does nothing
  assert.match(source, /globalThis\.NoteTapping\?\.refresh\?\.\(\)/);
});
