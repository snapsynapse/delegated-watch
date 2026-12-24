// What a PostToolUse hook may claim about a counter it read from tool output.
//
// A relay speaks to the provider over TLS and reads the response itself. A
// hook reads whatever text a command printed, and any command that names the
// provider's host can print any text: a saved response, a web page, a file
// from a repository. So a hook receipt carries `tool` authority, never
// `provider`, and a figure that does not look like a call just made is held
// outside importer reach until a person has looked at it. An imported exact
// value cannot be lowered without an explicit correction, which is why this
// is checked before import and not after.

import { appendFile, mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";

export const HOOK_AUTHORITY = "tool";

// Above this, for one call or for all the calls one command printed, a person
// looks first. A limit on trust, not a claim about what a provider can bill.
export const MAX_HOOK_TOKENS = 2_000_000;

// A response is captured as the command returns, so its own timestamp is
// recent. The allowance ahead is for clock skew only.
export const MAX_HOOK_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_HOOK_AHEAD_MS = 10 * 60 * 1000;

// The importer and the privacy gate read only names ending in .jsonl.
export const HELD_SUFFIX = ".held";
export const heldFileFor = (receiptFile) => `${receiptFile}${HELD_SUFFIX}`;

// `captures` are { usage: { tokens }, createdAt, statedTime }, where
// statedTime says createdAt came from the response rather than the clock.
// Returns the same captures, each with `held` naming why, or null.
export const reviewHookCaptures = (captures, now = Date.now()) => {
  const reviewed = captures.map((capture) => {
    const age = now - Date.parse(capture.createdAt);
    const held = capture.usage.tokens > MAX_HOOK_TOKENS
      ? `more than ${MAX_HOOK_TOKENS} tokens in one call`
      : capture.statedTime && !(age <= MAX_HOOK_AGE_MS && age >= -MAX_HOOK_AHEAD_MS)
        ? "its timestamp is not from the last 24 hours"
        : null;
    return { ...capture, held };
  });
  const total = reviewed.reduce((sum, { held, usage }) => (held ? sum : sum + usage.tokens), 0);
  if (total <= MAX_HOOK_TOKENS) return reviewed;
  return reviewed.map((capture) => ({
    ...capture,
    held: capture.held ?? `more than ${MAX_HOOK_TOKENS} tokens from one command`
  }));
};

const appendReceipts = async (file, receipts) => {
  if (!receipts.length) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${receipts.map((receipt) => JSON.stringify(receipt)).join("\n")}\n`, { encoding: "utf8", flag: "a" });
};

// `items` are { receipt, held }. A held receipt is written whole, so approving
// it is moving its line, and the count is never lost.
export const writeHookReceipts = async (receiptFile, items, label) => {
  await appendReceipts(receiptFile, items.filter(({ held }) => !held).map(({ receipt }) => receipt));
  const held = items.filter((item) => item.held);
  await appendReceipts(heldFileFor(receiptFile), held.map(({ receipt }) => receipt));
  for (const reason of new Set(held.map((item) => item.held))) {
    console.error(`${label}: receipt held for review, not importable: ${reason}. See ${basename(heldFileFor(receiptFile))}.`);
  }
};

// Reading tool output. A hook runs on every matching command and must finish
// well inside the harness's timeout, whatever the command printed.
export const MAX_HOOK_INPUT_BYTES = 16 * 1024 * 1024;
// Characters examined in all, about a fifth of a second's work.
export const MAX_SCAN_STEPS = 64 * 1024 * 1024;

// stdin as text, or null when it is larger than a hook will read. The rest is
// drained, so the harness writing it is never cut off.
export const readHookInput = async (stream = process.stdin, limit = MAX_HOOK_INPUT_BYTES) => {
  let chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) chunks = null;
    chunks?.push(Buffer.from(chunk));
  }
  return chunks && Buffer.concat(chunks).toString("utf8");
};

// Every outermost JSON object in mixed text, each passed through `parse`.
// `unparsed` counts balanced slices that were not JSON, which is ordinary in
// mixed output but also what a truncated or error-page response looks like.
// Finding where an object ends means reading to its closing brace, and text
// full of unclosed braces makes every start read to the end, so the work is
// bounded: `exhausted` says the scan stopped early and may have missed some.
export const jsonObjectsIn = (text, parse = JSON.parse, maxSteps = MAX_SCAN_STEPS) => {
  const objects = [];
  let unparsed = 0;
  let steps = 0;
  // An object opens with a key or closes at once; no other brace is worth a read.
  const opening = /\{(?=[ \t\r\n]*["}])/g;
  for (let match = opening.exec(text); match; match = opening.exec(text)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = match.index; index < text.length; index += 1) {
      steps += 1;
      if (steps > maxSteps) return { objects, unparsed, exhausted: true };
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth !== 0) continue;
        try {
          objects.push(parse(text.slice(match.index, index + 1)));
          opening.lastIndex = index + 1;
        } catch { // honesty-ok: counted, and reported when nothing was captured.
          unparsed += 1;
        }
        break;
      }
    }
  }
  // `{text}` was never a candidate above, but it is still braces without JSON.
  if (!unparsed && /\{[^{}"]*[^{}"\s][^{}"]*\}/.test(text)) unparsed = 1;
  return { objects, unparsed, exhausted: false };
};
