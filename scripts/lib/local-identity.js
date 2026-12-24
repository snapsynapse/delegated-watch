// The generated labels for this checkout's (machine, profile) store, used when
// config/profile.json names none.
//
// They are random. Nothing about the host, the user, or the device is read
// into them, so a receipt or a record that is shared does not say whose
// machine it came from. A random label cannot be derived twice, so the first
// run writes it to config/identity.json, which git ignores, and every later
// run reads it back.
//
// Before 0.6.3 the origin was the hostname and username, and the machine alias
// a hash of the hostname. Receipts already written that way key their
// snapshots on those labels, so replacing them would make one store look like
// two and count its days twice. Where this checkout's own evidence holds the
// old label, it is kept, recorded as "kept-host-derived", and said out loud.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const IDENTITY_CONFIG = "config/identity.json";
// Several checkouts on one machine can share one identity through this path.
const identityPath = () =>
  process.env.TOKEN_DASHBOARD_IDENTITY_FILE || join(REPO_ROOT, IDENTITY_CONFIG);

const ORIGIN = /^[a-z0-9][a-z0-9._/-]*$/;
const ALIAS = /^[a-z0-9][a-z0-9._-]*$/;
const BASES = ["random", "kept-host-derived"];

export const slug = (value) =>
  String(value)
    .normalize("NFKD")
    .replace(/[‘’'']/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// What releases before 0.6.3 derived. Compared against, never assigned to a
// store that does not already use it.
export const hostDerivedIdentity = () => ({
  origin: `${slug(hostname().replace(/\.local$/i, ""))}/${slug(userInfo().username)}`,
  machine_alias: `machine-${createHash("sha256").update(hostname()).digest("hex").slice(0, 10)}`
});

const readIfPresent = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

const jsonlIn = (dir) => {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
};

// Every place this checkout keeps evidence. An unreadable file is an error: it
// might hold the old label, and guessing it does not would split the store.
const evidenceTexts = function* () {
  const recordConfig = readIfPresent(join(REPO_ROOT, "config/record.json"));
  const dirs = ["public/data"];
  if (recordConfig !== null) dirs.push(JSON.parse(recordConfig)?.dir ?? "record");
  const files = [
    ...["scratch/receipts", "receipts"].flatMap((dir) => jsonlIn(join(REPO_ROOT, dir))),
    ...dirs.flatMap((dir) => ["evidence-manifest.json", "daily-burn.json"].map((name) => resolve(REPO_ROOT, dir, name)))
  ];
  for (const file of files) {
    const text = readIfPresent(file);
    if (text !== null) yield text;
  }
};

const create = () => {
  const old = hostDerivedIdentity();
  const inUse = { origin: false, machine_alias: false };
  for (const text of evidenceTexts()) {
    // Both labels are slugs, so their JSON text is the label in quotes, as a
    // value on a receipt or as a by_origin key.
    for (const field of Object.keys(inUse)) inUse[field] ||= text.includes(`"${old[field]}"`);
  }
  const machine = `machine-${randomBytes(5).toString("hex")}`;
  const fresh = { origin: `${machine}/profile-${randomBytes(3).toString("hex")}`, machine_alias: machine };
  const pick = (field) => (inUse[field] ? old[field] : fresh[field]);
  const basis = (field) => (inUse[field] ? "kept-host-derived" : "random");
  return {
    schema_version: 1,
    origin: pick("origin"),
    origin_basis: basis("origin"),
    machine_alias: pick("machine_alias"),
    machine_alias_basis: basis("machine_alias")
  };
};

const parse = (text, path) => {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; restore it rather than deleting it, or this store will look like a new one`);
  }
  if (
    value?.schema_version !== 1 ||
    typeof value.origin !== "string" || !ORIGIN.test(value.origin) ||
    typeof value.machine_alias !== "string" || !ALIAS.test(value.machine_alias) ||
    !BASES.includes(value.origin_basis) || !BASES.includes(value.machine_alias_basis)
  ) {
    throw new Error(`${path} is not a valid identity file`);
  }
  return value;
};

// The identity on disk, or null before the first run. Never creates one.
export const readLocalIdentity = () => {
  const path = identityPath();
  const text = readIfPresent(path);
  return text === null ? null : parse(text, path);
};

let cached = null;
export function localIdentity() {
  if (cached) return cached;
  const existing = readLocalIdentity();
  if (existing) return (cached = existing);
  const path = identityPath();
  const identity = create();
  mkdirSync(dirname(path), { recursive: true });
  // Written whole, then linked into place: link fails if another process got
  // there first, and then that identity is the one to use.
  const temporary = join(dirname(path), `.identity.${process.pid}.${randomUUID()}.tmp`);
  try {
    // write-ok: created 0600, and synchronous because labels are read synchronously.
    writeFileSync(temporary, `${JSON.stringify(identity, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    try {
      linkSync(temporary, path);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return (cached = readLocalIdentity());
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  if ([identity.origin_basis, identity.machine_alias_basis].includes("kept-host-derived")) {
    console.error(
      "Identity: existing evidence in this checkout is labelled with a name derived from this machine's hostname. " +
        "It is kept so the store is not counted twice. See PRIVACY.md, \"Origins and aliases are labels\", before sharing the record."
    );
  }
  return (cached = identity);
}
