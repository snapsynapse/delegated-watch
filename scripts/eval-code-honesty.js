// Static checks for the one bug class this project cannot tolerate: code that
// turns "I could not read it" into "there was nothing there".
//
// Both instances found on 2026-07-26 were invisible to the dataset evals,
// because the data they produced was internally consistent -- just incomplete.
// A day missing from the file because a directory was unreadable validates
// exactly like a day that genuinely had no usage. The only place to catch that
// is where the read happens.
//
// Usage:
//   node scripts/eval-code-honesty.js [--strict]
//
// Suppress a deliberate case with a trailing comment on the catch line:
//   } catch { // honesty-ok: <reason>
//
// It also refuses a realistic token count written into a comment or an
// embedded example unless the same line says it is synthetic, an example, or
// a documented limit. Such numbers have been real usage copied into code
// before. The finding names the file, line, and rule, never the number.
//
// Two rules guard decisions that a new script could undo without any test
// noticing. A file is written through scripts/lib/private-file.js, which makes
// it readable by its owner only, or the line (or the comment line above it)
// says why not:
//   // write-ok: <reason>
// And a request leaves this machine only through scripts/lib/relay-request.js
// or scripts/lib/keyed-fetch.js, which hold the timeouts and redirect rules.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

// Every shipped module: build and extraction scripts, and the dashboard source
// that is baked into the served page. A personal value inlined in src/ reaches
// the public site, so it is scanned with the same rules.
const SCAN_DIRS = ["scripts", "src"];
const strict = process.argv.includes("--strict");
const findings = [];
const note = (file, line, rule, detail) => findings.push({ file, line, rule, detail });

// Usage context, a count of four or more digits (with or without thousands
// separators), and the words that make one acceptable. Dates, hashes, version
// strings, and numbers carrying a unit of time or size are removed first, so a
// date or a constant like "86400 seconds" beside the word "tokens" is not
// mistaken for a count.
const USAGE_CONTEXT = /\b(?:tokens?|calls|usage)\b/i;
const USAGE_NUMBER = /(?<![\w.])(?:\d{1,3}(?:,\d{3})+|\d{4,})(?![\w.])/;
const USAGE_EMBEDDED = /\b(?:tokens|calls|input_tokens|output_tokens|total_tokens)["']?\s*:\s*\d{4,}/;
const USAGE_MARKER = /\b(?:synthetic|example|threshold|limit|maximum|minimum|cap)\b/i;
const notCounts = (text) => text
  .replace(/\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?/g, "")
  .replace(/\b[0-9a-f]{7,}\b/gi, "")
  .replace(/\bv?\d+\.\d+\.\d+\b/g, "")
  .replace(/\b[\d,]+\s*(?:ms|s|sec|seconds?|minutes?|hours?|days?|bytes?|[kmg]i?b|%)(?![\w])/gi, "");

// Every JavaScript module under scripts/, whatever extension it carries. The
// capture wrappers are .mjs and read provider counters, which is exactly the
// work these rules exist to guard; scanning only .js exempted them silently.
// `--list` prints the scanned set so a test can assert it never narrows again.
const SCANNED_EXTENSIONS = [".js", ".mjs", ".cjs"];
const isScannable = (name) => SCANNED_EXTENSIONS.some((ext) => name.endsWith(ext));

async function* jsFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(path);
    else if (isScannable(entry.name)) yield path;
  }
}

const PRIVATE_WRITER = join("scripts", "lib", "private-file.js");
const REQUEST_SENDER = join("scripts", "lib", "relay-request.js");
// Writes only synthetic fixtures, into a temporary directory it removes. The
// reason is recorded here, not in the script, whose bytes the assistant guide
// pinned until the guide was withdrawn at the final release.
const PINNED_WRITER = join("scripts", "demo-import.js");
const FILE_WRITE =
  /\b(?:writeFile|appendFile|copyFile|cp)(?:Sync)?\s*\(|\bcreateWriteStream\s*\(|\bopen(?:Sync)?\s*\([^)]*["'][wa][+x]*["']|\b(?:writeFile|appendFile|copyFile|createWriteStream)(?:Sync)?\s+as\b/;
const WRITE_REASON = /\/\/.*\bwrite-ok:\s*\S/;
const NETWORK_MODULE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?:node:)?(?:https?|http2|net|tls|dgram|undici)["']/;
// A module that only listens is not one that sends.
const LISTENS_ONLY = /^\s*import\s*\{\s*createServer\s*\}\s*from/;

const files = [];
for (const dir of SCAN_DIRS) for await (const file of jsFiles(dir)) files.push(file);
files.sort();

if (process.argv.includes("--list")) {
  for (const file of files) console.log(file);
  process.exit(0);
}

for (const file of files) {
  const source = await readFile(file, "utf8");
  const lines = source.split("\n");

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const isComment = /^\s*(?:\/\/|\*)/.test(line);
    if (!isComment && ![PRIVATE_WRITER, PINNED_WRITER].includes(file) && FILE_WRITE.test(line)) {
      const above = /^\s*\/\//.test(lines[index - 1] ?? "") ? lines[index - 1] : "";
      if (!WRITE_REASON.test(line) && !WRITE_REASON.test(above)) {
        note(file, lineNo, "unguarded-write",
          "writes a file without scripts/lib/private-file.js and without a write-ok reason");
      }
    }
    if (!isComment && file !== REQUEST_SENDER && NETWORK_MODULE.test(line) && !LISTENS_ONLY.test(line)) {
      note(file, lineNo, "unguarded-request",
        "imports a network module; send requests through scripts/lib/relay-request.js or scripts/lib/keyed-fetch.js");
    }
    if (/honesty-ok/.test(line)) return;

    const comment = line.match(/(?:^|\s)\/\/(.*)$/)?.[1] ?? line.match(/^\s*\*(.*)$/)?.[1] ?? null;
    const inComment = comment !== null && USAGE_CONTEXT.test(comment) && USAGE_NUMBER.test(notCounts(comment));
    if ((inComment || USAGE_EMBEDDED.test(line)) && !USAGE_MARKER.test(line)) {
      note(file, lineNo, "usage-literal",
        "a token-usage number with no synthetic, example, or limit marker on the line");
    }

    // A catch whose entire body is return/continue discards the reason the read
    // failed. Absence and inaccessibility become the same outcome.
    if (/}\s*catch\s*(\([^)]*\))?\s*{\s*$/.test(line)) {
      const body = [];
      for (let i = index + 1; i < lines.length && body.length < 4; i += 1) {
        const next = lines[i].trim();
        if (next === "}") break;
        if (next && !next.startsWith("//")) body.push(next);
      }
      const silent = body.length === 1 && /^(return|continue|break)\b[^=]*;?$/.test(body[0]);
      if (silent) {
        note(file, lineNo, "silent-catch",
          `catch body is only "${body[0]}" — the failure reason is discarded`);
      }
    }

    // Inline single-line form of the same thing.
    if (/catch\s*(\([^)]*\))?\s*{\s*(return|continue)[^}]*}/.test(line)) {
      note(file, lineNo, "silent-catch", "inline catch discards the failure reason");
    }
  });

  // An extractor reads someone else's store, so it must distinguish a missing
  // store from an unreadable one -- either by inspecting error.code or by
  // failing loudly. Estimators read files handed to them explicitly, so a
  // missing path is a user error and this does not apply.
  const isExtractor = /\/extract-[^/]+\.(js|mjs|cjs)$/.test(file);
  if (isExtractor) {
    const inspectsCode = /error\.code|err\.code|\.code === "E/.test(source);
    const failsLoudly = /process\.exit\(1\)/.test(source);
    if (!inspectsCode && !failsLoudly) {
      note(file, 0, "unreadable-store",
        "reads a store but neither inspects error.code nor exits on failure");
    }
  }

  // Dropping an unparseable line is fine; dropping it uncounted is data loss
  // that looks like absence.
  if (
    /JSON\.parse\(line\)/.test(source) &&
    !/parseFailures|parseErrors|malformed|honesty-jsonl-ok/.test(source)
  ) {
    note(file, 0, "uncounted-parse-failure",
      "parses JSONL lines but never counts failures");
  }

  const personalConstant = source.match(
    // Any IANA zone literal: a timezone is configuration, and naming one in
    // code publishes where its author lives.
    /["'`](?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z_]+["'`]|["'`]2022-11-30["'`]/
  );
  if (personalConstant) {
    note(file, 0, "inline-personal-constant",
      `personal value ${personalConstant[0]} must come from config/profile.json`);
  }
}

const byRule = findings.reduce((acc, f) => {
  (acc[f.rule] ??= []).push(f);
  return acc;
}, {});

const RULES = {
  "silent-catch": "FAIL",
  "unreadable-store": "FAIL",
  "uncounted-parse-failure": "WARN",
  "inline-personal-constant": "FAIL",
  "usage-literal": "FAIL",
  "unguarded-write": "FAIL",
  "unguarded-request": "FAIL"
};

console.log(`Scanned ${files.length} scripts for unknown-vs-zero hazards.\n`);
let failed = 0;
let warned = 0;
for (const [rule, severity] of Object.entries(RULES)) {
  const hits = byRule[rule] ?? [];
  if (!hits.length) {
    console.log(`ok    ${rule}`);
    continue;
  }
  for (const hit of hits) {
    const where = hit.line ? `${hit.file}:${hit.line}` : hit.file;
    console.log(`${severity.padEnd(5)} ${rule.padEnd(24)} ${where}\n        ${hit.detail}`);
  }
  if (severity === "FAIL") failed += hits.length;
  else warned += hits.length;
}

console.log(`\n${files.length} scripts: ${failed} fail, ${warned} warn.`);
if (failed || (strict && warned)) process.exit(1);
