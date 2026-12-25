// Extract exact per-day Codex token usage from local rollout JSONL into
// receipt JSONL under scratch/receipts/. Read-only against every store it reads.
//
// The store is $CODEX_HOME when that is set, otherwise ~/.codex, on every
// platform. Both its sessions/ and archived_sessions/ directories are read, and
// a rollout found in both (moved while this ran) is counted once.
//
// Token definition: non-cached input + output per API response. Codex reports
// cached_input_tokens as a subset of input_tokens, so cached input is
// subtracted rather than counted again, and kept in provenance per invariant 5.
// Reasoning output is already included in output_tokens.
//
// Rollouts can emit the same cumulative token_count snapshot more than once.
// Within each rollout, an adjacent repeated cumulative snapshot is skipped. A
// cumulative total that falls is a counter reset, counted and noted in
// provenance. A copied fork's structurally verified inherited prefix is counted
// through its parent only; referenced forks keep only their local events here.
//
// A remote compaction is an API response too, and on OpenAI models no
// token_count event carries it. Newer rollouts log every response as a
// top-level token_usage_record, so one whose usage no token_count in the same
// rollout reports as last_token_usage is a response this reader would otherwise
// miss. It is counted once, by session, running thread total and usage; one that
// a token_count already carries is left to that event.
//
// Usage:
//   node scripts/extract-codex.js [--sessions DIR (--tag ORIGIN | --local-store)]
//     [--since YYYY-MM-DD] [--dry-run]
//
// --sessions reads one explicit rollout root instead of the default store, for
//   a backup or a store copied from another machine. It must say whose store it
//   is: --tag names an independent store, so its receipts sum alongside this
//   machine's; --local-store acknowledges it is this machine's own store, so a
//   backup of it dedupes against the live one. Without either, a copied store
//   would silently inherit this machine's identity.
//
// Output: scratch/receipts/codex-<origin>.jsonl, overwritten on each run. A
// store that cannot be read or contains malformed evidence leaves the previous
// file untouched.
//
// Codex compresses older rollouts in place to rollout-*.jsonl.zst. Those are
// the same evidence and are read alongside plain .jsonl. A compressed file that
// fails to decompress makes its store unreadable, never empty.
//
// Every store is reported as read, not found, or unreadable. Not found writes
// nothing. Unreadable is unknown, not zero: the run exits 3.

import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { accountAlias, atomicWriteText, machineAlias } from "./lib/openai-integrity.js";
import { RECEIPT_SCHEMA_VERSION, validateReceiptSchema } from "./lib/receipt-schema.js";
import { dayOf, profile, timezone } from "./lib/profile.js";
import { localOrigin } from "./lib/origin.js";

const EXIT_UNKNOWN = 3;

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
};
const explicitSessions = flag("--sessions");
const since = flag("--since");
const tag = flag("--tag");
const localStore = args.includes("--local-store");
const dryRun = args.includes("--dry-run");

if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
  console.error("--since must be YYYY-MM-DD.");
  process.exit(64);
}
if (tag && !/^[a-z0-9][a-z0-9._/-]*$/.test(tag)) {
  console.error("--tag must be lowercase alphanumeric with . _ - / separators; it becomes the origin and the file name.");
  process.exit(64);
}
if (tag && localStore) {
  console.error("Use either --tag for an independent store or --local-store for this machine's own store, not both.");
  process.exit(64);
}
if (explicitSessions && !tag && !localStore) {
  console.error(
    "--sessions needs an explicit store identity: --tag ORIGIN for a store from another machine or profile, " +
      "or --local-store when it is this machine's own store."
  );
  process.exit(64);
}

const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
const roots = explicitSessions
  ? [explicitSessions]
  : [join(codexHome, "sessions"), join(codexHome, "archived_sessions")];

const TIMEZONE = await timezone();
const ORIGIN = await localOrigin(tag);
const receiptMachine = tag ?? (await profile()).machine_alias ?? machineAlias();
const receiptAccount = accountAlias("openai");
const OUTPUT = `scratch/receipts/codex-${ORIGIN.replace(/\//g, "_")}.jsonl`;

const findings = roots.map((dir) => ({ dir, state: "absent", files: 0, error: null }));
const rolloutFiles = [];

const visit = async (dir, finding) => {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" && dir === finding.dir) return;
    finding.state = "unreadable";
    finding.error = error.code ?? String(error);
    return;
  }
  if (dir === finding.dir && finding.state === "absent") finding.state = "read";
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await visit(path, finding);
    else if (entry.isFile() && entry.name.startsWith("rollout-")) {
      if (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst")) rolloutFiles.push({ path, finding });
      // A rollout in a format this reader does not know is evidence it would
      // silently skip, as compressed rollouts once were. Unknown, not empty.
      else {
        finding.state = "unreadable";
        finding.error = `unrecognized rollout format ${extname(entry.name) || "(no extension)"}`;
      }
    }
  }
};
for (const finding of findings) await visit(finding.dir, finding);

// An explicitly named root that does not exist is a mistake, not evidence.
if (explicitSessions && findings[0].state === "absent") {
  console.error(`No Codex rollout directory at ${explicitSessions}.`);
  process.exit(66);
}

// The filename carries the stable thread id, so one copy per name is kept when
// a rollout is caught in both sessions/ and archived_sessions/, or both plain
// and compressed. The plain copy wins: it is the one Codex may still append to.
const rolloutKey = (path) => basename(path).replace(/\.zst$/, "");
const compressed = (path) => path.endsWith(".zst");
const rolloutsByKey = new Map();
for (const file of rolloutFiles.sort((a, b) => a.path.localeCompare(b.path))) {
  const key = rolloutKey(file.path);
  const kept = rolloutsByKey.get(key);
  if (!kept || (compressed(kept.path) && !compressed(file.path))) rolloutsByKey.set(key, file);
}
const uniqueRollouts = [...rolloutsByKey.values()];

const usageSignature = (usage) =>
  [
    usage.input_tokens ?? 0,
    usage.cached_input_tokens ?? 0,
    usage.cache_write_input_tokens ?? 0,
    usage.output_tokens ?? 0,
    usage.reasoning_output_tokens ?? 0,
    usage.total_tokens ?? 0
  ].join(":");

const TOKEN_COMPONENT_FIELDS = [
  ["input_tokens", "input_tokens"],
  ["output_tokens", "output_tokens"],
  ["cached_input_tokens", "cached_input_tokens"],
  ["cache_write_tokens", "cache_write_input_tokens"],
  ["reasoning_tokens", "reasoning_output_tokens"]
];
const addTokenComponents = (day, usage) => {
  for (const [field, usageField] of TOKEN_COMPONENT_FIELDS) {
    if (
      Object.hasOwn(usage, usageField) &&
      Number.isSafeInteger(usage[usageField]) &&
      usage[usageField] >= 0 &&
      !day.unavailableTokenComponents.has(field)
    ) {
      day.tokenComponents[field] = (day.tokenComponents[field] ?? 0) + usage[usageField];
    } else {
      day.unavailableTokenComponents.add(field);
      delete day.tokenComponents[field];
    }
  }
};

// Copied forks reserialize inherited RolloutItems, so their outer line timestamp
// and ordinal can change. Hash the complete persisted item instead of its token
// tuple, and compare it only inside an explicit parent/child lineage.
const signatureOf = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const recordIdentity = (entry) => {
  const { timestamp: _timestamp, ordinal: _ordinal, ...item } = entry;
  const identity = { signature: signatureOf(item) };
  if (item.type === "response_item" && item.payload && typeof item.payload === "object") {
    const { id, ...payloadWithoutId } = item.payload;
    identity.responseItemHasId = typeof id === "string" && id.length > 0;
    identity.withoutResponseItemId = signatureOf({ ...item, payload: payloadWithoutId });
  }
  if (item.type === "event_msg" && item.payload?.type === "thread_settings_applied") {
    identity.threadSettingsOwner = item.payload.thread_id ?? null;
  }
  return identity;
};

const recordsMatch = (child, parent) =>
  child.signature === parent.signature ||
  (
    child.withoutResponseItemId &&
    child.withoutResponseItemId === parent.withoutResponseItemId &&
    child.responseItemHasId !== parent.responseItemHasId
  );

// Supplied counters must be measurements, not coercible values: a string,
// fraction, or negative number would otherwise reach the headline. Missing
// optional components stay unavailable; contradictory subsets fail closed.
const COUNTER_FIELDS = ["input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens", "reasoning_output_tokens", "total_tokens"];
const validCounters = (usage) => {
  if (typeof usage !== "object" || Array.isArray(usage)) return false;
  for (const field of COUNTER_FIELDS) {
    if (Object.hasOwn(usage, field) && (!Number.isSafeInteger(usage[field]) || usage[field] < 0)) return false;
  }
  if (Object.hasOwn(usage, "input_tokens") && Object.hasOwn(usage, "cached_input_tokens") && usage.cached_input_tokens > usage.input_tokens) return false;
  if (Object.hasOwn(usage, "output_tokens") && Object.hasOwn(usage, "reasoning_output_tokens") && usage.reasoning_output_tokens > usage.output_tokens) return false;
  return true;
};

const days = new Map();
let usageEvents = 0;
let duplicateEvents = 0;
let inheritedEvents = 0;
let compactionEvents = 0;
const countedCompactions = new Set();
let counterResets = 0;
let malformedInteriorRecords = 0;
let incompleteFinalRecords = 0;
let missingCopiedForkParents = 0;
let missingReferencedForkParents = 0;
let ambiguousCopiedForkParents = 0;
let ambiguousReferencedForkParents = 0;
let unmatchedCopiedForks = 0;
const rollouts = [];

for (const { path, finding } of uniqueRollouts) {
  let content;
  try {
    content = compressed(path) ? zstdDecompressSync(await readFile(path)).toString("utf8") : await readFile(path, "utf8");
  } catch (error) {
    finding.state = "unreadable";
    finding.error = error.code ?? String(error);
    continue;
  }
  finding.files += 1;
  const records = [];
  const tokenEvents = [];
  const usageRecords = [];
  let metadata = null;
  let metadataRecordIndex = null;
  let currentModel = null;
  const lines = content.split("\n");
  for (const [lineIndex, line] of lines.entries()) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      const incompleteFinal = lineIndex === lines.length - 1 && !content.endsWith("\n");
      if (incompleteFinal) incompleteFinalRecords += 1;
      else malformedInteriorRecords += 1;
      continue;
    }

    const recordIndex = records.length;
    records.push({ ...recordIdentity(entry), ordinal: entry.ordinal });

    if (!metadata && entry.type === "session_meta" && entry.payload?.id) {
      metadata = entry.payload;
      metadataRecordIndex = recordIndex;
    }

    if (entry.type === "turn_context" && entry.payload?.model) {
      currentModel = entry.payload.model;
      continue;
    }

    if (entry.type === "token_usage_record") {
      const recorded = entry.payload?.usage;
      if (!recorded) continue;
      const running = entry.payload.thread_token_usage;
      if (
        !validCounters(recorded) || (running != null && !validCounters(running)) ||
        !entry.timestamp || !Number.isFinite(Date.parse(entry.timestamp))
      ) {
        malformedInteriorRecords += 1;
        continue;
      }
      usageRecords.push({
        recordIndex,
        timestamp: entry.timestamp,
        usage: recorded,
        model: typeof entry.payload.model === "string" && entry.payload.model ? entry.payload.model : currentModel,
        identity: [
          entry.payload.session_id ?? entry.payload.thread_id ?? "",
          running ? usageSignature(running) : "",
          usageSignature(recorded)
        ].join("|")
      });
      continue;
    }

    if (entry.payload?.type !== "token_count" || !entry.timestamp) continue;
    const usage = entry.payload.info?.last_token_usage;
    const cumulative = entry.payload.info?.total_token_usage;
    if (!usage || !cumulative) continue;
    if (!validCounters(usage) || !validCounters(cumulative) || !Number.isFinite(Date.parse(entry.timestamp))) {
      malformedInteriorRecords += 1;
      continue;
    }

    tokenEvents.push({ recordIndex, timestamp: entry.timestamp, usage, cumulative, model: currentModel });
  }

  // Every response a token_count reports is already counted from that event,
  // duplicates and inherited copies included, so those records are set aside
  // against all of this rollout's token_count events, not only the counted ones.
  const reported = new Set(tokenEvents.map((event) => usageSignature(event.usage)));
  rollouts.push({
    records,
    tokenEvents,
    compactions: usageRecords.filter((record) => !reported.has(usageSignature(record.usage))),
    metadata,
    metadataRecordIndex,
    coverageReasons: new Set(),
    copiedPrefixVerified: false
  });
}

const rolloutsByThread = new Map();
for (const rollout of rollouts) {
  const threadId = rollout.metadata?.id;
  if (!threadId) continue;
  const matches = rolloutsByThread.get(threadId) ?? [];
  matches.push(rollout);
  rolloutsByThread.set(threadId, matches);
}

const copiedPrefixEnd = new Map();
for (const rollout of rollouts) {
  const parentId = rollout.metadata?.forked_from_id;
  if (!parentId) continue;
  const referencedFork = Boolean(rollout.metadata.history_base);
  const parents = rolloutsByThread.get(parentId) ?? [];
  if (!parents.length) {
    if (referencedFork) {
      missingReferencedForkParents += 1;
      rollout.coverageReasons.add("referenced_fork_parent_missing");
    } else {
      missingCopiedForkParents += 1;
      rollout.coverageReasons.add("copied_fork_parent_missing");
    }
    continue;
  }

  if (parents.length !== 1) {
    if (referencedFork) {
      ambiguousReferencedForkParents += 1;
      rollout.coverageReasons.add("referenced_fork_parent_ambiguous");
    } else {
      ambiguousCopiedForkParents += 1;
      rollout.coverageReasons.add("copied_fork_parent_ambiguous");
    }
    continue;
  }

  // Referenced forks keep inherited records behind history_base; their local
  // token_count events are new work and must remain additive.
  if (referencedFork) continue;

  const parent = parents[0];
  const childStart = rollout.metadataRecordIndex + 1;
  const parentStart = parent.metadataRecordIndex;
  if (!Number.isInteger(childStart) || !Number.isInteger(parentStart)) {
    unmatchedCopiedForks += 1;
    rollout.coverageReasons.add("copied_fork_prefix_unverified");
    continue;
  }

  let parentLimit = parent.records.length;
  let ordinalBoundaryVerified = false;
  const forkBoundary = rollout.metadata.forked_from_ordinal_exclusive;
  if (Number.isSafeInteger(forkBoundary) && parent.records.some((record) => Number.isSafeInteger(record.ordinal))) {
    const boundaryIndex = parent.records.findIndex(
      (record, index) => index >= parentStart && Number.isSafeInteger(record.ordinal) && record.ordinal >= forkBoundary
    );
    if (boundaryIndex !== -1 && parent.records[boundaryIndex].ordinal === forkBoundary) {
      parentLimit = boundaryIndex;
      ordinalBoundaryVerified = true;
    } else {
      const prefix = parent.records.slice(parentStart);
      if (
        prefix.length > 0 &&
        prefix.every((record) => Number.isSafeInteger(record.ordinal)) &&
        prefix.at(-1).ordinal + 1 === forkBoundary
      ) {
        ordinalBoundaryVerified = true;
      }
    }
  }

  const maximum = Math.min(rollout.records.length - childStart, parentLimit - parentStart);
  let matched = 0;
  while (
    matched < maximum &&
    recordsMatch(rollout.records[childStart + matched], parent.records[parentStart + matched])
  ) {
    matched += 1;
  }

  const childBoundary = rollout.records[childStart + matched];
  const childBoundaryVerified =
    childBoundary?.threadSettingsOwner === rollout.metadata.id;
  const expectedParentRecords = parentLimit - parentStart;
  const completePrefix = matched > 0 && (
    (ordinalBoundaryVerified && matched === expectedParentRecords) ||
    childBoundaryVerified
  );
  if (!completePrefix) {
    unmatchedCopiedForks += 1;
    rollout.coverageReasons.add("copied_fork_prefix_unverified");
    continue;
  }
  copiedPrefixEnd.set(rollout, childStart + matched);
  rollout.copiedPrefixVerified = true;
}

// One counted API response into its day.
const countResponse = async (rollout, { timestamp, usage, model, wasReset, compaction = false }) => {
  const date = await dayOf(timestamp);
  if (since && date < since) return;

  const input = usage.input_tokens ?? 0;
  const cachedInput = usage.cached_input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const day = days.get(date) ?? {
    date,
    tokens: 0,
    calls: 0,
    cachedInput: 0,
    counterResets: 0,
    models: new Set(),
    coverageReasons: new Set(),
    copiedPrefixVerified: false,
    tokenComponents: {},
    unavailableTokenComponents: new Set(),
    compactions: 0
  };
  day.tokens += Math.max(0, input - cachedInput) + output;
  day.cachedInput += cachedInput;
  if (wasReset) day.counterResets += 1;
  if (compaction) day.compactions += 1;
  day.calls += 1;
  if (model) day.models.add(model);
  addTokenComponents(day, usage);
  for (const reason of rollout.coverageReasons) day.coverageReasons.add(reason);
  if (rollout.copiedPrefixVerified) day.copiedPrefixVerified = true;
  days.set(date, day);
};

for (const rollout of rollouts) {
  let lastCumulativeSignature = null;
  let lastCumulativeTotal = null;
  const inheritedEnd = copiedPrefixEnd.get(rollout) ?? -1;
  const inheritedStart = rollout.metadataRecordIndex + 1;
  for (const event of rollout.tokenEvents) {
    const { recordIndex, timestamp, usage, cumulative, model } = event;

    const signature = usageSignature(cumulative);
    if (signature === lastCumulativeSignature) {
      duplicateEvents += 1;
      continue;
    }
    const cumulativeTotal =
      cumulative.total_tokens ?? (cumulative.input_tokens ?? 0) + (cumulative.output_tokens ?? 0);
    const wasReset = lastCumulativeTotal !== null && cumulativeTotal < lastCumulativeTotal;
    lastCumulativeSignature = signature;
    lastCumulativeTotal = cumulativeTotal;
    if (recordIndex >= inheritedStart && recordIndex < inheritedEnd) {
      inheritedEvents += 1;
      continue;
    }
    if (wasReset) counterResets += 1;
    usageEvents += 1;
    await countResponse(rollout, { timestamp, usage, model, wasReset });
  }
  for (const { recordIndex, timestamp, usage, model, identity } of rollout.compactions) {
    if (recordIndex >= inheritedStart && recordIndex < inheritedEnd) {
      inheritedEvents += 1;
      continue;
    }
    // A resumed or forked rollout can repeat the record outside a verified
    // prefix. The same session, running total and usage is the same response.
    if (countedCompactions.has(identity)) {
      duplicateEvents += 1;
      continue;
    }
    countedCompactions.add(identity);
    usageEvents += 1;
    compactionEvents += 1;
    await countResponse(rollout, { timestamp, usage, model, wasReset: false, compaction: true });
  }
}

const receipts = [];
for (const day of [...days.values()].sort((a, b) => a.date.localeCompare(b.date))) {
  // Cached-only activity is a measured zero with real calls, not absence.
  if (day.tokens === 0 && day.calls === 0) continue;
  const cachedInputProvenance = day.unavailableTokenComponents.has("cached_input_tokens")
    ? "cached_input unavailable for some counted events"
    : `cached_input ${day.cachedInput} excluded`;
  const receipt = {
    schema_version: RECEIPT_SCHEMA_VERSION,
    date: day.date,
    timezone: TIMEZONE,
    source: "codex",
    tokens: day.tokens,
    calls: day.calls,
    fidelity: "exact",
    provider: "openai",
    surface: "codex_local",
    account_alias: receiptAccount,
    machine_alias: receiptMachine,
    origin: ORIGIN,
    interval: { start: day.date, end: day.date },
    snapshot_key: `codex:${receiptAccount}:${receiptMachine}:${day.date}`,
    authority: "tool",
    models: [...day.models].sort(),
    provenance:
      `Codex rollout token_count; ${cachedInputProvenance}; adjacent cumulative snapshots deduped` +
      (day.copiedPrefixVerified ? `; lineage-confirmed copied-fork prefixes excluded` : "") +
      (day.coverageReasons.size ? `; unverified fork evidence retained` : "") +
      (day.counterResets ? `; ${day.counterResets} counter resets observed` : "") +
      (day.compactions ? `; ${day.compactions} remote compaction response(s) counted from token_usage_record` : "")
  };
  if (day.coverageReasons.size) {
    receipt.coverage = "incomplete";
    receipt.coverage_reasons = [...day.coverageReasons].sort();
  }
  if (Object.keys(day.tokenComponents).length) {
    receipt.token_components = { schema_version: 1, ...day.tokenComponents };
  }
  const errors = validateReceiptSchema(receipt, `codex ${day.date}`);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(2);
  }
  receipts.push(receipt);
}

const log = dryRun ? console.error : console.log;
log("Stores:");
for (const finding of findings) {
  const state = finding.state === "read"
    ? `read, ${finding.files} rollout file(s)`
    : finding.state === "absent"
      ? "not found"
      : `UNREADABLE (${finding.error})`;
  log(`  codex ${finding.dir}: ${state}`);
}
const summary =
  `${uniqueRollouts.length} rollout file(s), ${usageEvents} usage events, ` +
  `${duplicateEvents} duplicates skipped, ${inheritedEvents} inherited fork events skipped, ` +
  `${counterResets} counter resets, ${compactionEvents} remote compaction response(s) counted`;
if (malformedInteriorRecords) {
  console.error(
    `ERROR: ${malformedInteriorRecords} malformed interior Codex JSONL record(s) made coverage incomplete.`
  );
}
if (incompleteFinalRecords) {
  console.error(
    `ERROR: ${incompleteFinalRecords} incomplete final Codex JSONL record(s) may still be actively appended; ` +
      `retry after the append completes.`
  );
}
if (missingCopiedForkParents) {
  console.error(
    `WARNING: ${missingCopiedForkParents} Codex copied fork(s) referenced a missing parent rollout; ` +
      `surviving child evidence was retained, but may duplicate inherited usage and its original dates are unknown.`
  );
}
if (missingReferencedForkParents) {
  console.error(
    `WARNING: ${missingReferencedForkParents} Codex referenced fork(s) referenced a missing parent rollout; ` +
      `local child evidence was retained, but referenced parent usage remains uncovered.`
  );
}
if (ambiguousCopiedForkParents) {
  console.error(
    `WARNING: ${ambiguousCopiedForkParents} Codex copied fork(s) had multiple candidate parent rollouts; ` +
      `their token evidence was retained.`
  );
}
if (ambiguousReferencedForkParents) {
  console.error(
    `WARNING: ${ambiguousReferencedForkParents} Codex referenced fork(s) had multiple candidate parent rollouts; ` +
      `local child evidence was retained, but parent coverage is ambiguous.`
  );
}
if (unmatchedCopiedForks) {
  console.error(
    `WARNING: ${unmatchedCopiedForks} Codex copied fork(s) had a prefix that could not be verified; ` +
      `their token evidence was retained.`
  );
}

if (findings.some((finding) => finding.state === "unreadable")) {
  log(`codex: not written, because a store could not be read; ${OUTPUT} is unchanged.`);
  console.error("");
  console.error("WARNING: a Codex store exists but could not be read. Its usage is UNKNOWN, not zero.");
  console.error("Run the extractor as the user who owns it, or grant read access, then run it again.");
  process.exit(EXIT_UNKNOWN);
}
if (malformedInteriorRecords || incompleteFinalRecords) {
  log(`codex: not written, because rollout evidence is incomplete; ${OUTPUT} is unchanged.`);
  console.error("");
  console.error("WARNING: Codex coverage is INCOMPLETE, not zero; no receipts were published.");
  const observedCalls = receipts.reduce((sum, receipt) => sum + receipt.calls, 0);
  const observedModels = [...new Set(receipts.flatMap((receipt) => receipt.models))].sort();
  console.error(
    `observed but unpublished: ${observedCalls} complete usage event(s); ` +
      `models: ${observedModels.length ? observedModels.join(", ") : "unavailable"}.`
  );
  process.exit(EXIT_UNKNOWN);
}
if (!receipts.length) {
  log(`codex: no usage found (${summary}); nothing written.`);
  process.exit(0);
}

const jsonl = receipts.map((receipt) => JSON.stringify(receipt)).join("\n") + "\n";
if (dryRun) {
  process.stdout.write(jsonl);
  log(`codex: ${receipts.length} daily receipt(s) (dry run; ${summary}).`);
} else {
  await atomicWriteText(OUTPUT, jsonl);
  log(`codex: wrote ${receipts.length} daily receipt(s) to ${OUTPUT} (${summary}).`);
}
