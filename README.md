# ui-atlas

Run Chromium layout checks at several viewport sizes, save screenshots and
assemble a static HTML report. ESM for Node 22.24.0 or newer. No npm
dependencies, browser downloads, fixtures or baseline images. Supply a local
Chrome or Chromium executable. The driver uses Node's WebSocket and raw CDP.

## Example

Install the package, set `CHROME_BIN` to an absolute executable path and run
this module in an empty directory. The HTML is a synthetic data URL. For a
local app, replace the URL and wait condition and configure loopback routing.

```js
import { writeFileSync } from 'node:fs';
import { VIEWPORTS, matrix, mapCases, launch, SCREEN_CHECKS, renderGallery } from 'ui-atlas';

const plan = matrix(['desktop', 'phone'], ['normal'], [{ id: 'form' }]);
const cases = await mapCases(plan, 2, async ({ profileId, scenarioId, screen }) => {
  const { session, close } = await launch({
    binary: process.env.CHROME_BIN,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    const viewport = VIEWPORTS[profileId];
    await session.call('Page.enable');
    await session.call('Emulation.setDeviceMetricsOverride', viewport);
    const html = '<meta name="viewport" content="width=device-width"><button>Save</button>';
    await session.call('Page.navigate', { url: 'data:text/html,' + encodeURIComponent(html) });
    if (!await session.waitFor('document.querySelector("button") !== null')) throw Error('not ready');
    const { findings } = await session.evaluate(SCREEN_CHECKS);
    const screenshot = `${profileId}-${scenarioId}-${screen.id}.png`;
    writeFileSync(screenshot, await session.screenshot(viewport));
    return { profile: profileId, scenario: scenarioId, screen: screen.id,
      screenLabel: 'Form', screenshot, findings };
  } finally { await close(); }
});
writeFileSync('index.html', renderGallery({ cases, profiles: {}, engines: {},
  commit: 'local', startedAt: new Date().toISOString() }));
```

## Contracts

- `VIEWPORTS` contains desktop, phone, wide and large CDP metrics. These set
  geometry, not the user agent, keyboard behavior or touch capabilities.
  `matrix(profiles, scenarios, screens)` preserves input order. IDs use ASCII
  letters, digits, `_` and `-`. Case-insensitive key collisions are errors.
- `mapCases(plan, jobs, render)` schedules 1–8 independent async jobs and
  returns results in plan order. On rejection, it stops assigning work and
  waits for active jobs. Use separate browser profiles, fixture state, logs
  and output paths. Use one job for shared mutable state.
- `launch` creates a temporary profile. Always `await close()` in `finally`.
  `trackRequests(session)` returns a live Set of outstanding request IDs; call
  it before `Network.enable` and pass the Set to `settle(session, inflight)`.
  Headless Chromium reports no end for a `no-store` response whose body the
  page never reads, so the tracker also ends a request when all bytes of its
  `Content-Length` arrived. Compressed or unsized responses stay pending; send
  a `Content-Length` from your fixture server. `settle` returns `false` on
  timeout. Its idle wait is best effort, not a readiness assertion. Use
  `waitFor` for page-specific assertions.
- `SCREEN_CHECKS` is a browser expression. It reports overflow, clipped text,
  missing names, broken images and likely untranslated keys. Set
  `window.__ATLAS_TOUCH__ = true` for small target warnings. `screenChecks(extra)`
  accepts additional trusted in-page JavaScript with `add(check, severity,
  message, element)` available. `dpadCheck(session, { maxNodes: 40 })` walks
  arrow navigation and checks focus styles. It changes focus and tags elements;
  take the screenshot first. Checks are heuristics, not an accessibility audit.
- `session.screenshot(viewport, maxWidth = 1920)` returns PNG bytes.
  `decodePng(buffer)` handles non-interlaced 8-bit RGB/RGBA screenshots,
  limits inflated rows to 128 MiB and does not check CRCs. `diffRatio(a,b,
  { tolerance: 24 })` counts pixels exceeding the tolerance in any RGB
  channel, ignoring alpha. Different sizes return 1.
- Use trusted pages, scripts and report inputs only. Keep screenshot links
  relative. The driver does not enforce a network sandbox. For strict offline
  runs isolate the process at OS level.

## Development

With `CHROME_BIN` exported, run `npm run build` (load the ESM graph; no
transpilation), `npm test`, `npm run benchmark` and `npm pack`. The benchmark
runs the same eight synthetic renders with one and two workers and requires
byte-identical screenshots and identical check results. Timings depend on
browser startup and host load. Tests require a working browser, not a mock.

MIT © 2026 meneerkrabs. The PNG reader and comparator are also distributed
in meneerkrabs/responsive-ui-lab under the same license.
