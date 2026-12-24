// The content security policy each generated page carries.
//
// A page here is one self-contained file: its data, styles, and scripts are
// inline and it contacts nothing. The policy says so, by naming the hash of
// every script the build wrote. Text that reached the page through a receipt
// or a label could not run even if escaping it had been missed, and nothing
// on the page could send the record anywhere.
//
// Styles stay 'unsafe-inline' because the charts set sizes through style
// attributes, which hashes do not cover. frame-ancestors is not listed because
// browsers ignore it in a meta element.

import { createHash } from "node:crypto";

const PLACEHOLDER = '<meta http-equiv="Content-Security-Policy" content="upgrade-insecure-requests">';

// Data blocks such as JSON-LD are never executed, so they need no hash.
const EXECUTABLE = /<script(?: type="module")?>([\s\S]*?)<\/script>/g;

export const contentPolicy = (page) => {
  const hashes = [...page.matchAll(EXECUTABLE)].map(
    ([, source]) => `'sha256-${createHash("sha256").update(source).digest("base64")}'`
  );
  return [
    "default-src 'none'",
    `script-src ${hashes.length ? hashes.join(" ") : "'none'"}`,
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
export const withContentPolicy = (page) => {
  if (page.split(PLACEHOLDER).length !== 2) {
    throw new Error("The page template must carry the content policy placeholder exactly once.");
  }
  return page.replace(PLACEHOLDER, () => `<meta http-equiv="Content-Security-Policy" content="${contentPolicy(page)}">`);
};
