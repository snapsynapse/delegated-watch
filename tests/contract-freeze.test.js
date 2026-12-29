// The 1.0.0 freeze, held to the code. DATA_CONTRACT.md states a version for
// each part of the contract, the columns of both CSV files, and a dedupe
// convention per shipped source; README.md states the supported platforms.
// Each statement here is compared with the thing it describes, so the frozen
// wording cannot drift from what the release actually does.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PROVIDER_COST_SCHEMA_VERSION,
  RECEIPT_SCHEMA_VERSION,
  TOKEN_COMPONENT_SCHEMA_VERSION
} from "../scripts/lib/receipt-schema.js";
import { EMPTY_KNOWN_ACTIVITY } from "../scripts/lib/record-paths.js";
import { REVIEWED_DRIVERS } from "../scripts/lib/dataset-validation.js";
import { isSupportedNodeVersion } from "../scripts/lib/runtime.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFile(join(repo, path), "utf8");
const section = (text, heading) => {
  const start = text.indexOf(`## ${heading}\n`);
  assert.notEqual(start, -1, `missing section: ${heading}`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end === -1 ? undefined : end);
};

const contract = await read("DATA_CONTRACT.md");
const stability = section(contract, "Stability");

test("the stability table states the version each part of the contract really has", () => {
  const stated = new Map(
    [...stability.matchAll(/^\| ([^|]+?) \| (\d+) \|/gm)].map(([, part, version]) => [part, Number(version)])
  );
  assert.equal(stated.get("Receipt"), RECEIPT_SCHEMA_VERSION);
  assert.equal(stated.get("Token components"), TOKEN_COMPONENT_SCHEMA_VERSION);
  assert.equal(stated.get("Provider-reported cost"), PROVIDER_COST_SCHEMA_VERSION);
  assert.equal(stated.get("Known activity, `config/known-activity.json`"), EMPTY_KNOWN_ACTIVITY.schema_version);
  assert.match(contract, new RegExp(`## Receipt schema \\(v${RECEIPT_SCHEMA_VERSION}\\)`));
});

test("the dataset file is described as unversioned, and the shipped one is a bare array", async () => {
  assert.match(stability, /bare array and carries no version field/);
  const rows = JSON.parse(await read("public/data/daily-burn.json"));
  assert.ok(Array.isArray(rows));
  assert.ok(rows.every((row) => !("schema_version" in row)));
});

test("the CSV columns the contract freezes are the columns the export writes", async () => {
  const source = await read("scripts/export-csv.js");
  const headers = [...source.matchAll(/row\(\[\s*((?:"[a-z_]+",?\s*)+)\]\)/g)]
    .map(([, body]) => [...body.matchAll(/"([a-z_]+)"/g)].map(([, name]) => name));
  assert.equal(headers.length, 2, "expected one wide and one detail header in scripts/export-csv.js");
  const stated = (label) => {
    const line = stability.match(new RegExp(`The ${label} file's (?:columns )?are ([^.]+)\\.`));
    assert.ok(line, `the contract does not list the ${label} file's columns`);
    return [...line[1].matchAll(/`([a-z_]+)`/g)].map(([, name]) => name);
  };
  assert.deepEqual(stated("wide"), headers[0]);
  assert.deepEqual(stated("detail"), headers[1]);
});

test("every shipped reader's source has a dedupe convention", async () => {
  const table = section(contract, "Dedupe keys");
  const conventions = table.split("\n").filter((line) => line.startsWith("| ")).map((line) => line.split("|")[1]);
  const named = (id) => conventions.some((cell) => new RegExp(`(^|[ ,])${id}(,|$| )`).test(cell.trim()));
  const shipped = [
    "claude_code", "codex", "goose", "cline", "roo_code", "kilo", "snapdev", "gemini_cli", "qwen_code",
    "copilot_cli", "cursor", "zed_agent", "claude_api", "openai_api", "claude_chat", "claude_design", "chatgpt",
    "perplexity_api", "typesafe_api", "ollama"
  ];
  for (const id of shipped) assert.ok(named(id), `no dedupe convention for ${id}`);
  assert.ok(conventions.some((cell) => cell.includes("OpenAI-compatible capture")));
  const scripts = Object.keys(JSON.parse(await read("package.json")).scripts)
    .filter((name) => /^(extract|estimate):|:capture$/.test(name));
  const commands = await read("guides/commands.md");
  for (const name of scripts) assert.ok(commands.includes(`\`npm run ${name}\``), `guides/commands.md omits ${name}`);
});

test("the driver vocabulary in the contract is the validator's list, and the freeze lets it grow", () => {
  const vocabulary = section(contract, "Driver vocabulary");
  const stated = new Set();
  for (const [, term] of vocabulary.matchAll(/`([a-z:{},]+)`/g)) {
    const group = term.match(/^([a-z]+):\{([a-z,]+)\}$/);
    if (group) for (const kind of group[2].split(",")) stated.add(`${group[1]}:${kind}`);
    else stated.add(term);
  }
  // `unreviewed` is a workflow state the validator admits only before review.
  assert.ok(stated.delete("unreviewed"), "the contract explains unreviewed");
  assert.deepEqual([...stated].sort(), [...REVIEWED_DRIVERS].sort());
  assert.match(stability, /^- Removing a driver from the vocabulary, or changing what one means\.$/m);
  assert.match(stability, /^- A new driver\. .*A consumer must tolerate a driver it does not know\./m);
  assert.ok(!/closed list/.test(stability));
});

test("nothing is described as being ported or planned", async () => {
  for (const path of ["DATA_CONTRACT.md", "SURFACES.md", "CONTRIBUTING.md", "README.md", "INTENT.md", "guides/README.md"]) {
    // A dated decision log records what was true on its date, so it is not checked.
    const text = (await read(path)).split("\n## Changelog\n")[0];
    assert.ok(!/being ported/i.test(text), `${path} still says something is being ported`);
    assert.ok(!/what is planned/i.test(text), `${path} still says something is planned`);
  }
});

test("the README's platform statement matches the runtime check, the pinned line, and the CI matrix", async () => {
  const platforms = section(await read("README.md"), "Supported platforms");
  const pinned = (await read(".node-version")).trim();
  const [major, minor] = pinned.split(".");
  assert.ok(platforms.includes(`${major}.${minor} or later on the Node ${major} LTS line`), "pinned Node line");
  assert.ok(platforms.includes("Node 26"));
  assert.ok(isSupportedNodeVersion(pinned) && isSupportedNodeVersion("26.0.0"));
  assert.ok(!isSupportedNodeVersion("25.0.0") && !isSupportedNodeVersion(`${major}.${Number(minor) - 1}.0`));
  assert.equal(JSON.parse(await read("package.json")).engines.node, `>=${pinned} <25 || >=26 <27`);

  const ci = await read(".github/workflows/ci.yml");
  const runners = [...ci.matchAll(/^\s+- ((?:ubuntu|macos|windows)-[\w.-]+)\s*$/gm)].map(([, name]) => name);
  assert.deepEqual(runners, ["ubuntu-latest"], "the platform statement assumes CI runs on Ubuntu only");
  assert.match(platforms, /\*\*Linux\.\*\* The test suite passes on Ubuntu on both Node lines in CI/);
  assert.match(platforms, /\*\*Windows\.\*\* Untested\. Nothing runs there in CI/);
  assert.match(platforms, /\*\*macOS\.\*\* Supported\./);
  assert.match(platforms, /data contract in this release is the one that freezes at 1\.0\.0/);
});
