// Read-only gate covering every retained receipt source and all daily labels.
import { execFileSync } from "node:child_process";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { privateTextFindings, receiptPrivacyFindings } from "./lib/receipt-privacy.js";
import { hostDerivedIdentity, readLocalIdentity } from "./lib/local-identity.js";
import { MISSED_SUFFIX, summarizeMissed } from "./lib/missed-capture.js";
import { profile } from "./lib/profile.js";
import { insideGit, recordPaths } from "./lib/record-paths.js";

let failures = 0;
let count = 0;
let markers = 0;
const fail = (where, rules) => {
  failures += rules.length;
  for (const rule of rules) console.error(`${where}: ${rule}`);
};
// A label that names this machine, unless someone chose or kept it on purpose:
// configured in config/profile.json, or kept in config/identity.json because
// the evidence already used it. Kept labels are counted and reported.
const hostDerived = hostDerivedIdentity();
const identity = readLocalIdentity();
const configured = await profile();
let kept = 0;
const labelFindings = (field, value) => {
  if (value !== hostDerived[field] || configured[field] === value) return [];
  if (identity?.[field] === value) {
    kept += 1;
    return [];
  }
  return [`${field}: derived from this machine's hostname`];
};
// NUL separators preserve filenames without interpreting them as lines.
// Outside a git checkout nothing can be tracked, so there is nothing to list;
// inside one, a git that cannot answer is an error rather than a pass.
const tracked = insideGit(process.cwd())
  ? execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean)
  : [];
const protectedCount = tracked.filter((file) => /^(raw|scratch|receipts|handoffs)\//.test(file)).length;
if (protectedCount) fail("Git inventory", [`${protectedCount} protected source/scratch paths are tracked`]);
const rows = JSON.parse(await readFile(recordPaths().dataset, "utf8"));
for (const [index, row] of rows.entries()) {
  const rules = privateTextFindings(row.evidence);
  if (typeof row.evidence === "string" && row.evidence.length > 180) rules.push("evidence exceeds 180 characters");
  for (const entry of Object.values(row.sources ?? {})) {
    // Field positions only: the origin itself is never printed.
    for (const origin of Object.keys(entry?.by_origin ?? {})) {
      rules.push(...privateTextFindings(origin).map((rule) => `by_origin: ${rule}`), ...labelFindings("origin", origin));
    }
  }
  fail(`daily row ${index + 1}`, rules);
}
for (const dir of ["scratch/receipts", "receipts"]) {
  let names;
  try {
    const metadata = await lstat(dir);
    if (!metadata.isDirectory()) throw new Error("receipt directory must be a real directory");
    names = await readdir(dir);
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw new Error("Receipt directory could not be inspected", { cause: error.code });
  }
  const readRegular = async (file) => {
    const metadata = await lstat(file);
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error("Receipt input must be a regular file");
    return readFile(file, "utf8");
  };
  // A marker may hold a day, a provider, and a listed reason, and nothing else.
  for (const name of names.filter((value) => value.endsWith(MISSED_SUFFIX)).sort()) {
    const { total, unreadable } = summarizeMissed(await readRegular(join(dir, name)));
    markers += total;
    if (unreadable) fail("missed-capture markers", [`${unreadable} line(s) hold something other than a marker`]);
  }
  for (const name of names.filter((value) => value.endsWith(".jsonl")).sort()) {
    const file = join(dir, name);
    const lines = (await readRegular(file)).split("\n").filter((line) => line.trim());
    // Enough to find the line. The name is printed only when it is plainly one a
    // script chose, because a file someone else named could say anything.
    const label = /^[a-z0-9-]{1,64}\.jsonl$/.test(name) ? `${file} ` : "";
    for (const [index, line] of lines.entries()) {
      count += 1;
      let receipt;
      try { receipt = JSON.parse(line); }
      catch { // honesty-ok: malformed input is counted and causes gate failure without printing content.
        fail(`${label}receipt ${index + 1}`, ["malformed JSON; privacy unknown"]);
        continue;
      }
      fail(`${label}receipt ${index + 1}`, [
        ...receiptPrivacyFindings(receipt),
        ...labelFindings("origin", receipt?.origin),
        ...labelFindings("machine_alias", receipt?.machine_alias)
      ]);
    }
  }
}
console.log(`Receipt privacy: ${rows.length} daily labels, ${count} receipts, ${failures} findings. Pattern checks do not certify semantic anonymity.`);
if (markers) console.log(`${markers} missed-capture marker(s) checked.`);
if (kept) console.log(`${kept} label(s) derived from this machine's hostname are kept for continuity; see PRIVACY.md before sharing this record.`);
if (failures) process.exitCode = 1;
