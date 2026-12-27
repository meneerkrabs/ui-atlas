// Static HTML gallery for one atlas run: rows are screen x scenario, columns
// are device profiles, each cell a screenshot with its findings.

const SEVERITY_ORDER = ["high", "medium", "low"];
const caseId = (c) => `case-${c.profile}-${c.scenario}-${c.screen}`;

function reviewBadge(review) {
  if (!review) return "";
  if (review.error) return ` <span class="b err" title="${esc(review.error)}">review failed</span>`;
  if (review.skipped) return ` <span class="b dim">review: ${esc(review.skipped)}</span>`;
  const high = review.issues.filter((i) => i.severity === "high").length;
  const cls = high ? "err" : review.issues.length ? "warn" : "ok";
  return ` <span class="b ${cls}">review: ${review.issues.length} issue${review.issues.length === 1 ? "" : "s"}${high ? `, ${high} high` : ""}${review.unchanged ? " · unchanged" : ""}</span>`;
}

function reviewList(review) {
  if (!review || !review.issues) return "";
  const items = review.issues.map((i) => `<li class="${esc(i.severity)}"><b>${esc(i.severity)} · ${esc(i.category)}</b> ${esc(i.where)}: ${esc(i.problem)}<br><i>${esc(i.suggestion)}</i></li>`).join("");
  return `<details${review.issues.some((i) => i.severity === "high") ? " open" : ""}><summary>review</summary><p>${esc(review.summary)}</p>${items ? `<ul>${items}</ul>` : ""}</details>`;
}

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function renderGallery(summary) {
  const profiles = [...new Set(summary.cases.map((c) => c.profile))];
  const rows = new Map();
  for (const c of summary.cases) {
    const key = `${c.screen}\u0000${c.scenario}`;
    if (!rows.has(key)) rows.set(key, { screen: c.screen, screenLabel: c.screenLabel, scenario: c.scenario, cells: Object.create(null) });
    rows.get(key).cells[c.profile] = c;
  }
  const totals = summary.cases.reduce((acc, c) => {
    for (const f of c.findings) acc[f.severity] = (acc[f.severity] ?? 0) + 1;
    return acc;
  }, {});
  const cell = (c) => {
    if (!c) return "<td class=empty>—</td>";
    const errors = c.findings.filter((f) => f.severity === "error").length;
    const warnings = c.findings.length - errors;
    const badge = c.failed ? `<span class="b err">run failed</span>`
      : errors ? `<span class="b err">${errors} error${errors > 1 ? "s" : ""}</span>` : "<span class='b ok'>ok</span>";
    const warn = warnings ? ` <span class="b warn">${warnings} warning${warnings > 1 ? "s" : ""}</span>` : "";
    const list = c.findings.map((f) => `<li class="${esc(f.severity)}"><b>${esc(f.check)}</b> ${esc(f.message)}${f.where ? `<br><code>${esc(f.where)}</code>` : ""}</li>`).join("");
    const shot = c.screenshot ? `<a href="${esc(c.screenshot)}" target=_blank><img loading=lazy src="${esc(c.screenshot)}" alt=""></a>` : "";
    return `<td id="${esc(caseId(c))}">${shot}<div>${badge}${warn}${reviewBadge(c.review)}</div>${list ? `<details><summary>findings</summary><ul>${list}</ul></details>` : ""}${reviewList(c.review)}</td>`;
  };
  const reviewed = summary.cases.filter((c) => c.review && c.review.issues);
  const reviewIssues = reviewed.flatMap((c) => c.review.issues.map((issue) => ({ ...issue, c })))
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  const reviewSection = summary.review ? `<h2>Agent review</h2>
<p>${esc(summary.review.engine)}${summary.review.model ? ` (${esc(summary.review.model)})` : ""} · ${reviewed.length} screen(s) reviewed${summary.review.baseline ? ` against ${esc(summary.review.baseline)}` : ""} ·
${SEVERITY_ORDER.map((s) => `${reviewIssues.filter((i) => i.severity === s).length} ${s}`).join(" · ")}</p>
${reviewIssues.length ? `<table class=issues><tr><th>severity</th><th>screen</th><th>where</th><th>problem</th><th>suggestion</th></tr>
${reviewIssues.map((i) => `<tr class="${esc(i.severity)}"><td>${esc(i.severity)}<br><small>${esc(i.category)}</small></td><td><a href="#${esc(caseId(i.c))}">${esc(i.c.profile)} / ${esc(i.c.scenario)} / ${esc(i.c.screen)}</a></td><td>${esc(i.where)}</td><td>${esc(i.problem)}</td><td>${esc(i.suggestion)}</td></tr>`).join("\n")}
</table>` : "<p>No issues.</p>"}` : "";
  return `<!doctype html><meta charset=utf-8><title>UI atlas ${esc(summary.startedAt)}</title>
<style>
body{font:14px system-ui,sans-serif;margin:16px;background:#111;color:#ddd}
h1{font-size:18px} table{border-collapse:collapse} th,td{border:1px solid #333;padding:6px;vertical-align:top}
th{background:#1b1b1b;position:sticky;top:0} td img{width:320px;display:block;border:1px solid #444}
.b{display:inline-block;padding:1px 6px;border-radius:8px;font-size:12px;margin-top:4px}
.ok{background:#1f5f2b}.err{background:#7a1d1d}.warn{background:#6b5310}
li.error,li.high{color:#ff9a9a} li.warning,li.medium{color:#ffd27a} li.low{color:#b8c7d9} code{color:#9ab}
.dim{background:#333} table.issues td{max-width:420px} tr.high td:first-child{color:#ff9a9a} tr.medium td:first-child{color:#ffd27a}
a{color:#8cb4ff} h2{font-size:16px;margin-top:20px}
details{max-width:320px} ul{padding-left:16px;margin:4px 0}
</style>
<h1>UI atlas</h1>
<p>Commit ${esc(summary.commit)} · ${esc(summary.startedAt)} · ${summary.cases.length} cases ·
${totals.error ?? 0} errors · ${totals.warning ?? 0} warnings · engines: ${esc(Object.entries(summary.engines).map(([k, v]) => `${k} ${v}`).join(", "))}</p>
${reviewSection}
<h2>Screens</h2>
<table><tr><th>screen</th><th>scenario</th>${profiles.map((p) => `<th>${esc(summary.profiles[p] ?? p)}</th>`).join("")}</tr>
${[...rows.values()].map((r) => `<tr><th>${esc(r.screenLabel)}</th><td>${esc(r.scenario)}</td>${profiles.map((p) => cell(r.cells[p])).join("")}</tr>`).join("\n")}
</table>`;
}
