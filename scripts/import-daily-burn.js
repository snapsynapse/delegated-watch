// Deterministic importer: merge receipt JSONL from scratch/receipts/ into
// public/data/daily-burn.json.
//
// Receipt line shape:
//   {"date":"2025-01-04","timezone":TIMEZONE,"source":"codex",
//    "tokens":4200,"calls":6,"fidelity":"exact","provenance":"synthetic: example receipt"}
//
// Rules:
// - Receipts are aggregated by date + source across all input files
//   (tokens and calls sum; fidelity downgrades to estimated if any
//   contributing receipt is estimated). Incomplete receipt coverage and its
//   scrubbed reason codes survive on the source entry.
// - Imported entries replace same-source entries on existing rows.
//   Sample rows lose their sample sources entirely when any real data
//   arrives for that day.
// - New dates get driver "unreviewed" and an import evidence note; review
//   and relabel before deploying.
// - Receipts for the in-progress Sunday-to-Saturday week are held back, so
//   the record only gains complete weeks and ends on the last complete
//   Saturday. With import_weeks "daily" in config/profile.json only the
//   in-progress day is held back: a day is imported once it has fully elapsed
//   in TIMEZONE, so a row always describes a whole day. --complete-weeks
//   forces whole weeks for one run.
// - --recent skips receipts dated before the finalization horizon
//   (finalizedThrough), so a routine run cannot re-litigate final days.
// - Totals are recomputed; output stays sorted by date.
//
// Usage:
//   node scripts/import-daily-burn.js [--dry-run] [--recent] [--complete-weeks] [file.jsonl ...]
//   (no file args: reads every scratch/receipts/*.jsonl plus receipts/*.jsonl,
//    the gitignored inbox where receipt files synced from other machines land)

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  aggregateTokenComponents,
  reconcileReceipts,
  validateReceiptSchema,
  weakestAuthority
} from "./lib/receipt-schema.js";
import {
  applySourceEntryExclusions,
  loadSourceEntryExclusions
} from "./lib/source-entry-exclusions.js";
import {
  assertSettledEntriesIntact,
  loadSettledSourceEntries,
  partitionSettledReceipts
} from "./lib/settled-source-entries.js";

import { assertDataset } from "./lib/dataset-validation.js";
import {
  acceptDataset,
  assertNoPendingAcceptance,
  planPersistedAuthorityTransitions
} from "./lib/accepted-evidence.js";
import { assertHistoricalPreservation, importArguments, partitionCompleteReceipts } from "./lib/import-policy.js";
import { HELD_SUFFIX } from "./lib/hook-capture.js";
import { MISSED_SUFFIX, summarizeMissed } from "./lib/missed-capture.js";
import { recordPaths } from "./lib/record-paths.js";

const DATA_FILE = recordPaths().dataset;
const RECEIPT_DIRS = ["scratch/receipts", "receipts"];
const { finalizedThrough, importWeeks, timezone, windowStart } = await import("./lib/profile.js");
const TIMEZONE = await timezone();

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const { correction, files: inputFiles } = importArguments(args);
let files = inputFiles;
await assertNoPendingAcceptance();

if (!files.length) {
  for (const dir of RECEIPT_DIRS) {
    try {
      files.push(
        ...(await readdir(dir))
          .filter((name) => name.endsWith(".jsonl"))
          .sort()
          .map((name) => join(dir, name))
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}
// Hook captures held for review are not evidence yet, but they are not nothing
// either: say they are waiting, or a day would read as complete without them.
// The same goes for calls the hook saw and could not count at all.
for (const dir of RECEIPT_DIRS) {
  let names;
  try {
    names = (await readdir(dir)).sort();
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  for (const name of names.filter((value) => value.endsWith(HELD_SUFFIX))) {
    const waiting = (await readFile(join(dir, name), "utf8")).split("\n").filter((line) => line.trim()).length;
    if (waiting) console.warn(`${waiting} hook capture(s) held for review in ${join(dir, name)}: not imported. See guides/perplexity-and-typesafe-capture.md.`);
  }
  for (const name of names.filter((value) => value.endsWith(MISSED_SUFFIX))) {
    const { total, detail } = summarizeMissed(await readFile(join(dir, name), "utf8"));
    if (total) console.warn(`${total} API call(s) may be missing from the record, unknown and not zero (${detail}). Listed in ${join(dir, name)}; see guides/perplexity-and-typesafe-capture.md.`);
  }
}
if (!files.length) {
  console.error(`No receipt files found. Pass paths or add JSONL under ${RECEIPT_DIRS.join("/ or ")}/.`);
  process.exit(1);
}

const errors = [];
let receipts = [];
for (const file of files) {
  // honesty-jsonl-ok: every parse error is collected and fails the import.
  const lines = (await readFile(file, "utf8")).split("\n").filter((line) => line.trim());
  lines.forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    let receipt;
    try {
      receipt = JSON.parse(line);
    } catch {
      errors.push(`${where} is not valid JSON`);
      return;
    }
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) { errors.push(`${where} must be a receipt object`); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receipt.date ?? "")) errors.push(`${where} has invalid date`);
    if (receipt.timezone !== TIMEZONE) errors.push(`${where} timezone must be ${TIMEZONE}`);
    if (!/^[a-z0-9_]+$/.test(receipt.source ?? "")) errors.push(`${where} source must be lowercase snake_case`);
    if (!["exact", "estimated"].includes(receipt.fidelity)) errors.push(`${where} fidelity must be exact or estimated`);
    if ("origin" in receipt && !/^[a-z0-9][a-z0-9._/-]*$/.test(receipt.origin)) errors.push(`${where} origin must be lowercase alphanumeric with . _ - / separators`);
    errors.push(...validateReceiptSchema(receipt, where));
    receipts.push({ ...receipt, _where: where });
  });
}
const reconciliation = reconcileReceipts(receipts);
errors.push(...reconciliation.errors);
receipts = reconciliation.receipts;

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
// By default the importer holds back the whole week in progress, so the record
// ends on the last complete Saturday. import_weeks "daily" in
// config/profile.json holds back only today. --complete-weeks forces whole
// weeks for one run, which is always safe; there is no per-run daily flag,
// because the dashboard reads the profile to decide which days were scanned.
const completeWeeks = args.includes("--complete-weeks") || (await importWeeks()) === "complete";
const complete = partitionCompleteReceipts(receipts, TIMEZONE, await windowStart(), new Date(), { completeWeeks });
const { heldBack } = complete;
receipts = complete.receipts;

let rows = JSON.parse(await readFile(DATA_FILE, "utf8"));
const beforeRows = structuredClone(rows);
const exclusions = await loadSourceEntryExclusions();
const settled = await loadSettledSourceEntries();
assertSettledEntriesIntact(beforeRows, settled, { label: "committed dataset" });
const settledSplit = partitionSettledReceipts(receipts, settled, beforeRows);
receipts = settledSplit.kept;
// --recent imports only the finalization window. Days older than the horizon
// are already recorded and final; re-admitting their receipts on every run
// only re-litigates settled history against newer acceptance rules. Opt-in:
// omit it for a deliberate whole-history import.
const importHorizon = args.includes("--recent") ? await finalizedThrough() : null;
const beforeHorizon = importHorizon ? receipts.filter((receipt) => receipt.date < importHorizon) : [];
if (beforeHorizon.length) {
  receipts = receipts.filter((receipt) => receipt.date >= importHorizon);
  console.log(
    `Skipped ${beforeHorizon.length} receipt(s) dated before ${importHorizon}: those days are final. ` +
      "Omit --recent for a deliberate whole-history import."
  );
}
const authorityPlan = await planPersistedAuthorityTransitions({ rows, receipts, exclusions, settled, correction });
rows = authorityPlan.rows;
receipts = authorityPlan.receipts;

// Aggregate by date + source.
const buckets = new Map();
for (const receipt of receipts) {
  const key = `${receipt.date} ${receipt.source}`;
  const bucket = buckets.get(key) ?? {
    date: receipt.date,
    source: receipt.source,
    tokens: 0,
    calls: 0,
    hasCalls: false,
    fidelity: "exact",
    coverage: "complete",
    coverageReasons: new Set(),
    drivers: new Set(),
    componentReceipts: [],
    // Which (machine, profile) or account each token came from. Kept alongside
    // the sum so a day worked on several machines can still be broken down.
    byOrigin: new Map()
  };
  bucket.tokens += receipt.tokens;
  if (receipt.origin) {
    bucket.byOrigin.set(receipt.origin, (bucket.byOrigin.get(receipt.origin) ?? 0) + receipt.tokens);
  }
  if ("calls" in receipt) {
    bucket.calls += receipt.calls;
    bucket.hasCalls = true;
  }
  if (receipt.fidelity === "estimated") bucket.fidelity = "estimated";
  if (receipt.coverage === "incomplete") bucket.coverage = "incomplete";
  for (const reason of receipt.coverage_reasons ?? []) bucket.coverageReasons.add(reason);
  if (receipt.driver) bucket.drivers.add(receipt.driver);
  bucket.componentReceipts.push(receipt);
  buckets.set(key, bucket);
}

const rowsByDate = new Map(rows.map((row) => [row.date, row]));

let updatedSources = 0;
const touchedDates = new Set();
for (const bucket of buckets.values()) {
  let row = rowsByDate.get(bucket.date);
  if (!row) {
    row = {
      date: bucket.date,
      timezone: TIMEZONE,
      sources: {},
      total: 0,
      driver: [...bucket.drivers][0] ?? "unreviewed",
      evidence: "imported from local receipts; pending review"
    };
    rowsByDate.set(bucket.date, row);
  } else if (!touchedDates.has(bucket.date)) {
    // Real data supersedes sample placeholders for the whole day.
    for (const [source, entry] of Object.entries(row.sources)) {
      if (entry.fidelity === "sample") delete row.sources[source];
    }
  }
  touchedDates.add(bucket.date);
  const entry = { tokens: bucket.tokens, fidelity: bucket.fidelity };
  if (bucket.coverage === "incomplete") {
    entry.coverage = "incomplete";
    entry.coverage_reasons = [...bucket.coverageReasons].sort();
  }
  if (bucket.hasCalls) entry.calls = bucket.calls;
  const tokenComponents = aggregateTokenComponents(bucket.componentReceipts);
  if (tokenComponents) entry.token_components = tokenComponents;
  // Where the counter came from, weakest contributor first; absent when any
  // contributing receipt predates the authority field.
  const authority = weakestAuthority(bucket.componentReceipts);
  if (authority) entry.authority = authority;
  // Always recorded once origin is known, so the dataset is self-describing and
  // the dashboard can attribute a day without re-reading receipts. An empty map
  // means the receipts predate origin tagging.
  if (bucket.byOrigin.size > 0) {
    entry.by_origin = Object.fromEntries([...bucket.byOrigin.entries()].sort());
  }
  row.sources[bucket.source] = entry;
  updatedSources += 1;
}

const mergedBeforeExclusions = [...rowsByDate.values()].sort((a, b) =>
  a.date.localeCompare(b.date)
);
for (const row of mergedBeforeExclusions) {
  row.total = Object.values(row.sources).reduce((sum, entry) => sum + entry.tokens, 0);
}
const { rows: merged, removed: excludedSources } =
  applySourceEntryExclusions(mergedBeforeExclusions, exclusions);
assertHistoricalPreservation(beforeRows, merged, {
  excludedSources: [...excludedSources, ...authorityPlan.supersededSources],
  correction
});
// Postcondition, not just a precondition: nothing may leave this run having
// altered a settled entry, whatever route it took through the merge.
assertSettledEntriesIntact(merged, settled, { label: "merged dataset" });
assertDataset(merged, { timezone: TIMEZONE, windowStart: await windowStart(), today: complete.today });
const correctedByDate = new Map(merged.map((row) => [row.date, row]));

if (heldBack.length) {
  const days = [...new Set(heldBack.map((receipt) => receipt.date))].sort();
  console.log(
    `Held back ${heldBack.length} receipt(s) for ${days.join(", ")}: not yet a complete ${completeWeeks ? "Sunday-to-Saturday week" : "day"} in ${TIMEZONE}.`
  );
}

if (settledSplit.dropped.length) {
  const pairs = [...new Set(settledSplit.dropped.map((receipt) => `${receipt.date}/${receipt.source}`))].sort();
  console.log(
    `Dropped ${settledSplit.dropped.length} receipt(s) for settled entries: ${pairs.join(", ")}. ` +
      "Their committed figures are the last complete measurement; see config/settled-source-entries.json."
  );
}

if (dryRun) {
  await acceptDataset({ beforeRows, rows: merged, receipts: receipts, excludedSources, correction, dryRun: true });
  for (const date of [...touchedDates].sort()) {
    const row = correctedByDate.get(date);
    if (!row) {
      console.log(`${date}: row removed because no retained sources remain`);
      continue;
    }
    console.log(`${date}: total ${row.total} across ${Object.keys(row.sources).length} sources (${row.driver})`);
  }
  console.log(`Dry run: would update ${updatedSources} source entries across ${touchedDates.size} days.`);
  console.log(`Dry run: would exclude ${excludedSources.length} corrected source entries.`);
} else {
  await acceptDataset({ beforeRows, rows: merged, receipts, excludedSources, correction });
  console.log(`Merged ${updatedSources} source entries across ${touchedDates.size} days into ${DATA_FILE}.`);
  console.log(`Excluded ${excludedSources.length} corrected source entries.`);
  console.log("Run npm run validate before committing.");
}
