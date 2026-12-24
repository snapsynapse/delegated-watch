// Markers for calls a capture hook saw but could not count.
//
// The hook must never fail the command it watches, so it exits 0 whatever
// happens. Its warning goes to a terminal nobody may be reading, and without
// something on disk the importer cannot tell a day with an unreadable call
// from a day with none. A marker is that something. It is not a receipt: it
// carries no count, the importer never reads one into the record, and it says
// only that a figure is unknown.
//
// A marker holds a day, a provider, and one reason from the list below, all
// chosen here. Nothing in it is copied from the command or its output, so there
// is nothing to scrub, and the privacy gate refuses a line that holds more.

import { appendPrivate } from "./private-file.js";
import { dayOf } from "./profile.js";

export const MISSED_SUFFIX = ".missed";
export const missedFileFor = (receiptFile) => `${receiptFile}${MISSED_SUFFIX}`;

const PROVIDERS = new Set(["perplexity", "typesafe"]);
export const MISSED_REASONS = new Map([
  ["no_output", "the command printed nothing"],
  ["no_usage", "no usage object in the output"],
  ["malformed_response", "the response was not complete JSON"],
  ["error_response", "the provider returned an error"],
  ["counters_refused", "the counters were missing or inconsistent"],
  ["scan_incomplete", "the output was too tangled to read in full"],
  ["input_too_large", "the output was too large to read"],
  ["envelope_unreadable", "the hook's input was not valid JSON"],
  ["write_failed", "a receipt could not be written"]
]);

const FIELDS = ["date", "provider", "reason", "schema_version"];
export const isMissedMarker = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join() === FIELDS.join() &&
  value.schema_version === 1 &&
  typeof value.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.date) &&
  PROVIDERS.has(value.provider) &&
  MISSED_REASONS.has(value.reason);

// The hook runs on any command that mentions the provider's host, and most
// that do so without calling it are searches and edits. Only a command that
// names something able to send a request is marked. It can still be wrong in
// both directions, which is why the importer says "may".
//
// Perplexity's /search endpoint returns results and no token usage, so a call
// to it alone has nothing to miss.
const CLIENT = /\b(?:curl|wget|xh|httpie|httpx|aiohttp|urllib|urlopen|axios|got)\b|\brequests\.|\bfetch\s*\(|\bhttps?\.request\b/;
export const looksLikeCall = (command, host) =>
  CLIENT.test(command) && command.replaceAll(new RegExp(`${host.replaceAll(".", "\\.")}/search\\b`, "g"), "").includes(host);

// Why a call that printed something yielded no receipt.
export const missReason = (values, unparsed) => {
  if (values.some((value) => value && typeof value === "object" && value.error)) return "error_response";
  return unparsed ? "malformed_response" : "no_usage";
};

// Never throws: a hook that cannot leave a marker still must not fail.
export const recordMissed = async (receiptFile, provider, reasons, label) => {
  if (!reasons.length) return;
  try {
    const date = await dayOf(new Date().toISOString());
    const lines = reasons.map((reason) => JSON.stringify({ schema_version: 1, date, provider, reason }));
    await appendPrivate(missedFileFor(receiptFile), `${lines.join("\n")}\n`);
  } catch (error) {
    console.error(`${label}: could not record that a call was missed (${error.code ?? error.name}).`);
  }
};

// What a marker file says, in words chosen here: a line that is not a marker is
// counted and never quoted.
export const summarizeMissed = (text) => {
  const lines = text.split("\n").filter((line) => line.trim());
  const groups = new Map();
  let unreadable = 0;
  for (const line of lines) {
    let marker = null;
    try {
      marker = JSON.parse(line);
    } catch { // honesty-ok: counted below as unreadable and reported.
      marker = null;
    }
    if (!isMissedMarker(marker)) {
      unreadable += 1;
      continue;
    }
    const group = groups.get(marker.provider) ?? { dates: [], reasons: new Map() };
    group.dates.push(marker.date);
    group.reasons.set(marker.reason, (group.reasons.get(marker.reason) ?? 0) + 1);
    groups.set(marker.provider, group);
  }
  const parts = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([provider, { dates, reasons }]) => {
    const [first, last] = [dates.toSorted()[0], dates.toSorted().at(-1)];
    const why = [...reasons].map(([reason, count]) => `${count} because ${MISSED_REASONS.get(reason)}`).join(", ");
    return `${provider} ${first === last ? first : `${first} to ${last}`}: ${why}`;
  });
  if (unreadable) parts.push(`${unreadable} line(s) that are not markers`);
  return { total: lines.length, unreadable, detail: parts.join("; ") };
};
