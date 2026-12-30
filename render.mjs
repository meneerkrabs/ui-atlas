// Deterministic checks for one rendered screen. The in-page parts are plain
// strings evaluated in the browser and must parse in Chromium 68: no optional
// chaining, nullish coalescing, Array#flat or Object.fromEntries.

import { sleep } from './cdp.mjs';

/** Outstanding request ids of a session, for settle(). Call before
 *  Network.enable. Headless Chromium never reports loadingFinished for a
 *  no-store response whose body the page does not read (res.ok only), so a
 *  request also ends once all the bytes its Content-Length announced arrived.
 *  Without a usable length it stays pending. */
export function trackRequests(session) {
  const inflight = new Set();
  const missing = new Map();
  const done = (id) => { inflight.delete(id); missing.delete(id); };
  session.on('Network.requestWillBeSent', ({ requestId }) => { missing.delete(requestId); inflight.add(requestId); });
  session.on('Network.responseReceived', ({ requestId, response }) => {
    const headers = {};
    for (const name of Object.keys(response.headers)) headers[name.toLowerCase()] = response.headers[name];
    // dataReceived counts decoded bytes: a compressed length says nothing about them.
    if (!inflight.has(requestId) || headers['content-encoding'] || !/^[1-9]\d*$/.test(headers['content-length'])) return;
    missing.set(requestId, Number(headers['content-length']));
  });
  session.on('Network.dataReceived', ({ requestId, dataLength }) => {
    if (!missing.has(requestId)) return;
    const left = missing.get(requestId) - dataLength;
    if (left > 0) missing.set(requestId, left);
    else done(requestId);
  });
  session.on('Network.loadingFinished', ({ requestId }) => done(requestId));
  session.on('Network.loadingFailed', ({ requestId }) => done(requestId));
  return inflight;
}

/** Network-idle + document-ready, bounded. False if the timeout ran out first. */
export async function settle(session, inflight, { timeout = 15000, quiet = 700 } = {}) {
  const end = Date.now() + timeout;
  let idleSince = null;
  let idle = false;
  while (Date.now() < end) {
    const ready = await session.evaluate("document.readyState === 'complete'").catch(() => false);
    if (ready && inflight.size === 0) {
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= quiet) { idle = true; break; }
    } else idleSince = null;
    await sleep(100);
  }
  await session.evaluate("document.fonts ? document.fonts.ready.then(function(){return true}) : true").catch(() => true);
  await sleep(300);
  return idle;
}

/** Shared in-page helpers (visibility, labels, selectors). */
const HELPERS = String.raw`
  var vw = window.innerWidth, vh = window.innerHeight;
  function visible(el) {
    if (!el || !el.getClientRects().length) return false;
    // Content of a closed <details> keeps its boxes in current Chromium
    // (content-visibility: hidden) but is not rendered.
    if (el.checkVisibility && !el.checkVisibility()) return false;
    var closed = el.closest("details:not([open])");
    if (closed && !(closed.querySelector("summary") && closed.querySelector("summary").contains(el))) return false;
    var s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    if (el.closest("[inert],[aria-hidden='true']")) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function inViewport(el) {
    var r = el.getBoundingClientRect();
    return r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
  }
  function label(el) {
    var fromLabel = "";
    if (el.labels && el.labels.length) fromLabel = el.labels[0].innerText || "";
    var labelledBy = el.getAttribute("aria-labelledby");
    if (!fromLabel && labelledBy && document.getElementById(labelledBy)) fromLabel = document.getElementById(labelledBy).innerText;
    var t = (el.getAttribute("aria-label") || fromLabel || el.getAttribute("title") || el.innerText
      || el.getAttribute("alt") || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim();
    return t.slice(0, 60);
  }
  // Screen-reader-only content is clipped on purpose.
  function srOnly(el) {
    var r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width <= 2 || r.height <= 2 || (s.clip && s.clip !== "auto") || /inset\(50%|inset\(100%/.test(s.clipPath || "");
  }
  // The topmost open modal, if any: while one is open only its controls count.
  function topModal() {
    var list = document.querySelectorAll("[aria-modal='true'],[role='dialog']"), top = null;
    for (var i = 0; i < list.length; i++) if (visible(list[i])) top = list[i];
    return top;
  }
  function selector(el) {
    var parts = [];
    for (var n = el; n && n.nodeType === 1 && parts.length < 4; n = n.parentElement) {
      var p = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(p + "#" + n.id); break; }
      var cls = (typeof n.className === "string" ? n.className : "").trim().split(/\s+/).filter(function (c) { return c && !/^s-|^svelte-/.test(c); }).slice(0, 2);
      if (cls.length) p += "." + cls.join(".");
      parts.unshift(p);
    }
    return parts.join(" > ");
  }
  function clippedByAncestor(el) {
    for (var n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      var s = getComputedStyle(n);
      if (s.overflowX !== "visible" || s.overflowY !== "visible") return true;
    }
    return false;
  }
  var FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),details > summary,[tabindex]:not([tabindex='-1'])";
`;

/** Layout, text and accessibility checks on the settled screen. */
export function screenChecks(extra = "") {
  return String.raw`(function () {
  ${HELPERS}
  var findings = [];
  function add(check, severity, message, el) {
    if (findings.filter(function (f) { return f.check === check; }).length >= 12) return;
    findings.push({ check: check, severity: severity, message: message, where: el ? selector(el) : null });
  }
  ${extra}
  var doc = document.scrollingElement || document.documentElement;
  if (doc.scrollWidth > vw + 1) add("overflow", "error", "page scrolls horizontally (" + doc.scrollWidth + "px > " + vw + "px)");
  var all = document.body ? document.body.getElementsByTagName("*") : [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (!visible(el)) continue;
    var r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && r.width < vw * 2 && !clippedByAncestor(el)
        && getComputedStyle(el).position !== "fixed") {
      add("overflow", "error", "element sticks out of the viewport (" + Math.round(r.left) + ".." + Math.round(r.right) + " of " + vw + ")", el);
    }
    if (el.children.length === 0) {
      var text = (el.textContent || "").trim();
      if (/^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z0-9_]+)+$/.test(text) && !/\.(app|com|nl|tv|org|net|js|png|jpg)$/.test(text)) {
        add("i18n", "error", "untranslated key shown: " + text, el);
      }
      if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== "ellipsis"
          && getComputedStyle(el).overflow === "hidden" && !srOnly(el)) {
        add("clipped-text", "warning", "text cut off without ellipsis: " + text.slice(0, 50), el);
      }
    }
    if (el.tagName === "IMG" && el.complete && el.naturalWidth === 0 && el.getAttribute("src")) {
      add("broken-image", "error", "image failed to load", el);
    }
  }
  // A dropdown shows its selected option; when that text is wider than the
  // control, the label is cut mid-word (native selects have no ellipsis).
  var canvas = document.createElement("canvas").getContext("2d");
  var selects = document.querySelectorAll("select");
  for (var k = 0; k < selects.length; k++) {
    var sel = selects[k];
    if (!visible(sel) || !inViewport(sel) || sel.selectedIndex < 0) continue;
    var ss = getComputedStyle(sel);
    canvas.font = [ss.fontStyle, ss.fontWeight, ss.fontSize, ss.fontFamily].join(" ");
    var optionText = sel.options[sel.selectedIndex].text;
    // The engine's own dropdown arrow sits inside the content box: an empty
    // clone with the same class, sized to content, measures it.
    var probe = sel.cloneNode(false);
    probe.appendChild(document.createElement("option"));
    probe.style.cssText = "position:absolute;visibility:hidden;width:auto;min-width:0;max-width:none;flex:none";
    sel.parentNode.appendChild(probe);
    var arrow = Math.max(0, probe.clientWidth - parseFloat(ss.paddingLeft) - parseFloat(ss.paddingRight));
    probe.parentNode.removeChild(probe);
    var room = sel.clientWidth - parseFloat(ss.paddingLeft) - parseFloat(ss.paddingRight) - arrow;
    var needed = canvas.measureText(optionText).width;
    if (needed > room + 1) add("clipped-text", "warning", "dropdown label cut off: \"" + optionText + "\" needs " + Math.round(needed) + "px, has " + Math.round(room) + "px", sel);
  }
  var controls = document.querySelectorAll("button,a[href],[role='button'],input,select");
  for (var j = 0; j < controls.length; j++) {
    var c = controls[j];
    if (!visible(c) || !inViewport(c)) continue;
    if (!label(c) && !c.querySelector("img[alt]:not([alt=''])") && !c.getAttribute("aria-labelledby")) {
      add("a11y-name", "error", "control without an accessible name", c);
    }
    var cr = c.getBoundingClientRect();
    if (window.__ATLAS_TOUCH__ && (cr.width < 24 || cr.height < 24)) {
      add("tap-target", "warning", "tap target " + Math.round(cr.width) + "x" + Math.round(cr.height) + "px (< 24px): " + label(c), c);
    }
  }
  return { findings: findings, title: document.title, path: location.pathname + location.search,
    text: (document.body ? document.body.innerText : "").replace(/\s+/g, " ").trim().slice(0, 600),
    activeElement: document.activeElement && document.activeElement !== document.body ? selector(document.activeElement) : null };
})()`;

}

export const SCREEN_CHECKS = screenChecks();

/** Mark every visible focusable with data-atlas-id; return their ids. */
const TAG_FOCUSABLES = String.raw`(function () {
  ${HELPERS}
  var scope = topModal() || document;
  var list = scope.querySelectorAll(FOCUSABLE), out = [];
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    if (!visible(el) || !inViewport(el)) continue;
    if (!el.getAttribute("data-atlas-id")) el.setAttribute("data-atlas-id", "f" + i);
    out.push({ id: el.getAttribute("data-atlas-id"), label: label(el), where: selector(el) });
  }
  return out;
})()`;

const FOCUS_SIGNATURE = String.raw`function focusSignature(el) {
  function sig(n, pseudo) {
    var s = getComputedStyle(n, pseudo || null);
    return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderTopColor, s.backgroundColor,
      s.color, s.transform, s.filter, s.textDecorationLine, s.opacity].join("|");
  }
  var parts = [sig(el), sig(el, "::before"), sig(el, "::after")];
  var kids = el.querySelectorAll("*");
  for (var i = 0; i < kids.length && i < 6; i++) parts.push(sig(kids[i]));
  return parts.join("#");
}`;

const ACTIVE_ID = "(document.activeElement && document.activeElement.getAttribute('data-atlas-id')) || (document.activeElement === document.body || !document.activeElement ? 'body' : 'untagged')";

const arrows = {
  up: { key: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", keyCode: 39 },
  ok: { key: "Enter", keyCode: 13 },
};

/** Walk the D-pad graph from the initial focus: which visible controls can a
 *  remote reach, and does focus visibly change each one? */
export async function dpadCheck(session, { maxNodes = 40, keys = arrows, entry, directions = "arrows" } = {}) {
  const findings = [];
  const nodes = await session.evaluate(TAG_FOCUSABLES);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const start = await session.evaluate(ACTIVE_ID);
  if (start === "body" || start === "untagged") {
    findings.push({ check: "tv-focus", severity: "error", message: "nothing has focus after load: the remote's first press lands nowhere visible", where: null });
  }
  // Unfocused style of every control, taken while focus is elsewhere.
  const unfocused = await session.evaluate(`(function(){ ${FOCUS_SIGNATURE}
    var out = {}, list = document.querySelectorAll('[data-atlas-id]');
    for (var i = 0; i < list.length; i++) { if (list[i] !== document.activeElement) out[list[i].getAttribute('data-atlas-id')] = focusSignature(list[i]); }
    return out; })()`);
  const reached = new Set(start === "body" || start === "untagged" ? [] : [start]);
  const queue = [...reached];
  const noRing = [];
  let explored = 0;
  const walk = async () => {
    while (queue.length && explored < maxNodes) {
      const id = queue.shift();
      explored++;
      const focusedSig = await session.evaluate(`(function(){ ${FOCUS_SIGNATURE}
        var el = document.querySelector('[data-atlas-id="${id}"]'); if (!el) return null; el.focus(); return focusSignature(el); })()`);
      if (focusedSig && unfocused[id] && focusedSig === unfocused[id] && byId.has(id)) noRing.push(byId.get(id));
      for (const dir of ["up", "down", "left", "right"]) {
        await session.evaluate(`(function(){ var el = document.querySelector('[data-atlas-id="${id}"]'); if (el) el.focus(); return true; })()`);
        await session.press(keys[dir]);
        const next = await session.evaluate(ACTIVE_ID);
        if (next && next !== "body" && next !== "untagged" && !reached.has(next)) { reached.add(next); queue.push(next); }
      }
    }
  };
  await walk();
  const okEntry = entry && await entry(session, reached);
  if (okEntry) {
    const before = await session.evaluate("location.href");
    await session.evaluate(`(function(){ var el = document.querySelector('[data-atlas-id="${okEntry}"]'); if (el) el.focus(); return true; })()`);
    await session.press(keys.ok);
    const entered = await session.evaluate(ACTIVE_ID);
    if ((await session.evaluate("location.href")) === before && entered && entered !== "body" && entered !== "untagged" && !reached.has(entered)) {
      reached.add(entered);
      queue.push(entered);
      await walk();
    }
  }
  const unreachable = nodes.filter((node) => !reached.has(node.id));
  if (unreachable.length && reached.size && explored < maxNodes) {
    findings.push({ check: "dpad-reach", severity: "error",
      message: `${unreachable.length} visible control(s) cannot be reached with the D-pad (${directions}): ${unreachable.slice(0, 6).map((n) => n.label || n.where).join(", ")}`,
      where: unreachable[0].where });
  }
  for (const node of noRing.slice(0, 6)) {
    findings.push({ check: "focus-visible", severity: "error", message: `focus does not visibly change: ${node.label || "(no label)"}`, where: node.where });
  }
  return { findings, reachable: reached.size, focusable: nodes.length, explored };
}
