import assert from "node:assert/strict";
import test from "node:test";
import { VIEWPORTS, matrix, mapCases } from '../matrix.mjs';

test('stable matrix, no colliding outputs', () => {
  assert.deepEqual(Object.values(VIEWPORTS).map(v => [v.width,v.height,v.deviceScaleFactor,v.mobile]),
    [[1440,900,1,false],[393,852,2.75,true],[960,540,2,false],[1920,1080,2,false]]);
  const screens = [{id:'one'}, {id:'two'}];
  assert.deepEqual(matrix(['p'],['a','b'],screens).map(c => c.key), ['p/a/one','p/a/two','p/b/one','p/b/two']);
  assert.throws(() => matrix(['p','p'],['a'],screens), /duplicate/);
  assert.throws(() => matrix(['p'],['..'],screens), /invalid/);
});

test('bounded parallelism preserves order and drains active work on failure', async () => {
  let active = 0, peak = 0;
  const work = async ms => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, ms));
    active--;
    if (!ms) throw Error('failed');
    return ms;
  };
  assert.deepEqual(await mapCases([30,1,2],2,work), [30,1,2]);
  assert.equal(peak,2);
  await assert.rejects(mapCases([10,0,1],2,work), /failed/);
  assert.equal(active,0);
  for (const n of [0,1.5,9,NaN]) await assert.rejects(mapCases([],n,work), RangeError);
  assert.deepEqual(await mapCases([],1,work), []);
});
