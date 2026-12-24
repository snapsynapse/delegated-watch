// Where the record lives: the shipped synthetic demo, or a person's own.
//
// The repository ships a synthetic demonstration record in tracked files:
// public/data/ for the dataset and config/ for its intervals, built into the
// served page at docs/demo/. A person's own record must never land in any of
// those, because committing and pushing a clone would publish it.
//
// config/record.json switches every script to a person's own record. It is
// git-ignored and names a git-ignored directory, record/ by default, which
// then holds the dataset, evidence manifest, CSV exports, observed intervals,
// known activity, and the built dashboard at record/index.html. Without the
// file, every script works on the demo exactly as before. `npm run refresh`
// creates it on first use.
//
// Paths are relative to the working directory, like the receipt inboxes,
// because every command runs from the repository root.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

export const RECORD_CONFIG = "config/record.json";
export const DEFAULT_RECORD_DIR = "record";

const DEMO = {
  mode: "demo",
  dataset: "public/data/daily-burn.json",
  manifest: "public/data/evidence-manifest.json",
  githubSummary: "public/data/github-summary.json",
  csvDaily: "public/data/daily-burn.csv",
  csvDetail: "public/data/daily-burn-detail.csv",
  intervals: "config/observed-intervals.json",
  knownActivity: "config/known-activity.json",
  // The demo's page goes where config/site.json says.
  dashboard: null
};

// The files a record holds, by role. assertRecordDir asks git about each one.
const recordFiles = (dir) => ({
  dataset: `${dir}/daily-burn.json`,
  manifest: `${dir}/evidence-manifest.json`,
  githubSummary: `${dir}/github-summary.json`,
  csvDaily: `${dir}/daily-burn.csv`,
  csvDetail: `${dir}/daily-burn-detail.csv`,
  intervals: `${dir}/observed-intervals.json`,
  knownActivity: `${dir}/known-activity.json`,
  dashboard: `${dir}/index.html`
});

const TRACKED_DIRS = ["docs", "public", "config", "scripts", "src", "tests", "fixtures", "candidate"];

// The path a write to `path` would really land on: symlinks resolved and, on a
// case-insensitive filesystem, the case the directory has on disk. Parts that
// do not exist yet are kept as given.
const landingPath = (path) => {
  const missing = [];
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      return join(realpathSync.native(current), ...missing);
    } catch (error) {
      if (error.code !== "ENOENT" || dirname(current) === current) throw error;
      // A dangling symlink also reads as ENOENT, but a write would follow it.
      if (lstatSync(current, { throwIfNoEntry: false })) {
        throw new Error(`${current} is a symlink to a missing target`);
      }
      missing.unshift(basename(current));
    }
  }
};

export const insideGit = (root) => {
  for (let current = root; ; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) return true;
    if (dirname(current) === current) return false;
  }
};

// Git's own answer for every record file, so any ignore rule counts and a file
// that is already tracked does not. Anything but "all ignored" is a refusal,
// including git being missing or failing: unknown is not safe.
const ignoredByGit = (root, dir) => {
  const files = Object.values(recordFiles(dir));
  const result = spawnSync("git", ["check-ignore", "--", ...files], { cwd: root, encoding: "utf8" });
  return result.status === 0 && result.stdout.split("\n").filter(Boolean).length === files.length;
};

// A record directory must stay out of every tracked or served location, judged
// by where its files would land rather than by how the name is spelled. Inside
// a git checkout git must also ignore it, because an unignored record is one
// `git add` away from being published.
export function assertRecordDir(dir) {
  const refuse = (reason) => {
    throw new Error(`${RECORD_CONFIG}: dir ${JSON.stringify(dir)} ${reason}`);
  };
  const clean = normalize(String(dir ?? "")).replace(/\/+$/, "");
  if (!clean || clean === "." || isAbsolute(clean) || clean === ".." || clean.startsWith("../")) {
    refuse("must be a relative directory inside the repository");
  }
  const root = realpathSync.native(".");
  let landing;
  try {
    landing = relative(root, landingPath(clean));
  } catch (error) {
    refuse(`could not be resolved: ${error.message}`);
  }
  if (!landing || isAbsolute(landing) || landing === ".." || landing.startsWith(`..${sep}`)) {
    refuse("must be a relative directory inside the repository, and it resolves elsewhere");
  }
  for (const path of [clean, landing]) {
    const top = path.split(/[\\/]/)[0].toLowerCase();
    if (TRACKED_DIRS.includes(top)) refuse(`is inside ${top}/, which is tracked or served`);
  }
  if (insideGit(root) && !ignoredByGit(root, landing)) {
    refuse(`is not ignored by git, so committing could publish the record. Use "${DEFAULT_RECORD_DIR}", or add the directory to .gitignore or .git/info/exclude`);
  }
  return clean;
}

// Reads config/record.json once per process. Absent means the demo; present
// but unreadable or malformed is an error, never a silent fall back to the demo.
let cached;
export function recordPaths() {
  if (cached) return cached;
  let config;
  try {
    config = JSON.parse(readFileSync(RECORD_CONFIG, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return (cached = DEMO);
    throw new Error(`${RECORD_CONFIG} exists but could not be read: ${error.message}`);
  }
  const dir = assertRecordDir(config?.dir ?? DEFAULT_RECORD_DIR);
  return (cached = {
    mode: "record",
    dir,
    ...recordFiles(dir)
  });
}

// A person's record need not declare observed intervals or known activity yet.
// In record mode a missing file reads as the empty declaration; in the demo,
// where both ship, a missing file is still an error.
export async function readRecordJson(path, empty) {
  const { readFile } = await import("node:fs/promises");
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && recordPaths().mode === "record") return empty;
    throw error;
  }
}
export const emptyIntervals = (timezone) => ({ timezone, sources: {} });
export const EMPTY_KNOWN_ACTIVITY = { schema_version: 1, surfaces: [] };
