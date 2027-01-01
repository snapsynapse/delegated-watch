// The policy on each generated page: only the scripts the build wrote can run,
// and the page can contact nothing. The home page may also load YouTube's
// player, and only that, because it plays the project's record video.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { withContentPolicy, executableScripts } from "../scripts/lib/content-policy.js";
import { renderStaticDashboard, renderStaticRecords } from "../scripts/lib/static-dashboard.js";

const directives = (page) => {
  const policies = [...page.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  assert.equal(policies.length, 1);
  assert.ok(policies[0].index < page.search(/<script|<style/), "a policy governs only what follows it");
  return Object.fromEntries(policies[0][1].split("; ").map((part) => {
    const [name, ...values] = part.split(" ");
    return [name, values];
  }));
};
// Read independently of the build's own pattern: every script element, with
// data blocks set aside by their type.
const executable = (page) => [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)]
  .filter(([, attributes]) => !attributes.includes("application/ld+json"))
  .map(([, attributes, source]) => {
    assert.ok(!attributes.includes("src="), "no page loads a script by address");
    return `'sha256-${createHash("sha256").update(source).digest("base64")}'`;
  });

// Written out here rather than imported, so widening the build's list fails.
const PLAYER = {
  "docs/index.html": {
    scripts: ["https://www.youtube.com/iframe_api", "https://www.youtube.com/s/player/"],
    frames: ["https://www.youtube-nocookie.com/embed/"]
  }
};

const pages = async () => ({
  "docs/index.html": await readFile("docs/index.html", "utf8"),
  "docs/demo/index.html": await readFile("docs/demo/index.html", "utf8"),
  dashboard: await renderStaticDashboard({ dailyBurn: [], profile: { timezone: "UTC", windowStart: "2026-01-01" } }),
  records: await renderStaticRecords({ records: [], sourceColumns: [], publication: {
    canonicalUrl: "https://example.invalid/usage/", recordsTitle: "Synthetic", recordsDescription: "Synthetic"
  } })
});

test("every generated page allows exactly its own scripts, and only the home page a player", async () => {
  for (const [name, page] of Object.entries(await pages())) {
    const policy = directives(page);
    const scripts = [...executable(page), ...(PLAYER[name]?.scripts ?? [])];
    assert.deepEqual(policy["script-src"], scripts.length ? scripts : ["'none'"], name);
    for (const closed of ["default-src", "object-src", "base-uri", "form-action"]) assert.deepEqual(policy[closed], ["'none'"], `${name} ${closed}`);
    assert.equal(policy["connect-src"], undefined, "connections fall back to default-src 'none'");
    assert.deepEqual(policy["frame-src"], PLAYER[name]?.frames, `${name}: frames fall back to default-src 'none'`);
  }
});

test("no page depends on a script form the policy blocks", async () => {
  for (const [name, page] of Object.entries(await pages())) {
    assert.doesNotMatch(page, /<[a-z][^>]*\son[a-z]+\s*=/i, `${name}: inline event handler`);
    assert.doesNotMatch(page, /javascript:|\beval\(|new Function\(|\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket/, name);
  }
});

test("a page without exactly one placeholder is refused rather than shipped unprotected", () => {
  const placeholder = '<meta http-equiv="Content-Security-Policy" content="upgrade-insecure-requests">';
  assert.throws(() => withContentPolicy("<head></head>"), /exactly once/);
  assert.throws(() => withContentPolicy(placeholder + placeholder), /exactly once/);
});

test("a script is found however its tags are written, and a data block is not one", () => {
  const page = [
    "<script>one</script>", "<SCRIPT TYPE='module'>two</SCRIPT>", '<script nonce="x">three</script\n >',
    '<script type="application/ld+json">{}</script>', "<scripted>four</scripted>"
  ].join("\n");
  assert.deepEqual(executableScripts(page), ["one", "two", "three"]);
});

test("the home page asks YouTube for nothing until the video is played", async () => {
  const page = await readFile("docs/index.html", "utf8");
  // No element loads from another origin as the page is parsed; the player's
  // script and frame are created in the click handler.
  assert.doesNotMatch(page, /<(?:script|iframe|img|source|video|embed|object)\b[^>]*\s(?:src|data)\s*=\s*["']?https?:/i);
  assert.doesNotMatch(page, /<link\b[^>]*rel="(?:preconnect|dns-prefetch|preload|prefetch)"/i);
  const { landing } = JSON.parse(await readFile("config/site.json", "utf8"));
  const link = page.match(/<a class="record-video"[^>]*>/)?.[0] ?? "";
  for (const expected of [
    `href="https://youtube.com/playlist?list=${landing.record_video.playlist_id}"`,
    `data-playlist-index="${landing.record_video.position}"`,
    `data-video-id="${landing.record_video.video_id}"`
  ]) assert.ok(link.includes(expected), expected);
});
