// npm run refresh and record mode. Each test runs in a temporary copy of the
// repository with a fixture home, so no real store is read and the real
// checkout is never switched into record mode.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { hostDerivedIdentity } from "../scripts/lib/local-identity.js";

const repo = resolve(import.meta.dirname, "..");
const TRACKED = ["public/data/daily-burn.json", "docs/demo/index.html", "config/observed-intervals.json"];

const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), "refresh-record-"));
  for (const dir of ["scripts", "src", "config", "public", "docs"]) {
    await cp(join(repo, dir), join(root, dir), { recursive: true });
  }
  await rm(join(root, "config", "identity.json"), { force: true });
  await cp(join(repo, "package.json"), join(root, "package.json"));
  const home = join(root, "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, ANTHROPIC_ADMIN_KEY: "", OPENAI_ADMIN_KEY: "" };
  for (const variable of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "COPILOT_HOME", "GOOSE_PATH_ROOT"]) delete env[variable];
  // One Codex rollout: the only store this fixture machine has.
  const sessions = join(home, ".codex", "sessions");
  await mkdir(sessions, { recursive: true });
  const usage = { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50, total_tokens: 550 };
  await writeFile(join(sessions, "rollout-fixture.jsonl"), [
    JSON.stringify({ type: "turn_context", payload: { model: "test-model" } }),
    JSON.stringify({ timestamp: "2026-01-02T10:00:00Z", payload: { type: "token_count", info: { last_token_usage: usage, total_token_usage: usage } } })
  ].join("\n") + "\n");
  return { root, env };
};
const digest = async (root) => Promise.all(TRACKED.map(async (file) => createHash("sha256").update(await readFile(join(root, file))).digest("hex")));
const refresh = (root, env, args = []) =>
  spawnSync(process.execPath, [join(root, "scripts", "refresh.js"), ...args], { cwd: root, env, encoding: "utf8" });

test("the first refresh starts a record of its own and never touches the shipped demo", async () => {
  const { root, env } = await workspace();
  const before = await digest(root);

  const first = refresh(root, env);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /Created config\/record\.json/);
  assert.match(first.stdout, /ok\s+import/);
  assert.match(first.stdout, /ok\s+eval:served/);
  assert.deepEqual(JSON.parse(await readFile(join(root, "config", "record.json"), "utf8")), { dir: "record" });

  const rows = JSON.parse(await readFile(join(root, "record", "daily-burn.json"), "utf8"));
  assert.deepEqual(rows.map((row) => [row.date, row.total, Object.keys(row.sources)]), [["2026-01-02", 450, ["codex"]]]);
  const page = await readFile(join(root, "record", "index.html"), "utf8");
  assert.match(page, /"codex"/);
  // Nothing the record holds names this machine or the person using it.
  const old = hostDerivedIdentity();
  for (const name of await readdir(join(root, "record"))) {
    const text = await readFile(join(root, "record", name), "utf8");
    assert.ok(!text.includes(old.origin) && !text.includes(old.machine_alias), name);
  }
  assert.match(Object.keys(rows[0].sources.codex.by_origin).join(), /^machine-[a-f0-9]{10}\/profile-[a-f0-9]{6}$/);
  assert.doesNotMatch(page, /class="demo-banner"/, "a real record is not labelled synthetic");
  assert.deepEqual(await digest(root), before, "tracked demo files are byte-identical");

  // A second run finds the same evidence and changes nothing.
  const second = refresh(root, env);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.doesNotMatch(second.stdout, /Created config\/record\.json/);
  assert.deepEqual(JSON.parse(await readFile(join(root, "record", "daily-burn.json"), "utf8")).map((row) => row.total), [450]);
});

const receiptFiles = async (root) =>
  (await readdir(join(root, "scratch", "receipts"))).filter((name) => name.endsWith(".jsonl")).map((name) => `scratch/receipts/${name}`);

test("receipts and the record are readable by their owner only", async () => {
  const { root, env } = await workspace();
  const result = refresh(root, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const mode = async (path) => ((await stat(join(root, path))).mode & 0o777).toString(8);
  for (const dir of ["scratch", "scratch/receipts", "record"]) assert.equal(await mode(dir), "700", dir);
  const files = [...(await readdir(join(root, "record"))).map((name) => `record/${name}`), ...(await receiptFiles(root))];
  assert.ok(files.length >= 6 && files.some((file) => file.startsWith("scratch/")));
  for (const file of files) assert.equal(await mode(file), "600", file);
});

test("a receipt holding something private stops the refresh before it can enter the record", async () => {
  const { root, env } = await workspace();
  assert.equal(refresh(root, env).status, 0);
  const before = await readFile(join(root, "record", "daily-burn.json"), "utf8");
  const [good] = (await readFile(join(root, (await receiptFiles(root))[0]), "utf8")).split("\n");
  const secret = `gsk_${"x".repeat(24)}`;
  await mkdir(join(root, "receipts"));
  await writeFile(join(root, "receipts", "other.jsonl"), `${JSON.stringify({ ...JSON.parse(good), date: "2026-01-03", snapshot_key: "fixture:other", models: [secret] })}\n`);
  const result = refresh(root, env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /failed\s+privacy:receipts/);
  assert.match(result.stdout + result.stderr, /receipts\/other\.jsonl receipt 1: models\[0\]: secret-like token/);
  assert.ok(!(result.stdout + result.stderr).includes(secret));
  assert.equal(await readFile(join(root, "record", "daily-burn.json"), "utf8"), before);
});

// The profile's import_weeks reaches both the importer and the page, so the
// record and its 7-day tile agree on which days were scanned.
const setImportWeeks = async (root, value) => {
  const path = join(root, "config", "profile.json");
  const profile = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, `${JSON.stringify({ ...profile, import_weeks: value }, null, 2)}\n`);
};
const inlinedProfile = (page) => JSON.parse(page.match(/window\.__PROFILE__ = (.*?);\n/s)[1]);
const addTodayRollout = async (env) => {
  const usage = { input_tokens: 70, cached_input_tokens: 0, output_tokens: 7, total_tokens: 77 };
  await writeFile(join(env.HOME, ".codex", "sessions", "rollout-today.jsonl"), [
    JSON.stringify({ type: "turn_context", payload: { model: "test-model" } }),
    JSON.stringify({ timestamp: new Date().toISOString(), payload: { type: "token_count", info: { last_token_usage: usage, total_token_usage: usage } } })
  ].join("\n") + "\n");
};

test("a whole-week record holds back the week in progress and tells the page", async () => {
  const { root, env } = await workspace();
  await addTodayRollout(env);
  const result = refresh(root, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /not yet a complete Sunday-to-Saturday week/);
  assert.match(result.stdout, /ok\s+no in-progress week rows/);
  assert.match(result.stdout, /ok\s+7-day tile covers the last scanned days\s+complete:/);
  assert.equal(inlinedProfile(await readFile(join(root, "record", "index.html"), "utf8")).importWeeks, "complete");
});

test("import_weeks daily holds back only today, end to end", async () => {
  const { root, env } = await workspace();
  await setImportWeeks(root, "daily");
  await addTodayRollout(env);
  const result = refresh(root, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /not yet a complete day in /);
  assert.doesNotMatch(result.stdout, /Sunday-to-Saturday week in /);
  assert.match(result.stdout, /no in-progress week rows\s+not applicable: import_weeks is daily/);
  assert.match(result.stdout, /ok\s+7-day tile covers the last scanned days\s+daily:/);
  assert.equal(inlinedProfile(await readFile(join(root, "record", "index.html"), "utf8")).importWeeks, "daily");
});

test("an import_weeks value other than complete or daily is refused", async () => {
  const { root, env } = await workspace();
  await setImportWeeks(root, "weekly");
  const result = spawnSync(process.execPath, [join(root, "scripts", "import-daily-burn.js"), "--dry-run"], { cwd: root, env, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /config\/profile\.json: import_weeks must be one of complete, daily/);
});

test("per-step options from config/record.json reach the extractor, and bad steps are refused", async () => {
  const { root, env } = await workspace();
  await writeFile(join(root, "config", "record.json"), JSON.stringify({
    dir: "record",
    options: { "extract:vscode-agents": ["--token-convention", "snapdev=inclusive"] }
  }));
  const result = refresh(root, env, ["--only", "extract:vscode-agents"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /== extract:vscode-agents --token-convention snapdev=inclusive/);

  assert.equal(refresh(root, env, ["--only", "extract:nothing"]).status, 64);
  await writeFile(join(root, "config", "record.json"), JSON.stringify({ options: { "extract:nothing": [] } }));
  assert.equal(refresh(root, env).status, 64);
});

test("a held hook capture is reported by the import and never enters the record", async () => {
  const { root, env } = await workspace();
  await mkdir(join(root, "scratch", "receipts"), { recursive: true });
  await writeFile(join(root, "scratch", "receipts", "perplexity-api.jsonl.held"), `${JSON.stringify({
    schema_version: 2, date: "2026-01-02", timezone: "UTC", source: "perplexity_api", tokens: 9_000_000, calls: 1,
    fidelity: "exact", provider: "perplexity", surface: "api", account_alias: "primary", origin: "fixture/store",
    interval: { start: "2026-01-02", end: "2026-01-02" }, snapshot_key: "perplexity:held", authority: "tool", provenance: "synthetic fixture"
  })}\n`);
  const result = refresh(root, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /1 hook capture\(s\) held for review in scratch\/receipts\/perplexity-api\.jsonl\.held: not imported/);
  const rows = JSON.parse(await readFile(join(root, "record", "daily-burn.json"), "utf8"));
  assert.deepEqual(rows.flatMap((row) => Object.keys(row.sources)), ["codex"]);
});

test("missed calls are reported by the import, change nothing in the record, and hold only what a marker may", async () => {
  const { root, env } = await workspace();
  const file = join(root, "scratch", "receipts", "perplexity-api.jsonl.missed");
  await mkdir(join(root, "scratch", "receipts"), { recursive: true });
  const marker = (date, reason) => JSON.stringify({ schema_version: 1, date, provider: "perplexity", reason });
  await writeFile(file, `${marker("2026-01-03", "no_usage")}\n${marker("2026-01-02", "no_usage")}\n${marker("2026-01-02", "no_output")}\n`);
  const result = refresh(root, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /3 API call\(s\) may be missing from the record, unknown and not zero \(perplexity 2026-01-02 to 2026-01-03: 2 because no usage object in the output, 1 because the command printed nothing\)/);
  const rows = JSON.parse(await readFile(join(root, "record", "daily-burn.json"), "utf8"));
  assert.deepEqual(rows.map((row) => [row.date, Object.keys(row.sources)]), [["2026-01-02", ["codex"]]]);

  const secret = "private-marker-text";
  for (const line of [
    JSON.stringify({ ...JSON.parse(marker("2026-01-02", "no_usage")), command: secret }),
    marker("2026-01-02", secret),
    marker(secret, "no_usage"),
    secret
  ]) {
    await writeFile(file, `${line}\n`);
    const refused = refresh(root, env);
    assert.equal(refused.status, 1, line);
    assert.match(refused.stderr, /missed-capture markers: 1 line\(s\) hold something other than a marker/);
    assert.ok(!(refused.stdout + refused.stderr).includes(secret));
  }
});

test("a rejected usage-API key fails only its own step, before its extractor runs", async () => {
  const { root, env } = await workspace();
  // A local stand-in provider that rejects every key; never the network.
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url.split("?")[0]);
    response.statusCode = 401;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ error: { type: "invalid_request_error", code: "invalid_api_key", message: "echoes the key" } }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const result = await new Promise((done) => {
      const child = spawn(process.execPath, [join(root, "scripts", "refresh.js")], {
        cwd: root,
        env: { ...env, OPENAI_ADMIN_KEY: "sk-admin-rejected", OPENAI_API_BASE_URL: `http://127.0.0.1:${server.address().port}/usage` }
      });
      let stdout = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stdout += chunk; });
      child.on("close", (status) => done({ status, stdout }));
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /OpenAI admin key: rejected -- HTTP 401 \(invalid_request_error, invalid_api_key\)/);
    assert.match(result.stdout, /extract:openai-api: not run, because the OPENAI_ADMIN_KEY check did not pass/);
    assert.match(result.stdout, /failed\s+extract:openai-api \(exit 1\)/);
    assert.match(result.stdout, /ok\s+extract:claude-api/, "an unset key is not checked and its extractor skips");
    assert.match(result.stdout, /ok\s+build/, "the record is still rebuilt");
    assert.doesNotMatch(result.stdout, /sk-admin-rejected|echoes the key/);
    assert.deepEqual(requests, ["/usage/completions"], "only the preflight read reached the provider");
  } finally {
    await new Promise((done) => server.close(done));
  }
});

// assertRecordDir judges the working directory, so each case runs in a child
// whose working directory is a throwaway checkout.
const checkRecordDir = (cwd, dir) => {
  const module = pathToFileURL(join(repo, "scripts/lib/record-paths.js")).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { assertRecordDir } from ${JSON.stringify(module)};
     try { console.log("ok " + assertRecordDir(process.argv[1])); } catch (error) { console.log("refused " + error.message); }`,
    dir], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const checkout = async ({ git = true } = {}) => {
  const root = await mkdtemp(join(tmpdir(), "record-dir-"));
  for (const dir of ["docs", "public/data", "config", "guides"]) await mkdir(join(root, dir), { recursive: true });
  await cp(join(repo, ".gitignore"), join(root, ".gitignore"));
  if (git) assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  return root;
};

test("a record directory can never sit in a tracked or served location", async () => {
  for (const root of [await checkout(), await checkout({ git: false })]) {
    for (const dir of ["docs", "docs/record", "Docs/record", "DOCS", "public/data", "Public/data", "config", "/tmp/record", "../elsewhere", "..", "."]) {
      assert.match(checkRecordDir(root, dir), /^refused config\/record\.json/, dir);
    }
    assert.equal(checkRecordDir(root, "record/"), "ok record");
  }
});

test("inside a git checkout a record directory must be one git ignores", async () => {
  const root = await checkout();
  for (const dir of ["my-record", "guides/mine", "imgs", ".github/record", "scratch/../my-record"]) {
    assert.match(checkRecordDir(root, dir), /^refused .*not ignored by git/, dir);
  }
  // Any ignore rule counts, including one the person adds without editing a tracked file.
  await writeFile(join(root, ".git/info/exclude"), "/my-record/\n");
  assert.equal(checkRecordDir(root, "my-record"), "ok my-record");
  // A record file that is already tracked is not protected by the ignore rule.
  await mkdir(join(root, "my-record"));
  await writeFile(join(root, "my-record/daily-burn.json"), "[]\n");
  assert.equal(spawnSync("git", ["add", "-f", "my-record/daily-burn.json"], { cwd: root }).status, 0);
  assert.match(checkRecordDir(root, "my-record"), /^refused .*not ignored by git/);
});

test("a symlink cannot carry the record into a served directory or out of the repository", async () => {
  const outside = await mkdtemp(join(tmpdir(), "record-outside-"));
  for (const root of [await checkout(), await checkout({ git: false })]) {
    await symlink("docs", join(root, "record"));
    assert.match(checkRecordDir(root, "record"), /^refused .*docs\//);
    await rm(join(root, "record"));
    await symlink(outside, join(root, "record"));
    assert.match(checkRecordDir(root, "record"), /^refused .*resolves elsewhere/);
    await rm(join(root, "record"));
    await symlink("docs/not-yet", join(root, "record"));
    assert.match(checkRecordDir(root, "record"), /^refused .*could not be resolved/);
  }
});

test("no command writes a record into the served tree through a differently cased name", async () => {
  const { root, env } = await workspace();
  await writeFile(join(root, "config", "record.json"), JSON.stringify({ dir: "Docs/mine" }));
  const result = refresh(root, env);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tracked or served/);
  assert.ok(!(await readdir(join(root, "docs"))).includes("mine"));
});
