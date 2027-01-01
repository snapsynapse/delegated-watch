// The content security policy each generated page carries.
//
// A page here is one self-contained file: its data, styles, and scripts are
// inline and it contacts nothing. The policy says so, by naming the hash of
// every script the build wrote. Text that reached the page through a receipt
// or a label could not run even if escaping it had been missed, and nothing
// on the page could send the record anywhere.
//
// The home page is the one exception, and it carries no record. It plays the
// project's video, so it may also run YouTube's player script and frame its
// player. Both are limited by path, neither loads before the reader presses
// play, and every other page stays closed.
//
// Styles stay 'unsafe-inline' because the charts set sizes through style
// attributes, which hashes do not cover. frame-ancestors is not listed because
// browsers ignore it in a meta element.

import { createHash } from "node:crypto";

const PLACEHOLDER = '<meta http-equiv="Content-Security-Policy" content="upgrade-insecure-requests">';

// Every script element, however its tags are written. Data blocks such as
// JSON-LD are never executed, so they need no hash.
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
const isData = (attributes) => {
  const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1].toLowerCase();
  return type === "application/ld+json" || type === "application/json";
};
export const executableScripts = (page) =>
  [...page.matchAll(SCRIPT)].filter(([, attributes]) => !isData(attributes)).map(([, , source]) => source);

export const RECORD_VIDEO_SOURCES = {
  scripts: ["https://www.youtube.com/iframe_api", "https://www.youtube.com/s/player/"],
  frames: ["https://www.youtube-nocookie.com/embed/"]
};

export const contentPolicy = (page, { scripts = [], frames = [] } = {}) => {
  const hashes = executableScripts(page).map(
    (source) => `'sha256-${createHash("sha256").update(source).digest("base64")}'`
  );
  const allowed = [...hashes, ...scripts];
  return [
    "default-src 'none'",
    `script-src ${allowed.length ? allowed.join(" ") : "'none'"}`,
    ...(frames.length ? [`frame-src ${frames.join(" ")}`] : []),
    "style-src 'unsafe-inline'",
    "img-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "upgrade-insecure-requests"
  ].join("; ");
};

// Runs last, on the finished page: any later edit to a script changes its hash.
export const withContentPolicy = (page, sources) => {
  if (page.split(PLACEHOLDER).length !== 2) {
    throw new Error("The page template must carry the content policy placeholder exactly once.");
  }
  return page.replace(PLACEHOLDER, () => `<meta http-equiv="Content-Security-Policy" content="${contentPolicy(page, sources)}">`);
};
