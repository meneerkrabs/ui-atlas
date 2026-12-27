import assert from "node:assert/strict";
import test from "node:test";
import { launch } from '../cdp.mjs';
import { SCREEN_CHECKS, settle, dpadCheck } from '../render.mjs';
import { decodePng } from '../png.mjs';
import { existsSync } from 'node:fs';

const binary = process.env.CHROME_BIN || ['/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

test('offline viewport capture, layout and focus', async () => {
  assert.ok(binary, 'Set CHROME_BIN');
  const {session, close} = await launch({binary, args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    await session.call('Page.enable');
    const viewport = {width:480,height:320,mobile:false,deviceScaleFactor:1};
    await session.call('Emulation.setDeviceMetricsOverride', viewport);
    const html = '<body><button></button><button hidden></button><div style="width:520px">key.missing</div>';
    await session.call('Page.navigate', {url:'data:text/html,'+encodeURIComponent(html)});
    assert.ok(await session.waitFor('document.querySelectorAll("button").length === 2'));
    await settle(session, new Set(), { quiet: 0 });
    const findings = (await session.evaluate(SCREEN_CHECKS)).findings;
    assert.equal(findings.filter(f => f.check === 'a11y-name').length, 1);
    for (const check of ['overflow','i18n']) assert.ok(findings.some(f => f.check === check));
    assert.equal((await dpadCheck(session)).findings[0].check, 'tv-focus');
    await session.evaluate('document.querySelector("button").focus()');
    assert.equal((await dpadCheck(session)).reachable, 1);
    const {width,height} = decodePng(await session.screenshot(viewport,240));
    assert.deepEqual([width,height],[240,160]);
  } finally { await close(); }
});

test('a missing browser rejects launch without crashing the caller', async () => {
  await assert.rejects(launch({binary:'/nonexistent/browser'}), {code:'ENOENT'});
});
