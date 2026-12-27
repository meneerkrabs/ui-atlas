// Minimal Chrome DevTools Protocol driver over Node's built-in WebSocket.
//
// Raw CDP on purpose: support for legacy Chromium 68, which no
// current automation library supports. Everything used here (Page, Runtime,
// Input, Emulation, Network, Security) exists in Chromium 68 and in current
// Chrome, so both engines share one code path.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Launch a headless browser with a throwaway profile and connect to its page. */
export async function launch({ binary, args = [], headlessFlag = "--headless=new", env = {} }) {
  const profile = mkdtempSync(join(tmpdir(), "ui-atlas-"));
  const proc = spawn(binary, [
    headlessFlag,
    // Disposable profiles must not prompt for the macOS login keychain.
    ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--mute-audio",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--metrics-recording-only",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    ...args,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...env } });
  let session;
  const close = async () => {
    session?.close();
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise(resolve => proc.once("exit", resolve));
      proc.kill("SIGKILL");
      await exited;
    }
    // Browser helpers can still be flushing files after their parent exits.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temporary profile */ }
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(new Error(`browser did not start: ${buffer.slice(-400)}`)), 20000);
      proc.once("error", error => { clearTimeout(timer); reject(error); });
      proc.stderr.on("data", (chunk) => {
        buffer += chunk;
        const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`browser exited (${code}): ${buffer.slice(-400)}`)); });
    });
    const port = new URL(wsUrl).port;
    // Chromium 68 under Rosetta can take seconds to create its first page; if it
    // never does, open one. A browser that still has none is killed, not leaked.
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json().catch(() => []);
      target = list.find((t) => t.type === "page");
      if (!target && i === 50) {
        await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })
          .catch(() => fetch(`http://127.0.0.1:${port}/json/new?about:blank`)).catch(() => {});
      }
      if (!target) await sleep(100);
    }
    if (!target) throw new Error("no page target");
    session = await connect(target.webSocketDebuggerUrl);
    return { session, close, version: await session.call("Browser.getVersion").catch(() => null) };
  } catch (error) {
    await close();
    throw error;
  }
}

/** A CDP session: call(), on(event), and helpers used by the atlas. */
export async function connect(url) {
  const ws = new WebSocket(url);
  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onclose = () => {
    for (const { reject } of pending.values()) reject(new Error("browser disconnected"));
    pending.clear();
  };
  ws.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(`${data.error.message} (${data.error.code})`));
      else resolve(data.result);
      return;
    }
    for (const fn of listeners.get(data.method) ?? []) fn(data.params);
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const session = {
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) return reject(new Error("browser disconnected"));
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close() { try { ws.close(); } catch { /* already closed */ } },
    /** Evaluate an expression (awaiting promises) and return its JSON value. */
    async evaluate(expression) {
      const result = await session.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) {
        const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
        throw new Error(`page threw: ${description}`);
      }
      return result.result.value;
    },
    /** Poll a page expression until it is truthy. Returns false on timeout. */
    async waitFor(expression, { timeout = 15000, interval = 150 } = {}) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try { if (await session.evaluate(expression)) return true; } catch { /* page still loading */ }
        await sleep(interval);
      }
      return false;
    },
    /** The viewport as PNG, downscaled so it is at most maxWidth device pixels wide. */
    async screenshot({ width, height, deviceScaleFactor = 1 }, maxWidth = 1920) {
      const scale = Math.min(1, maxWidth / (width * deviceScaleFactor));
      const clip = { x: 0, y: 0, width, height, scale };
      const { data } = await session.call("Page.captureScreenshot", { format: "png", clip });
      return Buffer.from(data, "base64");
    },
    /** A key press as a remote control sends it: keydown + keyup with a keyCode. */
    async press({ key, code = key, keyCode }) {
      const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
      await session.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
      await session.call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    },
  };
  return session;
}

export { sleep };
