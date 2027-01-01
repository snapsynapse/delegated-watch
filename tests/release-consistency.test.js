// Claims that every release repeats in several files, held to each other.
//
// Each test here exists because the claim it checks went wrong once with every
// other check passing: a README that named a version package.json did not
// carry, a status badge a 0.x release is not allowed, a pointer to a heading
// that did not exist. None of these is a defect in the code, so nothing that
// exercises the code can find them.
import assert from "node:assert/strict";
import test from "node:test";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const read = (path) => readFile(join(repo, path), "utf8");
const json = async (path) => JSON.parse(await read(path));

const pkg = await json("package.json");
const major = Number(pkg.version.split(".")[0]);

test("every version site names the same version", async () => {
  const lock = await json("package-lock.json");
  const site = await json("config/site.json");
  const changelog = await read("CHANGELOG.md");
  const readme = await read("README.md");

  assert.equal(lock.version, pkg.version, "package-lock.json version");
  assert.equal(lock.packages[""].version, pkg.version, "package-lock.json root package version");
  assert.equal(site.landing.version, pkg.version, "config/site.json landing.version");

  // The first dated section is the release the tree carries. [Unreleased] sits
  // above it and may be empty.
  const released = changelog.match(/^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})$/m);
  assert.ok(released, "CHANGELOG.md has no dated release section");
  assert.equal(released[1], pkg.version, "latest dated CHANGELOG.md section");

  const status = readme.match(/^## Status\n(.+)$/m)?.[1] ?? "";
  assert.ok(status.startsWith(`${pkg.version},`) || status.startsWith(`${pkg.version}.`),
    `the README Status paragraph must open with ${pkg.version}: ${status.slice(0, 60)}`);

  // One date for the release: the page's modified date, the sitemap's lastmod
  // (built from it), the changelog heading, and the llms.txt Updated line.
  assert.equal(site.landing.date_modified, released[2], "config/site.json date_modified vs the CHANGELOG.md date");
  const updated = (await read("docs/llms.txt")).match(/^Updated: (\d{4}-\d{2}-\d{2})$/m)?.[1];
  assert.equal(updated, released[2], "docs/llms.txt Updated line vs the CHANGELOG.md date");
});

// repostatus.org words. A 0.x release is pre-stable, so it may not carry a
// status that says the project reached a stable, usable state; INTENT.md
// records that rule on 2026-12-18.
const PRE_STABLE = ["concept", "wip", "suspended", "abandoned"];
const STABLE = ["active", "inactive", "unsupported", "moved"];

test("the status badge and INTENT.md agree, and the status suits the version", async () => {
  const readme = await read("README.md");
  const intent = await read("INTENT.md");
  const badge = readme.match(/repostatus\.org\/badges\/latest\/([a-z]+)\.svg\)\]\(https:\/\/repostatus\.org\/#([a-z]+)\)/);
  assert.ok(badge, "README.md has no repostatus.org badge");
  assert.equal(badge[1], badge[2], "the badge image and its link name different statuses");
  const declared = intent.match(/^Project status: ([A-Za-z]+) \(repostatus\.org\)/m)?.[1]?.toLowerCase();
  assert.ok(declared, "INTENT.md has no Project status line");
  assert.equal(declared, badge[1], "README.md badge vs INTENT.md Project status line");

  const allowed = major >= 1 ? STABLE : PRE_STABLE;
  assert.ok(allowed.includes(declared),
    `${pkg.version} is ${major >= 1 ? "a stable" : "a pre-stable"} release, so the status must be one of ${allowed.join(", ")}; found ${declared}`);
});

// 0.8.0 was the candidate for 1.0.0, and four documents said so in the future
// tense. This is the list of what had to change with the version, kept where a
// half-finished bump fails instead of in a note someone has to remember.
test("the documents speak of the 1.0.0 freeze in the tense the version allows", async () => {
  const contract = await read("DATA_CONTRACT.md");
  const candidateWording = [
    ["README.md", /release candidate/],
    ["src/landing.html", /release candidate/],
    ["docs/llms.txt", /release candidate/],
    ["DATA_CONTRACT.md", /release candidate/]
  ];
  if (major >= 1) {
    assert.match(contract, /^This contract is frozen at 1\.0\.0\./m, "at 1.0.0 the contract is frozen, not about to freeze");
    for (const [path, pattern] of candidateWording) {
      assert.doesNotMatch(await read(path), pattern, `${path} still calls this release a candidate`);
    }
    assert.match(await read("scripts/build-landing.js"), /creativeWorkStatus/, "the home page's structured data must carry the status at 1.0.0");
  } else {
    assert.match(contract, /^This contract freezes at 1\.0\.0\./m, "before 1.0.0 the contract is not yet frozen");
    assert.doesNotMatch(contract, /contract is frozen at/, "before 1.0.0 the contract may not claim to be frozen");
  }
});

// ----- internal references ------------------------------------------------

const DOCS = [
  ...(await readdir(repo)).filter((name) => name.endsWith(".md")),
  ...(await readdir(join(repo, "guides"))).filter((name) => name.endsWith(".md")).map((name) => join("guides", name))
].sort();

const withoutCode = (text) => text.replace(/^```[\s\S]*?^```$/gm, "");
// GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens.
const slug = (heading) =>
  heading.trim().toLowerCase().replace(/`/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const headings = (text) =>
  [...text.replace(/^```[\s\S]*?^```$/gm, "").matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((match) => match[1]);
const exists = (path) => access(path).then(() => true, () => false);

test("every relative link in the shipped markdown reaches a file and a heading", async () => {
  const broken = [];
  for (const doc of DOCS) {
    const text = withoutCode(await read(doc));
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const [path, anchor] = target.split("#");
      const file = path ? join(dirname(doc), path) : doc;
      if (!(await exists(join(repo, file)))) {
        broken.push(`${doc}: ${target} reaches no file`);
        continue;
      }
      if (anchor && file.endsWith(".md")) {
        const slugs = headings(await read(file)).map(slug);
        if (!slugs.includes(anchor)) broken.push(`${doc}: ${target} names no heading in ${file}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test("every quoted section pointer names a heading that exists", async () => {
  // Two shapes are used in these documents: `FILE.md`, "Heading" for another
  // file, and under "Heading" for the same one. A dated changelog entry
  // describes the tree as it was, so history is not held to today's headings.
  const broken = [];
  for (const doc of DOCS) {
    if (doc === "CHANGELOG.md") continue;
    let text = (await read(doc)).replace(/^```[\s\S]*?^```$/gm, "");
    if (doc === "INTENT.md") text = text.split("## Changelog")[0];
    const own = headings(await read(doc));
    for (const [, heading] of text.matchAll(/\bunder "([^"]+)"/g)) {
      if (!own.includes(heading)) broken.push(`${doc}: under "${heading}" names no heading in ${doc}`);
    }
    for (const [, file, heading] of text.matchAll(/`([\w./-]+\.md)`, "([^"]+)"/g)) {
      const path = (await exists(join(repo, dirname(doc), file))) ? join(dirname(doc), file) : file;
      if (!(await exists(join(repo, path)))) {
        broken.push(`${doc}: \`${file}\` does not exist`);
        continue;
      }
      if (!headings(await read(path)).includes(heading)) broken.push(`${doc}: \`${file}\`, "${heading}" names no heading`);
    }
  }
  assert.deepEqual(broken, []);
});

// The project's domain is not being renewed, and whoever registers it next
// controls what it serves. A reader of the repository must never be sent there
// for something to run or to trust, so the documents a reader follows carry no
// link to it at all. The release checklist is the exception: it verifies the
// site while the project still owns it.
test("no document a reader follows links to the project's domain", async () => {
  const site = await json("config/site.json");
  // Plain substrings, not a pattern built from the domain: a name spliced into
  // a regular expression has to be escaped completely or it matches more, or
  // less, than it says.
  const domain = site.domain.toLowerCase();
  const forms = ["https://", "http://"].flatMap((scheme) => [`${scheme}${domain}`, `${scheme}www.${domain}`]);
  const followed = DOCS.filter((doc) => !["CHANGELOG.md", "RELEASE_CHECKLIST.md", "INTENT.md"].includes(doc));
  const linking = [];
  for (const doc of followed) {
    const text = (await read(doc)).toLowerCase();
    if (forms.some((form) => text.includes(form))) linking.push(doc);
  }
  assert.deepEqual(linking, []);
});
