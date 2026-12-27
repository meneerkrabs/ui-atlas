export const VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }),
  phone: Object.freeze({ width: 393, height: 852, deviceScaleFactor: 2.75, mobile: true }),
  wide: Object.freeze({ width: 960, height: 540, deviceScaleFactor: 2, mobile: false }),
  large: Object.freeze({ width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false }),
});

export function matrix(profileIds, scenarioIds, screens) {
  const seen = new Set();
  const cases = [];
  for (const profileId of profileIds) {
    for (const scenarioId of scenarioIds) {
      for (const screen of screens) {
        const ids = [profileId, scenarioId, screen.id];
        if (!ids.every(id => typeof id === 'string' && /^[a-z0-9_-]+$/i.test(id))) throw Error('invalid case id');
        const key = ids.join('/');
        if (seen.has(key.toLowerCase())) throw Error(`duplicate case ${key}`);
        seen.add(key.toLowerCase());
        cases.push({ key, profileId, scenarioId, screen });
      }
    }
  }
  return cases;
}

/** Independent jobs only. Stop scheduling on failure, but drain before returning. */
export async function mapCases(cases, jobs, render) {
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new RangeError('jobs must be 1..8');
  const results = new Array(cases.length);
  let cursor = 0;
  async function worker() {
    while (cursor < cases.length) {
      const i = cursor++;
      try { results[i] = await render(cases[i]); }
      catch (error) { cursor = cases.length; throw error; }
    }
  }
  const workers = Array.from({ length: Math.min(jobs, cases.length) }, worker);
  const failure = (await Promise.allSettled(workers)).find(w => w.status === 'rejected');
  if (failure) throw failure.reason;
  return results;
}
