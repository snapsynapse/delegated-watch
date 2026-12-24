// Generated origin and machine labels carry nothing about the machine, stay the
// same from run to run, and never split a store that already has a label. Each
// test runs in a copy of scripts/ and config/, so the real checkout's identity
// and evidence are neither read nor written.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { hostDerivedIdentity, slug } from "../scripts/lib/local-identity.js";

const repo = resolve(import.meta.dirname, "..");
const OLD = hostDerivedIdentity();

const checkout = async () => {
  const root = await mkdtemp(join(tmpdir(), "local-identity-"));
  for (const dir of ["scripts", "config"]) await cp(join(repo, dir), join(root, dir), { recursive: true });
  for (const local of ["identity.json", "record.json"]) await rm(join(root, "config", local), { force: true });
  await cp(join(repo, "package.json"), join(root, "package.json"));
  return root;
};
const labels = (root, env = {}) => new Promise((done, reject) => {
  const inherited = { ...process.env };
  for (const name of ["TOKEN_DASHBOARD_IDENTITY_FILE", "TOKEN_DASHBOARD_MACHINE_ALIAS"]) delete inherited[name];
  // The working directory is elsewhere, as it is for the Claude Code hook.
  execFile(process.execPath, ["--input-type=module", "-e", `
    const { localOrigin } = await import(process.argv[1] + "/scripts/lib/origin.js");
    const { machineAlias } = await import(process.argv[1] + "/scripts/lib/openai-integrity.js");
    console.log(JSON.stringify({ origin: await localOrigin(), machine_alias: machineAlias() }));
  `, root], { cwd: tmpdir(), env: { ...inherited, ...env } }, (error, stdout, stderr) =>
    error ? reject(new Error(stderr)) : done({ ...JSON.parse(stdout), stderr }));
});
const identityOf = async (root) => JSON.parse(await readFile(join(root, "config/identity.json"), "utf8"));

test("a new checkout gets random labels, unrelated to the host or the user", async () => {
  const [one, two] = [await labels(await checkout()), await labels(await checkout())];
  for (const { origin, machine_alias: alias, stderr } of [one, two]) {
    assert.match(origin, /^machine-[a-f0-9]{10}\/profile-[a-f0-9]{6}$/);
    assert.match(alias, /^machine-[a-f0-9]{10}$/);
    assert.notEqual(origin, OLD.origin);
    assert.notEqual(alias, OLD.machine_alias);
    assert.equal(stderr, "");
  }
  assert.notEqual(one.origin, two.origin, "nothing on this machine determines the label");
  assert.notEqual(one.machine_alias, two.machine_alias);
});

test("the labels are saved once, privately, and every later run reuses them", async () => {
  const root = await checkout();
  // Started together: a hook can fire while a refresh is on its first run.
  const runs = await Promise.all(Array.from({ length: 6 }, () => labels(root)));
  const identity = await identityOf(root);
  for (const run of [...runs, await labels(root)]) {
    assert.equal(run.origin, identity.origin);
    assert.equal(run.machine_alias, identity.machine_alias);
  }
  assert.equal(identity.origin_basis, "random");
  assert.equal((await stat(join(root, "config/identity.json"))).mode & 0o077, 0, "readable by its owner only");
  assert.match(await readFile(join(repo, ".gitignore"), "utf8"), /^\/config\/identity\.json$/m);
});

test("a store whose receipts carry the old labels keeps them, so it is not counted twice", async () => {
  const root = await checkout();
  await mkdir(join(root, "scratch/receipts"), { recursive: true });
  await writeFile(join(root, "scratch/receipts/codex.jsonl"),
    `${JSON.stringify({ source: "codex", origin: OLD.origin, machine_alias: OLD.machine_alias })}\n`);
  const first = await labels(root);
  assert.equal(first.origin, OLD.origin);
  assert.equal(first.machine_alias, OLD.machine_alias);
  assert.match(first.stderr, /derived from this machine's hostname/);
  assert.ok(!first.stderr.includes(OLD.origin), "the notice does not print the label");
  assert.equal((await identityOf(root)).origin_basis, "kept-host-derived");
  // Pinned: the label outlives the receipts that caused it to be kept.
  await rm(join(root, "scratch"), { recursive: true });
  const later = await labels(root);
  assert.equal(later.origin, OLD.origin);
  assert.equal(later.stderr, "", "said once, not on every run");
});

test("an imported record is evidence too, each label is judged on its own", async () => {
  const root = await checkout();
  await writeFile(join(root, "config/record.json"), JSON.stringify({ dir: "record" }));
  await mkdir(join(root, "record"));
  await writeFile(join(root, "record/daily-burn.json"),
    JSON.stringify([{ sources: { codex: { tokens: 1, by_origin: { [OLD.origin]: 1 } } } }]));
  const run = await labels(root);
  assert.equal(run.origin, OLD.origin);
  assert.notEqual(run.machine_alias, OLD.machine_alias);
});

test("configured labels win and generate nothing", async () => {
  const root = await checkout();
  const path = join(root, "config/profile.json");
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, "utf8")), origin: "machine/example" }));
  const run = await labels(root, { TOKEN_DASHBOARD_MACHINE_ALIAS: "example" });
  assert.equal(run.origin, "machine/example");
  assert.equal(run.machine_alias, "example");
  await assert.rejects(identityOf(root), { code: "ENOENT" });
});

test("a damaged identity file is refused, never replaced by a new identity", async () => {
  for (const damaged of ["{", "{}", JSON.stringify({ schema_version: 1, origin: "UPPER", machine_alias: "x" })]) {
    const root = await checkout();
    await writeFile(join(root, "config/identity.json"), damaged);
    await assert.rejects(labels(root), /identity/);
    assert.equal(await readFile(join(root, "config/identity.json"), "utf8"), damaged);
  }
});

test("no other shipped module derives a label from the host or the user", async () => {
  assert.ok(OLD.origin.startsWith(slug(hostname().replace(/\.local$/i, ""))) && OLD.origin.endsWith(slug(userInfo().username)));
  for (const name of ["origin.js", "openai-integrity.js", "profile.js"]) {
    assert.doesNotMatch(await readFile(join(repo, "scripts/lib", name), "utf8"), /from "node:os"/, name);
  }
});
