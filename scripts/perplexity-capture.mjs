#!/usr/bin/env node

// Perplexity API usage capture, prompt-free.
//
// Perplexity publishes no usage or billing endpoint: the only authoritative
// token counts are the `usage` object each response carries. Two response
// shapes are read: the Agent API (`POST /v1/agent`, the only live endpoint
// since Sonar Chat Completions was retired on 2026-09-27) and the legacy
// chat/completions shape, kept so older captures and replays still parse.
// They exist once, in flight, and are gone when the response is discarded.
// Both modes below persist those counters and nothing else. Queries, answers,
// citations, and search results are never written.
//
// Two modes, because Perplexity is reached two ways here:
//
//   --hook   Claude Code PostToolUse hook. Reads the hook envelope on stdin,
//            keeps only Bash calls that hit api.perplexity.ai, and captures
//            the response the tool already returned. Nothing about how the
//            call is made has to change, so ad-hoc curl is captured too.
//
//   relay    Transparent client for scripted use outside Claude Code. Reads a
//            request body on stdin, relays the response to stdout byte for
//            byte, and captures on the way past.
//
// Usage:
//   node scripts/perplexity-capture.mjs --hook            < hook-input.json
//   node scripts/perplexity-capture.mjs                   < agent-request.json
//   node scripts/perplexity-capture.mjs --model sonar-pro < chat-request.json
//
// The relay picks the endpoint from the request body: `input` means the Agent
// API, `messages` means legacy chat/completions.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendPrivate } from "./lib/private-file.js";
import { accountAlias, machineAlias } from "./lib/openai-integrity.js";
import {
  HOOK_AUTHORITY,
  jsonObjectsIn,
  readHookInput,
  reviewHookCaptures,
  writeHookReceipts
} from "./lib/hook-capture.js";
import { localOrigin } from "./lib/origin.js";
import { parseJsonWithNumberText, providerReportedCost } from "./lib/provider-cost.js";
import { looksLikeCall, missReason, recordMissed } from "./lib/missed-capture.js";
import { dayOf, timezone } from "./lib/profile.js";
import { relayBody, relayRequest } from "./lib/relay-request.js";
import {
  hashCorrelationKey,
  RECEIPT_SCHEMA_VERSION,
  validateReceiptSchema
} from "./lib/receipt-schema.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RECEIPT_FILE = resolve(
  REPO_ROOT,
  "scratch/receipts/perplexity-api.jsonl"
);
const API_HOST = "api.perplexity.ai";
const SOURCE = "perplexity_api";

const args = process.argv.slice(2);
const hookMode = args.includes("--hook");
const valueOf = (name) => {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
};

const receiptFile =
  valueOf("--receipt-file") ??
  process.env.PERPLEXITY_CAPTURE_RECEIPT_FILE ??
  DEFAULT_RECEIPT_FILE;

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

// Every field that is a token count, and every field that merely looks like one.
//
// Legacy chat/completions: `prompt_tokens`, `completion_tokens`, `total_tokens`.
// `num_search_queries` and `search_context_size` describe search work, not
// tokens; summing them into a token total is the same mistake as summing
// Anthropic's `server_tool_use` counters.
//
// Agent API: `input_tokens`, `output_tokens`, `total_tokens` (documented as
// input + output). `input_tokens_details.cached_tokens` and
// `output_tokens_details.reasoning_tokens` are subsets of the counters they sit
// under, and `tool_calls_details` holds per-tool invocation counts and the
// tools' own token usage; all of these are recorded in provenance, never summed.
//
// `cost` is read separately by costOf: recorded as the provider computed it,
// never modelled or summed.
const int = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

const shapeOf = (usage) => {
  if ("input_tokens" in usage || "output_tokens" in usage) return "agent";
  return "chat";
};

const toolDetailsOf = (details) => {
  if (!details || typeof details !== "object" || Array.isArray(details)) return [];
  return Object.entries(details)
    .filter(([, detail]) => detail && typeof detail === "object")
    .map(([name, detail]) => {
      const reported = Array.isArray(detail.token_usage)
        ? detail.token_usage.reduce((sum, entry) => {
            const input = int(entry?.input_tokens);
            const output = int(entry?.output_tokens);
            return input === null || output === null || sum === null ? null : sum + input + output;
          }, 0)
        : null;
      return {
        name: name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64),
        invocations: int(detail.invocation),
        tokens: reported
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
};

const usageOf = (usage, where) => {
  if (!usage || typeof usage !== "object") return null;
  const shape = shapeOf(usage);
  const [promptKey, completionKey] =
    shape === "agent" ? ["input_tokens", "output_tokens"] : ["prompt_tokens", "completion_tokens"];
  const prompt = int(usage[promptKey]);
  const completion = int(usage[completionKey]);
  if (prompt === null || completion === null) {
    throw new Error(
      `${where}: usage lacked integer ${promptKey} and ${completionKey}; refusing to guess a total`
    );
  }
  const parts = prompt + completion;
  const reported = int(usage.total_tokens);
  // sonar-deep-research bills citation and reasoning tokens that do not appear
  // in the prompt/completion split. Where the provider's own total exceeds the
  // parts, the provider is right and the difference is real work; keep it, and
  // say so in provenance rather than quietly reporting the smaller number.
  const tokens = reported !== null && reported > parts ? reported : parts;
  if (reported !== null && reported < parts) {
    throw new Error(
      `${where}: total_tokens ${reported} is below ${promptKey}+${completionKey} ${parts}; counters are inconsistent`
    );
  }
  return {
    shape,
    tokens,
    prompt,
    completion,
    unattributed: tokens - parts,
    searchQueries: int(usage.num_search_queries),
    contextSize:
      typeof usage.search_context_size === "string" ? usage.search_context_size : null,
    cached: int(usage.input_tokens_details?.cached_tokens),
    reasoning: int(usage.output_tokens_details?.reasoning_tokens),
    tools: shape === "agent" ? toolDetailsOf(usage.tool_calls_details) : []
  };
};

// Perplexity's own charge for the call, `usage.cost.total_cost`, kept as the
// exact decimal text it sent. Legacy responses state no currency; Perplexity's
// pricing documentation states USD, and the basis records that distinction.
// Agent API responses carry `cost.currency`, documented as the enum ["USD"]: a
// cost stating any other currency is not recorded, because the basis promises
// USD. Anything missing or malformed yields no field: absent, never zero, and
// never a reason to drop the token counters.
const costOf = (usage, numberText) => {
  const cost = usage?.cost;
  if (!cost || typeof cost !== "object" || typeof cost.total_cost !== "number") return null;
  if (cost.currency !== undefined && cost.currency !== "USD") return null;
  const text = numberText(cost, "total_cost");
  return text ? providerReportedCost("perplexity_usage_total_cost", text, "USD") : null;
};

const buildReceipt = async ({ id, model, status, usage, cost, captureMethod, createdAt }) => {
  const date = await dayOf(createdAt);
  const origin = await localOrigin();
  const agent = usage.shape === "agent";
  const detail = [
    `${agent ? "input" : "prompt"} ${usage.prompt}`,
    `${agent ? "output" : "completion"} ${usage.completion}`,
    usage.unattributed > 0 ? `provider total adds ${usage.unattributed}` : null,
    // Subsets of the counters above, recorded so they are visible, never added.
    usage.cached ? `of which cached ${usage.cached}` : null,
    usage.reasoning ? `of which reasoning ${usage.reasoning}` : null,
    usage.contextSize ? `search context ${usage.contextSize}` : null,
    // Recorded, never summed: these are per-call units, not tokens.
    usage.searchQueries !== null ? `${usage.searchQueries} search queries` : null,
    // Tool token usage is reported beside the top-level counters; the docs do
    // not say whether it is inside them, so it is recorded and never added.
    ...usage.tools.map((tool) =>
      [
        `tool ${tool.name}`,
        tool.invocations !== null ? `${tool.invocations} invocations` : null,
        tool.tokens ? `reports ${tool.tokens} tokens, not summed` : null
      ].filter(Boolean).join(" ")
    ),
    status && status !== "completed" ? `status ${status}` : null
  ].filter(Boolean);
  const receipt = {
    schema_version: RECEIPT_SCHEMA_VERSION,
    date,
    timezone: await timezone(),
    source: SOURCE,
    tokens: usage.tokens,
    calls: 1,
    fidelity: "exact",
    provider: "perplexity",
    surface: "api",
    capture_method: captureMethod,
    account_alias: accountAlias("perplexity"),
    machine_alias: machineAlias(),
    origin,
    interval: { start: date, end: date },
    // The response id is Perplexity's own request identifier, so a receipt
    // written twice for one call collapses instead of doubling.
    snapshot_key: `perplexity:${id}`,
    // Only the relay read the provider's response itself.
    authority: captureMethod === "native_api_capture" ? "provider" : HOOK_AUTHORITY,
    models: [model],
    correlation_keys: [hashCorrelationKey(id)],
    provenance: `Perplexity ${agent ? "Agent API" : "chat/completions"} usage counters: ${detail.join(", ")}`,
    ...(cost ? { provider_reported_cost: cost } : {})
  };
  const errors = validateReceiptSchema(receipt, "Perplexity capture receipt");
  if (errors.length) throw new Error(errors.join("\n"));
  return receipt;
};

const writeReceipts = async (receipts) => {
  if (!receipts.length) return;
  await appendPrivate(receiptFile, `${receipts.map((receipt) => JSON.stringify(receipt)).join("\n")}\n`);
};

// The response's own time where it states a usable one, else the clock. A
// number too large to be a date is still a stated time, and not a recent one.
const createdAtOf = (created) => {
  if (!Number.isInteger(created)) return { createdAt: new Date().toISOString(), statedTime: false };
  const stated = new Date(created * 1000);
  if (Number.isNaN(stated.getTime())) throw new Error("response timestamp is not usable");
  return { createdAt: stated.toISOString(), statedTime: true };
};

// A completion or Agent response, wherever it appears. Returns null when the object is
// not one, and throws when it is one whose counters cannot be trusted.
const captureFrom = (value, where, numberText = () => null) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.id !== "string" || !value.id.trim()) return null;
  if (!value.usage) return null;
  const usage = usageOf(value.usage, where);
  if (!usage) return null;
  return {
    id: value.id,
    model: typeof value.model === "string" && value.model.trim() ? value.model : "unknown",
    usage,
    status: typeof value.status === "string" && /^[a-z_]{1,32}$/.test(value.status) ? value.status : null,
    cost: costOf(value.usage, numberText),
    // Agent API names the Unix-seconds timestamp `created_at`; legacy `created`.
    ...createdAtOf(Number.isInteger(value.created_at) ? value.created_at : value.created)
  };
};

const fail = (message, code = 2) => {
  console.error(`Perplexity capture: ${message}`);
  process.exit(code);
};

const warnUnavailable = (reason) => {
  console.error(
    `Perplexity capture: API call produced no usable usage counters (${reason}).`
  );
};

if (hookMode) {
  // A hook must never break the tool call it observes. Anything unrecognised
  // exits 0 and silent; only a Perplexity response with unusable counters is
  // worth a warning, and even that does not fail the user's command.
  // Unlike the warning, a marker stays, so the importer can say a figure is unknown.
  const missed = (...reasons) => recordMissed(receiptFile, "perplexity", reasons, "Perplexity capture");
  let envelope;
  try {
    const input = await readHookInput();
    if (input === null) {
      console.error("Perplexity capture: hook input was too large to read; its usage is unknown.");
      await missed("input_too_large");
      process.exit(0);
    }
    envelope = JSON.parse(input);
  } catch {
    // An unreadable envelope is a harness fault, not an absence of usage. Say so
    // on stderr, then still exit 0 so the observed tool call is unaffected.
    console.error("Perplexity capture: hook envelope was not valid JSON.");
    await missed("envelope_unreadable");
    process.exit(0);
  }
  const command = envelope?.tool_input?.command;
  if (typeof command !== "string" || !command.includes(API_HOST)) process.exit(0);
  const called = looksLikeCall(command, API_HOST);

  const response = envelope.tool_response;
  const text =
    typeof response === "string"
      ? response
      : typeof response?.stdout === "string"
        ? response.stdout
        : null;
  if (!text) {
    warnUnavailable("response text absent");
    if (called) await missed("no_output");
    process.exit(0);
  }

  // One Bash call can make several Perplexity calls, and the response is often
  // wrapped in other output, so every outermost JSON object is considered.
  const captures = [];
  const reasons = [];
  const seen = new Set();
  const { objects, unparsed, exhausted } = jsonObjectsIn(text, parseJsonWithNumberText);
  for (const { value, numberText } of objects) {
    let capture;
    try {
      capture = captureFrom(value, "hook capture", numberText);
    } catch (error) {
      console.error(`Perplexity capture: ${error.message}`);
      reasons.push("counters_refused");
      continue;
    }
    if (capture && !seen.has(capture.id)) {
      seen.add(capture.id);
      captures.push(capture);
    }
  }
  if (exhausted) {
    console.error("Perplexity capture: the output was too tangled to read in full; any later call's usage is unknown.");
    if (called) reasons.push("scan_incomplete");
  }
  if (!captures.length) {
    warnUnavailable(unparsed ? "response JSON malformed" : "usage object absent or response truncated");
    if (called && !reasons.length) reasons.push(missReason(objects.map(({ value }) => value), unparsed));
  }
  await missed(...reasons);
  if (!captures.length) process.exit(0);

  try {
    const items = [];
    for (const { held, ...capture } of reviewHookCaptures(captures)) {
      items.push({ held, receipt: await buildReceipt({ ...capture, captureMethod: "tool_result_capture" }) });
    }
    await writeHookReceipts(receiptFile, items, "Perplexity capture");
  } catch (error) {
    // Loud enough to see, quiet enough not to fail the command that triggered it.
    console.error(`Perplexity capture: ${error.message}`);
    await missed("write_failed");
  }
  process.exit(0);
}

// Relay mode.
const apiKey = process.env.PERPLEXITY_API_KEY;
if (!apiKey) fail("PERPLEXITY_API_KEY is not set.", 1);

let requestBytes;
let requestBody;
try {
  requestBytes = await readStdin();
  requestBody = JSON.parse(requestBytes.toString("utf8"));
} catch {
  fail("stdin must contain one valid JSON request body.", 1);
}
if (!requestBody || typeof requestBody !== "object" || Array.isArray(requestBody)) {
  fail("request body must be a JSON object.", 1);
}
// `input` is the Agent API request shape; `messages` is legacy chat/completions.
const agentRequest = Object.hasOwn(requestBody, "input");
if (!agentRequest && !Object.hasOwn(requestBody, "messages")) {
  fail("request body must carry \"input\" (Agent API) or \"messages\" (chat/completions).", 1);
}
const endpoint = agentRequest ? "/v1/agent" : "/chat/completions";
const model = valueOf("--model") ?? requestBody.model;
// The Agent API accepts `effort` or `preset` in place of a model, so a model is
// required only on the legacy endpoint.
if (model !== undefined && model !== null && (typeof model !== "string" || !model.trim())) {
  fail("request.model must be a nonempty string when given.", 1);
}
if (!agentRequest && !model) {
  fail("request.model must be a nonempty string.", 1);
}
if (requestBody.stream) {
  // Streaming responses put `usage` in a terminal SSE frame (Agent API:
  // `response.completed`) that this relay does not reassemble. Refusing is
  // honest; capturing a partial count is not.
  fail("streaming requests are not captured; omit \"stream\": true.", 1);
}
requestBytes = Buffer.from(
  JSON.stringify(model ? { ...requestBody, model } : requestBody),
  "utf8"
);

let response;
try {
  response = await relayRequest(new URL(endpoint, `https://${API_HOST}`), {
    headers: { authorization: `Bearer ${apiKey}` },
    body: requestBytes
  });
} catch (error) {
  fail(`request failed: ${error.message}`, 1);
}

let responseBytes;
try {
  responseBytes = await relayBody(response);
} catch (error) {
  fail(`the response broke off (${error.code ?? error.name}); its usage is unknown.`, 1);
}

const status = response.statusCode ?? 500;
if (status < 200 || status >= 300) {
  fail(`Perplexity returned HTTP ${status}; no receipt written.`, 1);
}

if (!responseBytes) fail("the response was too large to read; relayed, but its usage is unknown.");

let capture;
try {
  const parsed = parseJsonWithNumberText(responseBytes.toString("utf8"));
  capture = captureFrom(parsed.value, "relay capture", parsed.numberText);
} catch (error) {
  if (error instanceof SyntaxError) {
    fail("response was not valid JSON; no receipt written.");
  }
  fail(error.message);
}
if (!capture) {
  fail("response carried no usable usage counters; no receipt written.");
}

try {
  await writeReceipts([
    await buildReceipt({ ...capture, captureMethod: "native_api_capture" })
  ]);
} catch (error) {
  fail(`could not append receipt: ${error.message}`);
}
