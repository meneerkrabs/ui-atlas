// Synthetic render checks over loopback HTTP. Headless Chromium never reports
// loadingFinished for a no-store response whose body the page does not read.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { launch, mapCases, matrix, SCREEN_CHECKS, settle, trackRequests, VIEWPORTS } from '../index.mjs';

const binary = process.env.CHROME_BIN || ['/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
const BODY = '{"status":"ok"}';

const page = (script, markup = '<button>Save</button>') =>
  `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">${markup}<script>${script}</script>`;

const PAGES = {
  // The status is all the page needs; the body is left unread.
  unread: page(`fetch('/data/sized').then(function (r) { document.body.dataset.ok = r.ok; });`),
  truncated: page(`fetch('/data/truncated').then(function (r) { document.body.dataset.ok = r.ok; });`),
  unsized: page(`fetch('/data/unsized').then(function (r) { document.body.dataset.ok = r.ok; });`),
  slow: page(`fetch('/data/slow').then(function (r) { return r.text(); }).then(function (t) { document.body.dataset.slow = t; });`),
  broken: page(`fetch('/data/sized').then(function (r) { document.body.dataset.ok = r.ok; });`,
    '<div style="width:3000px">card.title</div><button></button>'),
};

async function serve() {
  const server = createServer((req, res) => {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    const name = req.url.slice(1);
    if (Object.hasOwn(PAGES, name)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(PAGES[name]);
    } else if (name === 'data/sized') {
      res.writeHead(200, { ...headers, 'Content-Length': BODY.length });
      res.end(BODY);
    } else if (name === 'data/truncated') { // promises more than it sends
      res.writeHead(200, { ...headers, 'Content-Length': 64 });
      res.write(BODY);
    } else if (name === 'data/unsized') { // chunked and never finished
      res.writeHead(200, headers);
      res.write(BODY);
    } else if (name === 'data/slow') {
      setTimeout(() => { res.writeHead(200, { ...headers, 'Content-Length': 4 }); res.end('done'); }, 1500);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`,
    close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

async function open(url, viewport, run) {
  assert.ok(binary, 'Set CHROME_BIN');
  const { session, close } = await launch({ binary });
  try {
    const inflight = trackRequests(session);
    await session.call('Page.enable');
    await session.call('Network.enable');
    await session.call('Emulation.setDeviceMetricsOverride', viewport);
    await session.call('Page.navigate', { url });
    return await run(session, inflight);
  } finally { await close(); }
}

test('an unread no-store body does not hold settle until its timeout', async () => {
  const server = await serve();
  try {
    await open(`${server.base}/unread`, VIEWPORTS.desktop, async (session, inflight) => {
      assert.ok(await session.waitFor('document.body && document.body.dataset.ok === "true"'));
      const start = Date.now();
      assert.equal(await settle(session, inflight, { timeout: 12000 }), true);
      assert.equal(inflight.size, 0);
      assert.ok(Date.now() - start < 6000, `settle took ${Date.now() - start} ms`);
    });
  } finally { await server.close(); }
});

for (const name of ['truncated', 'unsized']) {
  test(`${name === 'unsized' ? 'an' : 'a'} ${name} body stays pending and settle reports the timeout`, async () => {
    const server = await serve();
    try {
      await open(`${server.base}/${name}`, VIEWPORTS.desktop, async (session, inflight) => {
        assert.ok(await session.waitFor('document.body && document.body.dataset.ok === "true"'));
        assert.equal(await settle(session, inflight, { timeout: 2500 }), false);
        assert.equal(inflight.size, 1);
      });
    } finally { await server.close(); }
  });
}

test('a slow response is still waited for', async () => {
  const server = await serve();
  try {
    await open(`${server.base}/slow`, VIEWPORTS.desktop, async (session, inflight) => {
      assert.equal(await settle(session, inflight, { timeout: 12000 }), true);
      assert.equal(await session.evaluate('document.body.dataset.slow'), 'done');
    });
  } finally { await server.close(); }
});

test('every viewport renders clean, and a seeded layout regression is reported', async () => {
  const server = await serve();
  try {
    const plan = matrix(Object.keys(VIEWPORTS), ['loaded'], [{ id: 'unread' }, { id: 'broken' }]);
    const results = await mapCases(plan, 2, ({ profileId, screen }) =>
      open(`${server.base}/${screen.id}`, VIEWPORTS[profileId], async (session, inflight) => {
        assert.ok(await session.waitFor('document.body && document.body.dataset.ok === "true"'));
        assert.equal(await settle(session, inflight, { timeout: 12000 }), true);
        const { findings } = await session.evaluate(SCREEN_CHECKS);
        return { screen: screen.id, checks: [...new Set(findings.map(f => f.check))].sort() };
      }));
    assert.equal(results.length, Object.keys(VIEWPORTS).length * 2);
    for (const { screen, checks } of results) {
      assert.deepEqual(checks, screen === 'unread' ? [] : ['a11y-name', 'i18n', 'overflow']);
    }
  } finally { await server.close(); }
});
