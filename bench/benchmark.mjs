import assert from 'node:assert/strict';
import { launch, mapCases, matrix, SCREEN_CHECKS, VIEWPORTS } from '../index.mjs';

const binary = process.env.CHROME_BIN;
assert.ok(binary, 'set CHROME_BIN');
const cases = matrix(Object.keys(VIEWPORTS), ['light','dark'], [{id:'layout'}]);
async function render({profileId, scenarioId}) {
  const {session, close} = await launch({binary, args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    await session.call('Page.enable');
    const viewport = VIEWPORTS[profileId];
    await session.call('Emulation.setDeviceMetricsOverride', viewport);
    const html = `<meta name="viewport" content="width=device-width"><style>body{background:${scenarioId==='light'?'white':'black'}}div{height:50vh;width:50vw;background:#369}</style><div></div>`;
    await session.call('Page.navigate', {url:'data:text/html,'+encodeURIComponent(html)});
    assert.ok(await session.waitFor('document.querySelector("div") && document.readyState === "complete"'));
    const checks = await session.evaluate(SCREEN_CHECKS);
    assert.deepEqual(checks.findings, []);
    return { checks, png: await session.screenshot(viewport) };
  } finally { await close(); }
}
async function measure(jobs) {
  const start = performance.now();
  const result = await mapCases(cases,jobs,render);
  console.log(`${cases.length} cases, jobs=${jobs}: ${Math.round(performance.now()-start)} ms`);
  return result;
}
const serial = await measure(1);
const parallel = await measure(2);
assert.deepEqual(parallel, serial);
console.log('Identical PNG bytes and check results.');
