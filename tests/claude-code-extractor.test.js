import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import "./support/isolated-identity.mjs";
import { validateReceiptSchema } from "../scripts/lib/receipt-schema.js";

const repo = resolve(import.meta.dirname, "..");
const extractor = join(repo, "scripts", "extract-claude-code.js");

// Every store location the extractor could resolve points inside the fixture,
// so the suite never reads the real transcripts of whoever runs it.
const sandbox = async (prefix) => {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  const home = join(cwd, "home");
  await mkdir(home, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: join(home, ".config")
  };
  delete env.CLAUDE_CONFIG_DIR;
  return { cwd, home, env };
};

const desktopDir = (env) =>
  process.platform === "darwin"
    ? join(env.HOME, "Library", "Application Support", "Claude")
    : process.platform === "win32"
      ? join(env.APPDATA, "Claude")
      : join(env.XDG_CONFIG_HOME, "Claude");

const run = (cwd, env, args = []) =>
  spawnSync(process.execPath, [extractor, ...args], { cwd, env, encoding: "utf8" });

const receiptsIn = (stdout) =>
  stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));

const usageLine = (overrides = {}) => JSON.stringify({
  uuid: "u-1",
  requestId: "req_1",
  timestamp: "2026-03-05T20:00:00.000Z",
  message: {
    model: "claude-test-model",
    usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 9000, output_tokens: 25 }
  },
  ...overrides
});

test("a backup root is read, cache reads are excluded, and receipts meet schema v2", async () => {
  const { cwd, env } = await sandbox("claude-code-root-");
  const root = join(cwd, "projects-backup", "some-project");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "session.jsonl"), `${usageLine()}\n${usageLine({ uuid: "u-2" })}\n`);

  const result = run(cwd, env, ["--dry-run", "--root", join(cwd, "projects-backup"), "--tag", "backup-2026-03"]);
  assert.equal(result.status, 0, result.stderr);
  const [receipt, ...rest] = receiptsIn(result.stdout);
  assert.equal(rest.length, 0);
  assert.deepEqual(validateReceiptSchema(receipt), []);
  assert.equal(receipt.schema_version, 2);
  assert.equal(receipt.source, "claude_code");
  assert.equal(receipt.date, "2026-03-05");
  assert.equal(receipt.tokens, 175); // one request; cache reads excluded
  assert.equal(receipt.calls, 1);
  assert.equal(receipt.origin, "backup-2026-03");
  assert.equal(receipt.authority, "tool");
  assert.match(receipt.provenance, /cache_read 9000 excluded/);
  assert.ok(receipt.correlation_keys.every((key) => /^sha256:[a-f0-9]{64}$/.test(key)));
  assert.doesNotMatch(JSON.stringify(receipt), /req_1/, "a raw request id never enters a receipt");
});

test("receipts carry token components that reproduce the headline, and omit an unreported counter", async () => {
  const { cwd, env } = await sandbox("claude-code-components-");
  const root = join(cwd, "projects-backup", "p");
  await mkdir(root, { recursive: true });
  const partial = (id) => JSON.stringify({
    uuid: id, requestId: id, timestamp: "2026-03-06T20:00:00.000Z",
    message: { model: "claude-test-model", usage: { input_tokens: 10, cache_read_input_tokens: 4, output_tokens: 6 } }
  });
  await writeFile(join(root, "s.jsonl"), [
    usageLine(), usageLine({ uuid: "u-2", requestId: "req_2" }),
    partial("req_3"), usageLine({ uuid: "u-4", requestId: "req_4", timestamp: "2026-03-06T21:00:00.000Z" })
  ].join("\n") + "\n");
  const result = run(cwd, env, ["--dry-run", "--root", join(cwd, "projects-backup")]);
  assert.equal(result.status, 0, result.stderr);
  const [full, mixed] = receiptsIn(result.stdout);
  assert.equal(full.date, "2026-03-05");
  assert.deepEqual(full.token_components, {
    schema_version: 1, input_tokens: 18300, cached_input_tokens: 18000, cache_write_tokens: 100, output_tokens: 50
  });
  const c = full.token_components;
  assert.equal(Math.max(0, c.input_tokens - c.cached_input_tokens) + c.output_tokens, full.tokens);
  assert.equal(mixed.date, "2026-03-06");
  assert.deepEqual(mixed.token_components, { schema_version: 1, cached_input_tokens: 9004, output_tokens: 31 },
    "one record without cache_creation leaves input and cache writes unavailable for the day");
  for (const receipt of [full, mixed]) assert.deepEqual(validateReceiptSchema(receipt), []);
});

test("streaming rewrites of one request collapse to the final write, in any line order", async () => {
  const { cwd, env } = await sandbox("claude-code-stream-");
  const root = join(cwd, "projects", "p");
  await mkdir(root, { recursive: true });
  const partial = (uuid, second, output) => usageLine({
    uuid,
    timestamp: `2026-03-05T20:00:0${second}.000Z`,
    message: {
      model: "claude-test-model",
      usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 9000, output_tokens: output }
    }
  });
  const other = usageLine({
    uuid: "u-other",
    requestId: "req_2",
    timestamp: "2026-03-05T20:01:00.000Z",
    message: { model: "claude-test-model", usage: { input_tokens: 7, output_tokens: 3 } }
  });
  await writeFile(join(root, "s.jsonl"), [partial("a", 1, 2), partial("b", 2, 2), partial("d", 4, 900), partial("c", 3, 2), other].join("\n") + "\n");

  const [receipt] = receiptsIn(run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]).stdout);
  assert.equal(receipt.tokens, 100 + 50 + 900 + 7 + 3);
  assert.equal(receipt.calls, 2);
});

// After a compaction the last assistant record can reappear in a new transcript
// with every counter zeroed, under the same request id and timestamp.
const zeroedCopy = (overrides = {}) => usageLine({
  uuid: "u-copy",
  message: {
    model: "claude-test-model",
    usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 }
  },
  ...overrides
});

test("a zeroed copy of a request never replaces its real counters, whichever store is read first", async () => {
  const { cwd, env } = await sandbox("claude-code-zeroed-");
  const original = join(cwd, "original");
  const continued = join(cwd, "continued");
  await mkdir(join(original, "p"), { recursive: true });
  await mkdir(join(continued, "p"), { recursive: true });
  await writeFile(join(original, "p", "s.jsonl"), `${usageLine()}\n`);
  await writeFile(join(continued, "p", "s.jsonl"), `${zeroedCopy()}\n`);

  for (const order of [[original, continued], [continued, original]]) {
    const result = run(cwd, env, ["--dry-run", ...order.flatMap((dir) => ["--root", dir])]);
    assert.equal(result.status, 0, result.stderr);
    const receipts = receiptsIn(result.stdout);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].tokens, 175);
    assert.equal(receipts[0].calls, 1);
  }
});

test("a zeroed copy with a later timestamp still does not replace real counters", async () => {
  const { cwd, env } = await sandbox("claude-code-zeroed-later-");
  const root = join(cwd, "projects", "p");
  await mkdir(root, { recursive: true });
  const later = zeroedCopy({ timestamp: "2026-03-05T21:00:00.000Z" });
  for (const lines of [[usageLine(), later], [later, usageLine()]]) {
    await writeFile(join(root, "s.jsonl"), `${lines.join("\n")}\n`);
    const [receipt, ...rest] = receiptsIn(run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]).stdout);
    assert.equal(rest.length, 0);
    assert.equal(receipt.tokens, 175);
    assert.equal(receipt.calls, 1);
  }
});

test("real counters replace a zeroed record even when the zeroed one is later, and the settled write still wins", async () => {
  const { cwd, env } = await sandbox("claude-code-zeroed-stream-");
  const root = join(cwd, "projects", "p");
  await mkdir(root, { recursive: true });
  const write = (uuid, second, output) => usageLine({
    uuid,
    timestamp: `2026-03-05T20:00:0${second}.000Z`,
    message: { model: "claude-test-model", usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 9000, output_tokens: output } }
  });
  await writeFile(join(root, "s.jsonl"), [zeroedCopy({ timestamp: "2026-03-05T20:00:09.000Z" }), write("a", 1, 2), write("b", 3, 400), write("c", 2, 2)].join("\n") + "\n");
  const [receipt] = receiptsIn(run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]).stdout);
  assert.equal(receipt.tokens, 100 + 50 + 400);
  assert.equal(receipt.calls, 1);
});

test("a request whose only record is all zero is still no usage, as before", async () => {
  const { cwd, env } = await sandbox("claude-code-zero-only-");
  const root = join(cwd, "projects", "p");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "s.jsonl"), `${zeroedCopy()}\n${zeroedCopy({ uuid: "u-copy-2", timestamp: "2026-03-05T20:00:05.000Z" })}\n`);
  const result = run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(receiptsIn(result.stdout).length, 0);
  assert.match(`${result.stdout}${result.stderr}`, /no usage found; nothing written/);
});

test("stores that do not exist are reported as not found, and nothing is written", async () => {
  const { cwd, env } = await sandbox("claude-code-absent-");
  const result = run(cwd, env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /claude_code .*: not found/);
  assert.match(result.stdout, /claude_cowork .*: not found/);
  assert.doesNotMatch(result.stdout + result.stderr, /UNREADABLE|UNKNOWN/);
  await assert.rejects(readdir(join(cwd, "scratch")), { code: "ENOENT" });
});

test("CLAUDE_CONFIG_DIR and the platform's desktop data directory are the default stores", async () => {
  const { cwd, env } = await sandbox("claude-code-defaults-");
  env.CLAUDE_CONFIG_DIR = join(cwd, "relocated-claude");
  await mkdir(join(env.CLAUDE_CONFIG_DIR, "projects", "p"), { recursive: true });
  await writeFile(join(env.CLAUDE_CONFIG_DIR, "projects", "p", "s.jsonl"), `${usageLine()}\n`);
  const cowork = join(desktopDir(env), "local-agent-mode-sessions", "s");
  await mkdir(cowork, { recursive: true });
  await writeFile(join(cowork, "s.jsonl"), `${usageLine({ requestId: "req_cowork", timestamp: "2026-03-06T10:00:00.000Z" })}\n`);

  const result = run(cwd, env, ["--tag", "fixture/user"]);
  assert.equal(result.status, 0, result.stderr);
  const files = (await readdir(join(cwd, "scratch", "receipts"))).sort();
  // One file per source, so one store's failure can never overwrite the other's.
  assert.deepEqual(files, ["claude_code-fixture_user.jsonl", "claude_cowork-fixture_user.jsonl"]);
  const code = JSON.parse(await readFile(join(cwd, "scratch", "receipts", files[0]), "utf8"));
  const coworkReceipt = JSON.parse(await readFile(join(cwd, "scratch", "receipts", files[1]), "utf8"));
  assert.equal(code.date, "2026-03-05");
  assert.equal(coworkReceipt.source, "claude_cowork");
  assert.equal(coworkReceipt.date, "2026-03-06");
});

test("--source limits the run to one store", async () => {
  const { cwd, env } = await sandbox("claude-code-source-");
  await mkdir(join(env.HOME, ".claude", "projects", "p"), { recursive: true });
  await writeFile(join(env.HOME, ".claude", "projects", "p", "s.jsonl"), `${usageLine()}\n`);

  const result = run(cwd, env, ["--dry-run", "--source", "claude_cowork"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(receiptsIn(result.stdout).length, 0);
  assert.doesNotMatch(result.stderr, /claude_code /);

  assert.equal(run(cwd, env, ["--source", "claude_web"]).status, 64);
});

test("an unreadable store exits 3, is reported as unknown, and leaves the previous receipts untouched", async (t) => {
  if (process.getuid?.() === 0) return t.skip("permissions do not bind root");
  const { cwd, env } = await sandbox("claude-code-eacces-");
  const locked = join(env.HOME, ".claude", "projects");
  await mkdir(locked, { recursive: true });
  const previous = join(cwd, "scratch", "receipts", "claude_code-fixture_user.jsonl");
  await mkdir(join(cwd, "scratch", "receipts"), { recursive: true });
  await writeFile(previous, "previous receipts\n");
  await chmod(locked, 0o000);
  try {
    const result = run(cwd, env, ["--source", "claude_code", "--tag", "fixture/user"]);
    assert.equal(result.status, 3);
    assert.match(result.stdout, /UNREADABLE \(EACCES\)/);
    assert.match(result.stderr, /UNKNOWN, not zero/);
  } finally {
    await chmod(locked, 0o755);
  }
  assert.equal(await readFile(previous, "utf8"), "previous receipts\n");
});

for (const [name, patch] of [
  ["string input", { input_tokens: "synthetic-sensitive-counter" }],
  ["negative cache creation", { cache_creation_input_tokens: -50 }],
  ["fractional output", { output_tokens: 2.5 }],
  ["boolean cache read", { cache_read_input_tokens: true }]
]) {
  test(`a ${name} counter fails closed, writes nothing, and is not echoed`, async () => {
    const { cwd, env } = await sandbox("claude-code-malformed-");
    const root = join(cwd, "projects-backup", "some-project");
    await mkdir(root, { recursive: true });
    const line = JSON.parse(usageLine());
    Object.assign(line.message.usage, patch);
    await writeFile(join(root, "session.jsonl"), `${usageLine({ requestId: "req_ok" })}\n${JSON.stringify(line)}\n`);

    const result = run(cwd, env, ["--root", join(cwd, "projects-backup"), "--tag", "backup-2026-03"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /malformed counters/);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-sensitive-counter/);
    await assert.rejects(readdir(join(cwd, "scratch")), { code: "ENOENT" });
  });
}

test("a sub-agent model-call log beside a transcript is read, not treated as an unreadable store", async () => {
  const { cwd, env } = await sandbox("claude-code-record-");
  const root = join(cwd, "projects", "p");
  const calls = join(root, "session-1", "subagents", "model-calls");
  await mkdir(calls, { recursive: true });
  await writeFile(join(root, "session-1.jsonl"), `${usageLine()}\n`);
  // As observed on a real install: user and attachment entries, no usage.
  await writeFile(join(calls, "calls.jsonl.record"), `${JSON.stringify({ type: "user", uuid: "u-call", timestamp: "2026-03-05T20:00:01.000Z", message: { role: "user", content: "synthetic" } })}\n`);

  const result = run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]);
  assert.equal(result.status, 0, result.stderr);
  const [receipt, ...rest] = receiptsIn(result.stdout);
  assert.equal(rest.length, 0);
  assert.equal(receipt.tokens, 175);
  assert.equal(receipt.calls, 1);

  // If such a log ever carries usage, it counts once under its request id.
  await writeFile(join(calls, "calls.jsonl.record"), `${usageLine({ uuid: "u-dup" })}\n${usageLine({ uuid: "u-new", requestId: "req_sub", message: { model: "claude-test-model", usage: { input_tokens: 5, output_tokens: 5 } } })}\n`);
  const [withUsage] = receiptsIn(run(cwd, env, ["--dry-run", "--root", join(cwd, "projects")]).stdout);
  assert.equal(withUsage.tokens, 185);
  assert.equal(withUsage.calls, 2);
});

test("a transcript in an unrecognized format makes its store unknown, not smaller", async () => {
  const { cwd, env } = await sandbox("claude-code-unknown-format-");
  const projects = join(env.HOME, ".claude", "projects", "some-project");
  await mkdir(projects, { recursive: true });
  await writeFile(join(projects, "session.jsonl"), `${usageLine()}\n`);
  await writeFile(join(projects, "older.jsonl.zst"), "synthetic compressed transcript");
  const previous = join(cwd, "scratch", "receipts", "claude_code-fixture_user.jsonl");
  await mkdir(join(cwd, "scratch", "receipts"), { recursive: true });
  await writeFile(previous, "previous receipts\n");

  const result = run(cwd, env, ["--source", "claude_code", "--tag", "fixture/user"]);
  assert.equal(result.status, 3);
  assert.match(result.stdout, /UNREADABLE \(unrecognized transcript format \.jsonl\.zst\)/);
  assert.match(result.stderr, /UNKNOWN, not zero/);
  assert.equal(await readFile(previous, "utf8"), "previous receipts\n");
});
