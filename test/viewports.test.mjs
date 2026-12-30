import assert from 'node:assert/strict';
import test from 'node:test';
import { launch, VIEWPORTS, SCREEN_CHECKS, decodePng } from '../index.mjs';

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test(`synthetic layout: ${name}`, {timeout: 30000}, async () => {
    const binary = process.env.CHROME_BIN || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
    const {session, close} = await launch({binary, args:['--host-resolver-rules=MAP * ~NOTFOUND']});
    try {
      await session.call('Page.enable');
      await session.call('Emulation.setDeviceMetricsOverride', viewport);
      const html = `<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1">
        <style>body{margin:0}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}</style>
        <main><button>Birch</button><button>Fern</button><button>Iris</button></main>`;
      await session.call('Page.navigate', {url: 'data:text/html,' + encodeURIComponent(html)});
      assert.ok(await session.waitFor('document.querySelectorAll("button").length === 3'));
      const overflows = async () => (await session.evaluate(SCREEN_CHECKS)).findings.some(f => f.check === 'overflow');
      assert.equal(await overflows(), false);
      const image = decodePng(await session.screenshot(viewport, 240));
      assert.equal(image.width, 240);
      assert.ok(Math.abs(image.height - 240 * viewport.height / viewport.width) <= 1);
      await session.evaluate('document.querySelector("main").style.width = "150vw"');
      assert.equal(await overflows(), true);
    } finally { await close(); }
  });
}
