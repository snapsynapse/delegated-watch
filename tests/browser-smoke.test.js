// The built pages in a real browser, under the content policy they ship with.
// Hashes that match on paper prove the policy names the right scripts; only a
// browser proves the page still draws. Headless Chrome is driven over its
// DevTools socket with Node's own WebSocket, so this adds no dependency.
//
// Without Chrome the test is skipped, except in CI, where a skip would let the
// check disappear without anyone noticing. CHROME_PATH names another binary.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

const docs = resolve(import.meta.dirname, "..", "docs");
const executable = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const chrome = process.env.CHROME_PATH || [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ...(process.env.PATH ?? "").split(delimiter).flatMap((dir) =>
    ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => join(dir, name)))
].find(executable);

const TYPES = { ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const ROUTES = { "/": "index.html", "/demo/": "demo/index.html", "/favicon.svg": "favicon.svg", "/site.webmanifest": "site.webmanifest", "/imgs/og.png": "imgs/og.png", "/imgs/legacy-poster.png": "imgs/legacy-poster.png" };
const serve = async () => {
  const server = createServer(async (request, response) => {
    const file = ROUTES[request.url];
    if (!file) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": TYPES[file.slice(file.lastIndexOf("."))] });
    response.end(await readFile(join(docs, file)));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
};

const launch = async () => {
  const profile = await mkdtemp(join(tmpdir(), "browser-smoke-"));
  const child = spawn(chrome, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync",
    "--password-store=basic", "--use-mock-keychain", "about:blank"
  ], { stdio: ["ignore", "ignore", "pipe"] });
  // A binary that cannot be started never exits, so an error ends the wait too.
  const exited = new Promise((done) => {
    child.once("exit", done);
    child.once("error", done);
  });
  const close = async () => {
    child.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const address = await new Promise((accept, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`Chrome did not start: ${output.slice(-500)}`)), 30_000);
      const fail = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once("error", fail);
      child.once("exit", (code) => fail(new Error(`Chrome exited ${code}: ${output.slice(-500)}`)));
      child.stderr.on("data", (chunk) => {
        output += chunk;
        const found = output.match(/DevTools listening on (ws:\S+)/);
        if (found) {
          clearTimeout(timer);
          accept(found[1]);
        }
      });
    });
    const socket = new WebSocket(address);
    await new Promise((accept, reject) => {
      socket.addEventListener("open", accept, { once: true });
      socket.addEventListener("error", () => reject(new Error("DevTools socket failed")), { once: true });
    });
    let next = 0;
    const waiting = new Map();
    const listeners = new Set();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) return listeners.forEach((listener) => listener(message));
      const { accept, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else accept(message.result);
    });
    const send = (method, params = {}, sessionId) => new Promise((accept, reject) => {
      next += 1;
      waiting.set(next, { accept, reject });
      socket.send(JSON.stringify({ id: next, method, params, sessionId }));
    });
    return { send, listeners, close };
  } catch (error) {
    await close();
    throw error;
  }
};

// Loads a page and returns what it did, plus a way to ask it questions.
const visit = async (browser, url) => {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const problems = [];
  const requests = [];
  const loaded = new Promise((done) => {
    browser.listeners.add((message) => {
      if (message.sessionId !== sessionId) return;
      const { method, params } = message;
      if (method === "Runtime.exceptionThrown") problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === "Log.entryAdded" && params.entry.level === "error") problems.push(params.entry.text);
      if (method === "Network.requestWillBeSent") requests.push(params.request.url);
      if (method === "Page.loadEventFired") done();
    });
  });
  for (const domain of ["Page", "Runtime", "Log", "Network"]) await browser.send(`${domain}.enable`, {}, sessionId);
  await browser.send("Page.navigate", { url }, sessionId);
  await loaded;
  const ask = async (expression) => {
    const { result, exceptionDetails } = await browser.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
    return result.value;
  };
  // Two frames, so anything drawn after load has been drawn.
  await ask("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  return { problems, requests, ask };
};

test("the built pages draw under their own content policy", {
  skip: !chrome && !process.env.CI ? "no Chrome found; set CHROME_PATH to run this" : false,
  timeout: 90_000
}, async () => {
  assert.ok(chrome, "CI must have Chrome, or this check has silently stopped running");
  const { server, base } = await serve();
  const browser = await launch().catch((error) => {
    server.close();
    throw error;
  });
  try {
    const demo = await visit(browser, `${base}/demo/`);
    assert.deepEqual(demo.problems, [], "policy violations or script errors on the dashboard");
    const drawn = await demo.ask(`({
      cells: document.querySelectorAll("#heatmap .heat-cell").length,
      filled: document.querySelectorAll("#heatmap .heat-cell:not(.heat-blank):not(.heat-missing)").length,
      cellWidth: document.querySelector("#heatmap .heat-cell")?.getBoundingClientRect().width ?? 0,
      trend: document.querySelectorAll("#trendChart path, #trendChart polyline").length,
      sources: document.querySelector("#sources").children.length,
      total: document.querySelector("#totalTokens").textContent.trim()
    })`);
    assert.ok(drawn.cells > 100 && drawn.filled > 0 && drawn.cellWidth > 0, `empty heatmap: ${JSON.stringify(drawn)}`);
    assert.ok(drawn.trend > 0, "no trend line");
    assert.ok(drawn.sources > 0, "no source rows");
    assert.match(drawn.total, /[1-9]/, "no total");

    const home = await visit(browser, `${base}/`);
    assert.deepEqual(home.problems, [], "policy violations or script errors on the home page");
    assert.ok(await home.ask('document.querySelector(".hero-img").naturalWidth > 0'), "the hero image did not load");
    assert.ok(await home.ask('document.querySelector(".record-video img").naturalWidth > 0'), "the video poster did not load");
    for (const url of [...demo.requests, ...home.requests]) assert.ok(url.startsWith(`${base}/`), `requested ${url}`);

    // The other half: the policy is in force, not merely present.
    const blocked = await demo.ask(`(async () => {
      const seen = [];
      document.addEventListener("securitypolicyviolation", (event) => seen.push(event.effectiveDirective));
      const script = document.createElement("script");
      script.textContent = "window.__injected = true";
      document.body.append(script);
      const reached = await fetch("/favicon.svg").then(() => true, () => false);
      await new Promise((done) => setTimeout(done, 100));
      return { injected: window.__injected === true, reached, seen: seen.sort() };
    })()`);
    assert.deepEqual(blocked, { injected: false, reached: false, seen: ["connect-src", "script-src-elem"] });
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});
