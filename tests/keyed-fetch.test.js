// An admin key must never follow a redirect to another host. Both servers here
// are on loopback: the first stands in for the provider and redirects, the
// second stands in for the host the redirect names and must see no request.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const repo = resolve(import.meta.dirname, "..");
const KEY = "test-not-a-real-key";

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); })
  };
};

// `redirects` picks the paths that redirect; every other path answers empty.
const withRedirect = async (status, redirects, work) => {
  const stolen = [];
  const target = await listen((request, response) => {
    stolen.push(request.headers);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [], has_more: false }));
  });
  const provider = await listen((request, response) => {
    if (redirects(request.url)) {
      response.writeHead(status, { location: `${target.base}/elsewhere` });
      response.end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [], has_more: false }));
  });
  try {
    await work({ provider: provider.base, stolen });
  } finally {
    await provider.close();
    await target.close();
  }
};

const run = (script, args, env, cwd) => new Promise((done) => {
  const child = spawn(process.execPath, [join(repo, "scripts", script), ...args], {
    cwd,
    env: { ...process.env, ANTHROPIC_ADMIN_KEY: "", OPENAI_ADMIN_KEY: "", ...env }
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("close", (status) => done({ status, output }));
});

const workdir = async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keyed-fetch-"));
  await mkdir(join(cwd, "config"));
  await writeFile(join(cwd, "config", "claude-reconciliation.json"), JSON.stringify({ mode: "additive" }));
  await writeFile(join(cwd, "config", "openai-reconciliation.json"), JSON.stringify({
    schema_version: 1, default_mode: "unset",
    accounts: { "primary-binding": { account_alias: "primary", organization_scope: "scope-primary", mode: "unset" } }
  }));
  return cwd;
};

const envFor = (base) => ({
  ANTHROPIC_ADMIN_KEY: KEY,
  ANTHROPIC_API_BASE_URL: `${base}/v1/usage_report/messages`,
  OPENAI_ADMIN_KEY: KEY,
  OPENAI_API_BASE_URL: `${base}/v1/usage`,
  OPENAI_ORGANIZATION_SCOPE: "scope-primary"
});

for (const [name, script, args] of [
  ["the credential check", "check-credentials.js", []],
  ["the Anthropic extractor", "extract-claude-api.js", ["--dry-run"]],
  ["the OpenAI extractor", "extract-openai-api.js", ["--dry-run"]]
]) {
  test(`${name} refuses a redirect as a failure and sends nothing to its target`, async () => {
    for (const status of [302, 307]) {
      await withRedirect(status, () => true, async ({ provider, stolen }) => {
        const result = await run(script, args, envFor(provider), await workdir());
        assert.equal(result.status, 1, `HTTP ${status}: failed, not accepted and not unreachable: ${result.output}`);
        assert.match(result.output, /REDIRECT_REFUSED/);
        assert.doesNotMatch(result.output, /accepted|unreachable/);
        assert.doesNotMatch(result.output, new RegExp(KEY));
        assert.deepEqual(stolen, [], "no request, so no key, reached the redirect target");
      });
    }
  });
}

for (const [name, script, path] of [
  ["Anthropic cost report", "extract-claude-api.js", "cost_report"],
  ["OpenAI costs", "extract-openai-api.js", "costs"]
]) {
  test(`a redirected ${name} read sends nothing to its target`, async () => {
    let redirected = 0;
    await withRedirect(307, (url) => url.includes(path) && Boolean(++redirected), async ({ provider, stolen }) => {
      const result = await run(script, ["--dry-run"], envFor(provider), await workdir());
      assert.ok(redirected > 0, `the cost endpoint was read: ${result.output}`);
      assert.match(result.output, /REDIRECT_REFUSED/);
      assert.deepEqual(stolen, []);
    });
  });
}

test("no shipped script calls fetch directly, so a new keyed request cannot skip the rule", async () => {
  for (const name of await readdir(join(repo, "scripts"), { recursive: true })) {
    if (!/\.m?js$/.test(name) || name === join("lib", "keyed-fetch.js")) continue;
    const source = await readFile(join(repo, "scripts", name), "utf8");
    assert.doesNotMatch(source, /(?<![\w.])fetch\(/, name);
  }
});
