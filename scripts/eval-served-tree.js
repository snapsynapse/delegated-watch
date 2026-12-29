// Served-tree guard. Everything under docs/ becomes publicly fetchable the
// moment GitHub Pages is enabled, and a private repo does not change that.
//
// While posture is "pre-launch" this asserts that no dataset content has leaked
// into docs/ — derived from the real data rather than a hardcoded list, so it
// catches a stray copy, a mis-pointed build, or a hand-edited file. Going live
// is gated on recording a public_mode, because publishing docs/ publishes
// whatever is in it.
//
// While posture is "live" the eval checks what the recorded public_mode
// promises. For "synthetic" that is: the mode is one of the declared options,
// config/site.json says the dataset is synthetic, the rows inlined in the built
// page equal public/data/daily-burn.json, and every one of them passes the same
// synthetic-data rules the public-candidate verifier applies. It checks the
// committed bytes, never the deployed site.
//
// Usage:
//   node scripts/eval-served-tree.js [--strict]
//
// Exits 1 on any FAIL, or on any WARN under --strict.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validateDataset } from "./lib/dataset-validation.js";
import { recordPaths } from "./lib/record-paths.js";
import { syntheticDatasetProblems } from "./lib/synthetic-check.js";

const SERVED_DIR = "docs";
// Matches the default in scripts/build.js, so an older config without
// build_output is judged against the same path the build actually uses.
const DEFAULT_BUILD_OUTPUT = "docs2B/index.html";
const paths = recordPaths();
const DATA_FILE = paths.dataset;
const GITHUB_FILE = paths.githubSummary;
const CONFIG = "config/site.json";

const strict = process.argv.includes("--strict");
const results = [];
const check = (name, verdict, detail = "") => results.push({ name, verdict, detail });

const config = JSON.parse(await readFile(CONFIG, "utf8"));
const buildOutput = config.build_output ?? DEFAULT_BUILD_OUTPUT;
const BUILD_FILE = buildOutput;

// A directory that cannot be read cannot be cleared. Skipping it silently would
// let this eval report the served tree clean while part of it went unscanned --
// the one failure mode that matters here, since the whole point is proving
// nothing sensitive is about to be published.
const unscannable = [];

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") unscannable.push(`${dir} (${error.code})`);
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

const servedFiles = [];
for await (const file of walk(SERVED_DIR)) servedFiles.push(file);

check("served tree fully scannable", unscannable.length ? "FAIL" : "ok",
  unscannable.length ? `cannot read: ${unscannable.join(", ")} — cannot certify the tree` : "");

check(`${SERVED_DIR}/ exists and has content`, servedFiles.length ? "ok" : "FAIL",
  servedFiles.length ? `${servedFiles.length} files` : "nothing to serve");

// The assistant guide was withdrawn at 0.8.0 because its proof of origin was a
// DNS record on a domain that is not being renewed. Anything under
// /.well-known/ claims an authority this site no longer backs, so a file that
// reappears there fails rather than warns.
const wellKnown = servedFiles.filter((file) => file.startsWith(join(SERVED_DIR, ".well-known")));
check("nothing served under /.well-known/", wellKnown.length ? "FAIL" : "ok",
  wellKnown.length ? `withdrawn tree is back: ${wellKnown.join(", ")}` : "");

// Platform config GitHub Pages needs for branch-folder publishing.
for (const required of ["CNAME", ".nojekyll", "robots.txt"]) {
  const present = servedFiles.some((file) => file === join(SERVED_DIR, required));
  check(`${required} present`, present ? "ok" : "WARN", present ? "" : "Pages/crawler config incomplete");
}

const cname = await readFile(join(SERVED_DIR, "CNAME"), "utf8").catch(() => "");
check("CNAME matches configured domain", cname.trim() === config.domain ? "ok" : "FAIL",
  cname.trim() === config.domain ? "" : `CNAME "${cname.trim()}" vs config "${config.domain}"`);

// Link integrity across the served HTML. The footer routes are hand-maintained
// and the page is the only thing most visitors, and every crawler, actually
// fetches, so a link that resolves to nothing is a defect the dataset evals
// cannot see.
//
// Only real href attributes count. data-href holds a URL the page activates
// later, and a naive /href="/ match treats those as live links and reports
// targets missing that were never meant to exist yet.
const HREF = /(?<![-\w])href\s*=\s*"([^"]*)"/g;
const servedHtml = servedFiles.filter((file) => file.endsWith(".html"));
const linkFindings = [];

for (const file of servedHtml) {
  const html = await readFile(file, "utf8").catch(() => null);
  if (html === null) {
    linkFindings.push(`${file}: unreadable`);
    continue;
  }
  const ids = new Set([...html.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map((match) => match[1]));
  for (const [, href] of html.matchAll(HREF)) {
    if (/^(mailto:|tel:)/i.test(href)) continue;
    if (href === "") {
      linkFindings.push(`${file}: empty href`);
      continue;
    }
    if (href.startsWith("#")) {
      // href="#" is a control that looks like a link and goes nowhere. A raw-HTML
      // reader cannot tell it is inert, whatever the page does at runtime.
      const fragment = href.slice(1);
      if (fragment === "") linkFindings.push(`${file}: placeholder href="#"`);
      else if (!ids.has(fragment)) linkFindings.push(`${file}: #${fragment} matches no id`);
      continue;
    }
    if (/^https?:\/\//i.test(href)) continue;
    if (href.startsWith("//")) {
      linkFindings.push(`${file}: protocol-relative ${href}`);
      continue;
    }
    const withoutQuery = href.split(/[?#]/)[0];
    const target = withoutQuery.startsWith("/")
      ? join(SERVED_DIR, withoutQuery)
      : join(file, "..", withoutQuery);
    const resolved = target.endsWith("/") || withoutQuery === "/" ? join(target, "index.html") : target;
    const exists = servedFiles.includes(resolved) || servedFiles.includes(join(resolved, "index.html"));
    if (!exists) linkFindings.push(`${file}: ${href} resolves to no served file`);
  }
}

check("every served link resolves", linkFindings.length ? "FAIL" : "ok",
  linkFindings.length ? linkFindings.slice(0, 6).join("; ") : `${servedHtml.length} html files`);

// One canonical spelling of the site's own URL. Mixed http/https or www/bare
// forms split crawler and agent attribution between origins that are the same
// site, and the sitemap is what a crawler trusts over the page.
const urlFindings = [];
const domain = config.domain;
for (const file of servedFiles.filter((f) => /\.(html|txt|xml|json|webmanifest)$/.test(f))) {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) continue;
  for (const match of text.matchAll(new RegExp(`(https?://)(www\\.)?${domain.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`, "gi"))) {
    if (match[1].toLowerCase() !== "https://") urlFindings.push(`${file}: ${match[0]} is not https`);
    if (match[2]) urlFindings.push(`${file}: ${match[0]} uses www`);
  }
}

check("own-domain URLs are https and bare", urlFindings.length ? "FAIL" : "ok",
  urlFindings.length ? urlFindings.slice(0, 6).join("; ") : `canonical form https://${domain}`);

const sitemap = await readFile(join(SERVED_DIR, "sitemap.xml"), "utf8").catch(() => "");
const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1].trim());
const strayLocs = locs.filter((loc) => !loc.startsWith(`https://${domain}/`));
check("sitemap lists only canonical-origin URLs", sitemap && !strayLocs.length ? "ok" : sitemap ? "FAIL" : "WARN",
  !sitemap ? "no sitemap.xml" : strayLocs.length ? strayLocs.slice(0, 4).join("; ") : `${locs.length} url(s)`);

// Each sitemap entry must describe a page that agrees with it: the page exists,
// names the same URL as canonical, allows indexing, carries parseable JSON-LD,
// and states the same modified date wherever it states one. A sitemap that
// disagrees with its own pages sends a crawler two answers and it keeps neither.
const today = new Date().toISOString().slice(0, 10);
const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => ({
  loc: (match[1].match(/<loc>([^<]*)<\/loc>/) ?? [])[1]?.trim(),
  lastmod: (match[1].match(/<lastmod>([^<]*)<\/lastmod>/) ?? [])[1]?.trim()
}));
const pageFindings = [];
for (const { loc, lastmod } of entries.filter((entry) => entry.loc?.startsWith(`https://${domain}/`))) {
  const path = new URL(loc).pathname;
  const file = join(SERVED_DIR, path.endsWith("/") ? `${path}index.html` : path);
  const html = await readFile(file, "utf8").catch(() => null);
  if (html === null) {
    pageFindings.push(`${loc}: no served file at ${file}`);
    continue;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastmod ?? "") || lastmod > today) pageFindings.push(`${loc}: lastmod "${lastmod}" is missing, malformed, or in the future`);
  const canonical = (html.match(/<link rel="canonical" href="([^"]*)"/) ?? [])[1];
  if (canonical !== loc) pageFindings.push(`${loc}: canonical is ${canonical ?? "absent"}`);
  if (/<meta name="robots" content="[^"]*noindex/i.test(html)) pageFindings.push(`${loc}: listed in the sitemap but noindex`);
  const modifiedTime = (html.match(/<meta property="article:modified_time" content="([^"]*)"/) ?? [])[1];
  if (modifiedTime && modifiedTime.slice(0, 10) !== lastmod) pageFindings.push(`${loc}: article:modified_time ${modifiedTime} vs lastmod ${lastmod}`);
  for (const [, block] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data;
    try {
      data = JSON.parse(block);
    } catch {
      pageFindings.push(`${loc}: a JSON-LD block does not parse`);
      continue;
    }
    for (const node of [data, ...(data["@graph"] ?? [])]) {
      if (node.dateModified && String(node.dateModified).slice(0, 10) !== lastmod) {
        pageFindings.push(`${loc}: ${node["@type"]} dateModified ${node.dateModified} vs lastmod ${lastmod}`);
      }
    }
  }
}
check("sitemap pages agree with the sitemap", !sitemap ? "WARN" : pageFindings.length ? "FAIL" : "ok",
  !sitemap ? "no sitemap.xml" : pageFindings.length ? pageFindings.slice(0, 6).join("; ") : `${entries.length} page(s): canonical, indexable, JSON-LD, dates`);

// The error page must stay out of the index and out of the sitemap, or a
// crawler that samples it records a soft 404 against the site.
const notFound = await readFile(join(SERVED_DIR, "404.html"), "utf8").catch(() => null);
const notFoundFindings = [];
if (notFound !== null && !/<meta name="robots" content="[^"]*noindex/i.test(notFound)) notFoundFindings.push("404.html is not noindex");
if (locs.some((loc) => loc.endsWith("/404.html"))) notFoundFindings.push("404.html is listed in the sitemap");
check("error page stays out of the index", notFound === null ? "WARN" : notFoundFindings.length ? "FAIL" : "ok",
  notFound === null ? "no 404.html" : notFoundFindings.join("; "));

// Distinctive strings drawn from the real dataset. If any appears in the served
// tree while pre-launch, data has leaked.
const rows = JSON.parse(await readFile(DATA_FILE, "utf8"));
const sources = [...new Set(rows.flatMap((row) => Object.keys(row.sources)))];
const sampledDates = rows.filter((_, index) => index % Math.ceil(rows.length / 12) === 0).map((row) => row.date);
const largestTotals = [...rows].sort((a, b) => b.total - a.total).slice(0, 5).map((row) => String(row.total));
const github = await readFile(GITHUB_FILE, "utf8").catch(() => null);
const username = github ? JSON.parse(github).username : null;

const needles = [
  ...sources,
  ...sampledDates,
  ...largestTotals,
  "__DAILY_BURN__",
  "__GITHUB_SUMMARY__",
  "daily-burn.json",
  ...(username ? [username] : [])
];

// A person's own record never belongs in the served tree, whatever the site's
// posture. The demo legitimately serves source ids, dates, and the inline data
// marker, so the needles here are ones only a real record carries: its largest
// daily totals and its GitHub username.
if (paths.mode === "record") {
  const recordNeedles = [...largestTotals.filter((total) => total.length >= 5), ...(username ? [username] : [])];
  const recordLeaks = [];
  for (const file of servedFiles) {
    const content = await readFile(file, "utf8").catch(() => "");
    for (const needle of recordNeedles) {
      if (content.includes(needle)) recordLeaks.push(`${file} contains "${needle}"`);
    }
  }
  check("no record content in served tree", recordLeaks.length ? "FAIL" : "ok",
    recordLeaks.length ? recordLeaks.slice(0, 6).join("; ") : `${recordNeedles.length} record values checked`);
}

if (config.posture === "pre-launch") {
  const leaks = [];
  for (const file of servedFiles) {
    const content = await readFile(file, "utf8").catch(() => "");
    if (!content) continue;
    for (const needle of needles) {
      if (content.includes(needle)) leaks.push(`${file} contains "${needle}"`);
    }
  }
  check("no dataset content in served tree", leaks.length ? "FAIL" : "ok",
    leaks.slice(0, 6).join("; "));

  // The configured build output must not target the served tree while staging.
  // Reading the resolved path from config/site.json (rather than pattern-matching
  // scripts/build.js's source) means this stays correct however the build script
  // is written, as long as it honors the same config key.
  const targetsServed = buildOutput === SERVED_DIR || buildOutput.startsWith(`${SERVED_DIR}/`);
  check("build does not write into served tree", targetsServed ? "FAIL" : "ok",
    targetsServed ? `config/site.json build_output "${buildOutput}" is under ${SERVED_DIR}/; it would clobber the placeholder` : "");

  const built = await readFile(BUILD_FILE, "utf8").catch(() => null);
  check("built dashboard staged outside served tree", built ? "ok" : "WARN",
    built ? "" : `${BUILD_FILE} absent; run npm run build`);

  // A placeholder that gets crawled and indexed becomes the canonical page.
  const robots = await readFile(join(SERVED_DIR, "robots.txt"), "utf8").catch(() => "");
  check("placeholder is not open to crawlers", /Disallow:\s*\/\s*$/m.test(robots) ? "ok" : "WARN",
    /Disallow:\s*\/\s*$/m.test(robots) ? "" : "robots.txt does not disallow while pre-launch");
} else if (config.posture === "live") {
  const modeOptions = Array.isArray(config.public_mode_options) ? config.public_mode_options : [];
  const mode = config.public_mode;
  const modeKnown = typeof mode === "string" && modeOptions.includes(mode);
  check("public mode recorded before going live", modeKnown ? "ok" : "FAIL",
    !mode ? "set public_mode in config/site.json first"
      : modeKnown ? mode
        : `"${mode}" is not one of public_mode_options (${modeOptions.join(", ") || "none declared"})`);

  if (mode === "synthetic") {
    check("site declares a synthetic dataset", config.dataset === "synthetic" ? "ok" : "FAIL",
      config.dataset === "synthetic" ? "" : `public_mode is synthetic but dataset is ${JSON.stringify(config.dataset)}`);

    // The page is what is published, so its inlined rows are what must be
    // synthetic. The tracked synthetic dataset is compared too, so a
    // hand-edited or stale page cannot pass on the strength of a clean data
    // file. That dataset is the one the inventory names, not recordPaths():
    // with a local record configured, the served demo still carries the
    // synthetic rows, and the record must never be what it is compared to.
    let inventoryProblem = null;
    const inventory = await readFile("config/public-candidate.json", "utf8").then(JSON.parse).catch((error) => {
      inventoryProblem = `config/public-candidate.json unreadable (${error.code ?? error.name})`;
      return null;
    });
    const syntheticPath = inventory?.synthetic_dataset?.path;
    let syntheticRows = null;
    if (inventory && typeof syntheticPath !== "string") inventoryProblem = "config/public-candidate.json names no synthetic_dataset.path";
    if (!inventoryProblem) {
      syntheticRows = await readFile(syntheticPath, "utf8").then(JSON.parse).catch((error) => {
        inventoryProblem = `${syntheticPath} unreadable (${error.code ?? error.name})`;
        return null;
      });
    }
    const page = await readFile(BUILD_FILE, "utf8").catch(() => null);
    const marker = "window.__DAILY_BURN__ = ";
    const inlineLine = page?.split("\n").find((line) => line.startsWith(marker));
    let inline = null;
    let inlineProblem = null;
    if (page === null) inlineProblem = `${BUILD_FILE} is absent; run npm run build`;
    else if (!inlineLine) inlineProblem = `${BUILD_FILE} carries no inlined dataset`;
    else {
      try {
        inline = JSON.parse(inlineLine.slice(marker.length).replace(/;\s*$/, ""));
      } catch (error) {
        inlineProblem = `${BUILD_FILE} inlined dataset does not parse (${error.name})`;
      }
    }
    const matches = inline !== null && syntheticRows !== null && isDeepStrictEqual(inline, syntheticRows);
    check("served page data matches the tracked dataset", matches ? "ok" : "FAIL",
      inlineProblem ?? inventoryProblem ?? (matches ? `${syntheticRows.length} rows`
        : `${BUILD_FILE} rows differ from ${syntheticPath}; rebuild with npm run build`));

    let syntheticProblems = [inlineProblem ?? inventoryProblem ?? ""].filter(Boolean);
    if (inline !== null && inventory) {
      syntheticProblems = [
        ...syntheticDatasetProblems(inline, inventory, BUILD_FILE).problems,
        ...validateDataset(inline, { allowSample: false, requireReviewed: false })
      ];
    }
    check("served page data is synthetic", syntheticProblems.length ? "FAIL" : "ok",
      syntheticProblems.length
        ? `${syntheticProblems.length} problems: ${syntheticProblems.slice(0, 4).join("; ")}`
        : `${inline.length} rows: reserved identities, synthetic evidence, synthetic date range, strict shape`);
  } else if (modeKnown) {
    // Each other mode publishes a real record in some form, and this eval has
    // no rule yet for what that form must look like. Saying so is the honest
    // result; recording a pass would claim a check that never ran.
    check("served data checked against its public mode", "n/a",
      `not evaluated: no served-content rule for public_mode "${mode}"`);
  }
} else {
  check("posture recognised", "FAIL", `unknown posture "${config.posture}"`);
}

const width = Math.max(...results.map((result) => result.name.length));
for (const { name, verdict, detail } of results) {
  console.log(`${verdict.padEnd(5)} ${name.padEnd(width)}${detail ? "  " + detail : ""}`);
}

const failed = results.filter((result) => result.verdict === "FAIL");
const warned = results.filter((result) => result.verdict === "WARN");
const notEvaluated = results.filter((result) => result.verdict === "n/a");
console.log(`\nposture "${config.posture}", ${servedFiles.length} served files: ` +
  `${results.length - failed.length - warned.length - notEvaluated.length} ok, ${warned.length} warn, ${failed.length} fail` +
  `${notEvaluated.length ? `, ${notEvaluated.length} not evaluated` : ""}.`);

if (failed.length || (strict && warned.length)) process.exit(1);
