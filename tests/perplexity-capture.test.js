import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import "./support/isolated-identity.mjs";
import { heldFileFor, MAX_HOOK_TOKENS } from "../scripts/lib/hook-capture.js";
import { reconcileReceipts } from "../scripts/lib/receipt-schema.js";

const repo = resolve(import.meta.dirname, "..");
const capture = join(repo, "scripts/perplexity-capture.mjs");

const runHook = async ({ receiptFile, envelope }) =>
  await new Promise((resolveRun) => {
    const child = spawn(
      process.execPath,
      [capture, "--hook", "--receipt-file", receiptFile],
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] }
    );
    const stderr = [];
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("close", (status) =>
      resolveRun({ status, stderr: Buffer.concat(stderr).toString("utf8") })
    );
    child.stdin.end(typeof envelope === "string" ? envelope : JSON.stringify(envelope));
  });

const receiptsIn = async (receiptFile) => {
  const body = await readFile(receiptFile, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return body
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
};

const scratch = async () => {
  const directory = await mkdtemp(join(tmpdir(), "perplexity-capture-"));
  return join(directory, "perplexity-api.jsonl");
};

const completion = (id, usage, model = "sonar-pro") => ({
  id,
  model,
  object: "chat.completion",
  created: Math.floor(Date.now() / 1000),
  choices: [{ message: { content: "synthetic answer body" } }],
  citations: ["https://example.com/synthetic"],
  usage
});

const curl = (body) => ({
  tool_input: { command: "curl -s -X POST https://api.perplexity.ai/chat/completions" },
  tool_response: body
});

const runRelay = async (receiptFile, responseBody, requestBody = {
  model: "sonar-pro", messages: [{ role: "user", content: "synthetic" }]
}) => {
  const directory = await mkdtemp(join(tmpdir(), "perplexity-relay-mock-"));
  const preload = join(directory, "https-mock.mjs");
  const responseFile = join(directory, "response.json");
  const urlFile = join(directory, "url.txt");
  const sentFile = join(directory, "sent.json");
  await writeFile(responseFile, responseBody);
  await writeFile(preload, `import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { readFileSync, writeFileSync } from "node:fs";
https.request = (url) => {
  writeFileSync(process.env.SYNTHETIC_URL_FILE, String(url));
  const request = new EventEmitter();
  request.end = (bytes) => queueMicrotask(() => {
    writeFileSync(process.env.SYNTHETIC_SENT_FILE, bytes);
    const response = Readable.from([readFileSync(process.env.SYNTHETIC_RESPONSE_FILE)]);
    response.statusCode = 200;
    request.emit("response", response);
  });
  return request;
};
syncBuiltinESMExports();
`);
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ["--import", preload, capture, "--receipt-file", receiptFile], {
      cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PERPLEXITY_API_KEY: "synthetic-no-network",
        SYNTHETIC_RESPONSE_FILE: responseFile,
        SYNTHETIC_URL_FILE: urlFile,
        SYNTHETIC_SENT_FILE: sentFile
      }
    });
    const stdout = [], stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("close", async (status) => resolveRun({
      status,
      stdout: Buffer.concat(stdout).toString(),
      stderr: Buffer.concat(stderr).toString(),
      url: await readFile(urlFile, "utf8").catch(() => null),
      sent: await readFile(sentFile, "utf8").then(JSON.parse).catch(() => null)
    }));
    child.stdin.end(JSON.stringify(requestBody));
  });
};

test("a new receipt file is readable by its owner only", async () => {
  const receiptFile = await scratch();
  await runHook({ receiptFile, envelope: curl(JSON.stringify(completion("id-mode", counters(3)))) });
  assert.equal((await stat(receiptFile)).mode & 0o777, 0o600);
});

test("captures exact counters and records neither prompt nor answer", async () => {
  const receiptFile = await scratch();
  const result = await runHook({
    receiptFile,
    envelope: curl(
      `noise before\n${JSON.stringify(
        completion("id-exact", {
          prompt_tokens: 129,
          completion_tokens: 2790,
          total_tokens: 2919,
          search_context_size: "low",
          num_search_queries: 2,
          cost: { total_cost: 0.048 }
        })
      )}\nnoise after`
    )
  });
  assert.equal(result.status, 0);

  const [receipt] = await receiptsIn(receiptFile);
  assert.equal(receipt.source, "perplexity_api");
  assert.equal(receipt.tokens, 2919);
  assert.equal(receipt.calls, 1);
  assert.equal(receipt.fidelity, "exact");
  // Read from printed text, not from the provider.
  assert.equal(receipt.authority, "tool");
  assert.equal(receipt.surface, "api");
  assert.equal(receipt.capture_method, "tool_result_capture");
  assert.equal(receipt.snapshot_key, "perplexity:id-exact");
  assert.deepEqual(receipt.models, ["sonar-pro"]);

  const serialized = JSON.stringify(receipt);
  assert.ok(!serialized.includes("synthetic answer body"));
  assert.ok(!serialized.includes("example.com"));
  // Search counts are per-call units, not tokens. Present as provenance only.
  assert.ok(receipt.provenance.includes("2 search queries"));
  // Perplexity's own charge is recorded beside the counters, never in them.
  assert.deepEqual(receipt.provider_reported_cost, {
    schema_version: 1,
    basis: "perplexity_usage_total_cost",
    amount: "0.048",
    currency: "USD",
    unit: "major",
    currency_basis: "documented"
  });
});

test("records the provider's cost text exactly, and no field where it gave none", async () => {
  const receiptFile = await scratch();
  const counters = { prompt_tokens: 40, completion_tokens: 100, total_tokens: 140 };
  // Raw text, so the trailing zeros reach the parser as the provider sent them.
  const exact = JSON.stringify(completion("id-precise", { ...counters, cost: { total_cost: 1 } }))
    .replace('"total_cost":1', '"total_cost":0.00700000');
  const result = await runHook({
    receiptFile,
    envelope: curl([
      exact,
      JSON.stringify(completion("id-no-cost", counters)),
      JSON.stringify(completion("id-zero", { ...counters, cost: { total_cost: 0 } })),
      JSON.stringify(completion("id-string", { ...counters, cost: { total_cost: "0.01" } })),
      JSON.stringify(completion("id-breakdown-only", { ...counters, cost: { request_cost: 0.005 } }))
    ].join("\n"))
  });
  assert.equal(result.status, 0);
  const byKey = Object.fromEntries((await receiptsIn(receiptFile)).map((receipt) => [receipt.snapshot_key, receipt]));
  assert.equal(Object.keys(byKey).length, 5);
  assert.equal(byKey["perplexity:id-precise"].provider_reported_cost.amount, "0.00700000");
  // A reported zero is a measured zero.
  assert.equal(byKey["perplexity:id-zero"].provider_reported_cost.amount, "0");
  // Absent, malformed, or partial: no field, never zero, and counters still captured.
  for (const key of ["perplexity:id-no-cost", "perplexity:id-string", "perplexity:id-breakdown-only"]) {
    assert.ok(!Object.hasOwn(byKey[key], "provider_reported_cost"), key);
    assert.equal(byKey[key].tokens, 140, key);
  }
  for (const receipt of Object.values(byKey)) assert.equal(receipt.tokens, 140);
});

test("relay mode records the provider's cost text as well", async () => {
  const receiptFile = await scratch();
  const body = JSON.stringify(completion("id-relay-cost", {
    prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: { total_cost: 1 }
  })).replace('"total_cost":1', '"total_cost":0.0025000');
  const result = await runRelay(receiptFile, body);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, body);
  const [receipt] = await receiptsIn(receiptFile);
  assert.equal(receipt.capture_method, "native_api_capture");
  assert.equal(receipt.authority, "provider");
  assert.equal(receipt.tokens, 15);
  assert.equal(receipt.provider_reported_cost.amount, "0.0025000");
});

test("keeps the provider total when deep research bills beyond prompt and completion", async () => {
  const receiptFile = await scratch();
  await runHook({
    receiptFile,
    envelope: curl(
      JSON.stringify(
        completion(
          "id-deep",
          { prompt_tokens: 100, completion_tokens: 200, total_tokens: 5000 },
          "sonar-deep-research"
        )
      )
    )
  });
  const [receipt] = await receiptsIn(receiptFile);
  assert.equal(receipt.tokens, 5000);
  assert.ok(receipt.provenance.includes("provider total adds 4700"));
});

test("captures every call when one command makes several", async () => {
  const receiptFile = await scratch();
  await runHook({
    receiptFile,
    envelope: curl(
      [
        JSON.stringify(
          completion("id-a", { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 })
        ),
        JSON.stringify(
          completion("id-b", { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 })
        )
      ].join("\n")
    )
  });
  const receipts = await receiptsIn(receiptFile);
  assert.deepEqual(
    receipts.map((receipt) => receipt.snapshot_key),
    ["perplexity:id-a", "perplexity:id-b"]
  );
});

test("refuses inconsistent counters rather than recording a wrong total", async () => {
  const receiptFile = await scratch();
  const result = await runHook({
    receiptFile,
    envelope: curl(
      JSON.stringify(
        completion("id-bad", { prompt_tokens: 100, completion_tokens: 200, total_tokens: 5 })
      )
    )
  });
  // Exit 0 so the observed command is never failed, but the problem is loud
  // and no receipt is written. An unusable read must not look like zero usage.
  assert.equal(result.status, 0);
  assert.match(result.stderr, /counters are inconsistent/);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

test("ignores commands that never reached Perplexity", async () => {
  const receiptFile = await scratch();
  const result = await runHook({
    receiptFile,
    envelope: {
      tool_input: { command: "npm run build" },
      tool_response: JSON.stringify(
        completion("id-elsewhere", {
          prompt_tokens: 5,
          completion_tokens: 5,
          total_tokens: 10
        })
      )
    }
  });
  assert.equal(result.status, 0);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

test("the same call captured by hook and relay reconciles to one API inference", async () => {
  const receiptFile = await scratch();
  const envelope = curl(
    JSON.stringify(
      completion("id-shared", { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 })
    )
  );
  await runHook({ receiptFile, envelope });
  const relay = await runRelay(receiptFile, envelope.tool_response);
  assert.equal(relay.status, 0, relay.stderr);
  assert.equal(relay.stdout, envelope.tool_response);

  const receipts = await receiptsIn(receiptFile);
  assert.equal(receipts.length, 2);

  assert.equal(receipts[0].capture_method, "tool_result_capture");
  assert.equal(receipts[1].capture_method, "native_api_capture");
  const { receipts: reconciled, errors } = reconcileReceipts(receipts);
  assert.deepEqual(errors, []);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].tokens, 100);
  assert.equal(reconciled[0].surface, "api");
});

test("relay malformed-response diagnostics do not repeat private response excerpts", async () => {
  const receiptFile = await scratch();
  const result = await runRelay(receiptFile, '{"private-sentinel":');
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /private-sentinel/);
  assert.match(result.stderr, /response was not valid JSON/);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

test("identified API calls without counters warn safely and never fail the tool call", async () => {
  const cases = [
    { body: "", reason: /response text absent/ },
    { body: "private-marker without braces", reason: /usage object absent or response truncated/ },
    { body: '{"id":"private-marker"', reason: /usage object absent or response truncated/ },
    { body: "{private-marker}", reason: /response JSON malformed/ },
    {
      body: JSON.stringify({ id: "private-marker", model: "sonar-pro", choices: [] }),
      reason: /usage object absent or response truncated/
    }
  ];

  for (const fixture of cases) {
    const receiptFile = await scratch();
    const result = await runHook({ receiptFile, envelope: curl(fixture.body) });
    assert.equal(result.status, 0);
    assert.match(result.stderr, /API call produced no usable usage counters/);
    assert.match(result.stderr, fixture.reason);
    assert.doesNotMatch(result.stderr, /private-marker/);
    assert.deepEqual(await receiptsIn(receiptFile), []);
  }
});

test("malformed hook envelopes use a fixed content-free diagnostic", async () => {
  const receiptFile = await scratch();
  const result = await new Promise((resolveRun) => {
    const child = spawn(
      process.execPath,
      [capture, "--hook", "--receipt-file", receiptFile],
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] }
    );
    const stderr = [];
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("close", (status) =>
      resolveRun({ status, stderr: Buffer.concat(stderr).toString("utf8") })
    );
    child.stdin.end('{"private-marker":');
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "Perplexity capture: hook envelope was not valid JSON.\n");
  assert.doesNotMatch(result.stderr, /private-marker/);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

const DAY = 24 * 60 * 60;
const counters = (tokens) => ({ prompt_tokens: 0, completion_tokens: tokens, total_tokens: tokens });

test("a forged backdated response is held for review, never written as importable evidence", async () => {
  const receiptFile = await scratch();
  // Any command that names the host can print this; no request was made.
  const result = await runHook({
    receiptFile,
    envelope: {
      tool_input: { command: "cat notes.txt # api.perplexity.ai" },
      tool_response: JSON.stringify({ ...completion("id-forged", counters(9_000_000_000_001)), created: 1735992000 })
    }
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /held for review, not importable/);
  assert.deepEqual(await receiptsIn(receiptFile), []);
  const [held] = await receiptsIn(heldFileFor(receiptFile));
  assert.equal(held.authority, "tool");
  assert.equal(held.snapshot_key, "perplexity:id-forged");
  assert.doesNotMatch(heldFileFor(receiptFile), /\.jsonl$/, "outside the importer's *.jsonl reach");
});

test("the hook holds a stated time that is not recent, and only that call", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const [created, importable] of [[now - 60, true], [now - DAY + 600, true], [now - DAY - 600, false], [now + 3600, false]]) {
    const receiptFile = await scratch();
    const result = await runHook({
      receiptFile,
      envelope: curl([
        JSON.stringify({ ...completion("id-dated", counters(10)), created }),
        JSON.stringify(completion("id-now", counters(20)))
      ].join("\n"))
    });
    assert.equal(result.status, 0);
    const keys = (await receiptsIn(receiptFile)).map((receipt) => receipt.snapshot_key);
    assert.deepEqual(keys, importable ? ["perplexity:id-dated", "perplexity:id-now"] : ["perplexity:id-now"], String(created - now));
    assert.equal((await receiptsIn(heldFileFor(receiptFile))).length, importable ? 0 : 1);
  }
});

test("the hook holds a call over the token limit, and calls that pass it together", async () => {
  const half = MAX_HOOK_TOKENS / 2;
  for (const [sizes, written, held] of [
    [[MAX_HOOK_TOKENS], 1, 0],
    [[MAX_HOOK_TOKENS + 1, 5], 1, 1],
    [[half, half], 2, 0],
    [[half, half, 1], 0, 3]
  ]) {
    const receiptFile = await scratch();
    await runHook({
      receiptFile,
      envelope: curl(sizes.map((size, index) => JSON.stringify(completion(`id-size-${index}`, counters(size)))).join("\n"))
    });
    assert.equal((await receiptsIn(receiptFile)).length, written, JSON.stringify(sizes));
    assert.equal((await receiptsIn(heldFileFor(receiptFile))).length, held, JSON.stringify(sizes));
  }
});

test("printed text can neither raise nor relabel a call the relay read from the provider", async () => {
  const receiptFile = await scratch();
  assert.equal((await runRelay(receiptFile, JSON.stringify(completion("id-both", counters(100))))).status, 0);
  await runHook({ receiptFile, envelope: curl(JSON.stringify(completion("id-both", counters(5000)))) });
  const [relay, hook] = await receiptsIn(receiptFile);
  assert.deepEqual([relay.authority, hook.authority], ["provider", "tool"]);
  for (const order of [[relay, hook], [hook, relay]]) {
    const { receipts, errors } = reconcileReceipts(order);
    assert.deepEqual(errors, []);
    assert.deepEqual(receipts.map(({ tokens, authority }) => [tokens, authority]), [[100, "provider"]]);
  }
});

// Agent API (POST /v1/agent). The fixture follows the documented
// ResponsesResponse shape: `created_at`, `output` items, and `usage` with
// input_tokens / output_tokens / total_tokens, detail subsets, tool details and
// a `cost` that states its currency.
// Raw text, so the cost's trailing zeros reach the parser as sent.
const agentFixtureText = `{
  "id": "resp_synthetic_agent_0001",
  "object": "response",
  "created_at": ${Math.floor(Date.now() / 1000)},
  "completed_at": ${Math.floor(Date.now() / 1000)},
  "status": "completed",
  "model": "perplexity/sonar",
  "effort": "fast@2026-11-01",
  "output": [
    {
      "type": "search_results",
      "queries": ["synthetic query text"],
      "results": [
        {
          "id": 1,
          "url": "https://example.com/synthetic-source",
          "title": "Synthetic source title",
          "snippet": "synthetic snippet body",
          "date": "2026-11-01",
          "last_updated": "2026-11-02",
          "source": "web"
        }
      ]
    },
    {
      "type": "message",
      "id": "msg_synthetic_0001",
      "status": "completed",
      "role": "assistant",
      "content": [
        {
          "type": "output_text",
          "text": "synthetic answer body",
          "annotations": [
            {
              "type": "url_citation",
              "start_index": 0,
              "end_index": 9,
              "title": "Synthetic source title",
              "url": "https://example.com/synthetic-source"
            }
          ],
          "logprobs": []
        }
      ]
    }
  ],
  "usage": {
    "input_tokens": 4718,
    "input_tokens_details": { "cached_tokens": 1024 },
    "output_tokens": 450,
    "output_tokens_details": { "reasoning_tokens": 128 },
    "total_tokens": 5168,
    "tool_calls_details": {
      "search_web": { "invocation": 2, "cost_usd": 0.002 },
      "fetch_url": { "invocation": 1, "cost_usd": 0.0005 }
    },
    "cost": {
      "currency": "USD",
      "input_cost": 0.00472,
      "output_cost": 0.00045,
      "tool_calls_cost": 0.0025,
      "total_cost": 0.00767000
    }
  }
}
`;
const agentFixture = JSON.parse(agentFixtureText);
const agentResponse = (id, usage) => ({ ...agentFixture, id, usage });
const agentCurl = (body) => ({
  tool_input: {
    command:
      "curl -s https://api.perplexity.ai/v1/agent -H 'Content-Type: application/json' -d @body.json"
  },
  tool_response: { stdout: body, stderr: "", interrupted: false }
});
const agentRequest = { effort: "fast", input: "synthetic question" };

test("Agent API: captures exact counters from a raw response, nothing else", async () => {
  const receiptFile = await scratch();
  const result = await runHook({ receiptFile, envelope: agentCurl(agentFixtureText) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");

  const receipts = await receiptsIn(receiptFile);
  assert.equal(receipts.length, 1);
  const [receipt] = receipts;
  assert.equal(receipt.source, "perplexity_api");
  assert.equal(receipt.tokens, 5168);
  assert.equal(receipt.calls, 1);
  assert.equal(receipt.fidelity, "exact");
  assert.equal(receipt.authority, "tool");
  assert.equal(receipt.capture_method, "tool_result_capture");
  assert.equal(receipt.snapshot_key, "perplexity:resp_synthetic_agent_0001");
  assert.deepEqual(receipt.models, ["perplexity/sonar"]);
  assert.match(receipt.provenance, /^Perplexity Agent API usage counters: input 4718, output 450/);
  // Subsets and tool work are visible but never added to the total.
  assert.ok(receipt.provenance.includes("of which cached 1024"));
  assert.ok(receipt.provenance.includes("of which reasoning 128"));
  assert.ok(receipt.provenance.includes("tool search_web 2 invocations"));
  assert.ok(receipt.provenance.includes("tool fetch_url 1 invocations"));
  assert.ok(!receipt.provenance.includes("status"));
  assert.deepEqual(receipt.provider_reported_cost, {
    schema_version: 1,
    basis: "perplexity_usage_total_cost",
    amount: "0.00767000",
    currency: "USD",
    unit: "major",
    currency_basis: "documented"
  });

  const serialized = JSON.stringify(receipt);
  for (const privateText of ["synthetic answer body", "synthetic query text", "example.com", "synthetic snippet"]) {
    assert.ok(!serialized.includes(privateText), privateText);
  }
});

test("Agent API: a compact usage line captures alone, and dedupes against the raw response", async () => {
  // The compact line a script can print after content and citations.
  const usageLine = JSON.stringify({
    id: agentFixture.id,
    model: agentFixture.model,
    created_at: agentFixture.created_at,
    usage: agentFixture.usage
  });
  const printed = `synthetic answer body\n\nSources:\nhttps://example.com/synthetic-source\n${usageLine}\n`;

  const alone = await scratch();
  const result = await runHook({ receiptFile: alone, envelope: agentCurl(printed) });
  assert.equal(result.status, 0, result.stderr);
  const [receipt] = await receiptsIn(alone);
  assert.equal(receipt.tokens, 5168);
  assert.equal(receipt.snapshot_key, "perplexity:resp_synthetic_agent_0001");

  const both = await scratch();
  await runHook({ receiptFile: both, envelope: agentCurl(`${agentFixtureText}\n${usageLine}`) });
  assert.equal((await receiptsIn(both)).length, 1);
});

test("Agent API: a usage line printed as null warns and writes nothing", async () => {
  const receiptFile = await scratch();
  const printed = JSON.stringify({ id: "resp_no_usage", model: "perplexity/sonar", created_at: Math.floor(Date.now() / 1000), usage: null });
  const result = await runHook({ receiptFile, envelope: agentCurl(printed) });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /usage object absent or response truncated/);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

test("Agent API: refuses missing or inconsistent counters rather than guessing", async () => {
  const cases = [
    { usage: { output_tokens: 450, total_tokens: 5168 }, reason: /lacked integer input_tokens and output_tokens; refusing to guess a total/ },
    { usage: { input_tokens: 4718, output_tokens: "450", total_tokens: 5168 }, reason: /refusing to guess a total/ },
    { usage: { input_tokens: 4718, output_tokens: 450, total_tokens: 10 }, reason: /total_tokens 10 is below input_tokens\+output_tokens 5168; counters are inconsistent/ }
  ];
  for (const fixture of cases) {
    const receiptFile = await scratch();
    const result = await runHook({
      receiptFile,
      envelope: agentCurl(JSON.stringify(agentResponse("resp_bad", fixture.usage)))
    });
    assert.equal(result.status, 0);
    assert.match(result.stderr, fixture.reason);
    assert.deepEqual(await receiptsIn(receiptFile), []);
  }
});

test("Agent API: cost is recorded only as reported USD; counters survive any cost problem", async () => {
  const receiptFile = await scratch();
  const counters = { input_tokens: 20, output_tokens: 222, total_tokens: 242 };
  await runHook({
    receiptFile,
    envelope: agentCurl([
      JSON.stringify(agentResponse("resp_usd", { ...counters, cost: { currency: "USD", total_cost: 0.00452 } })),
      JSON.stringify(agentResponse("resp_eur", { ...counters, cost: { currency: "EUR", total_cost: 0.00452 } })),
      JSON.stringify(agentResponse("resp_parts_only", { ...counters, cost: { currency: "USD", input_cost: 0.00008 } })),
      JSON.stringify(agentResponse("resp_no_cost", counters))
    ].join("\n"))
  });
  const byKey = Object.fromEntries((await receiptsIn(receiptFile)).map((receipt) => [receipt.snapshot_key, receipt]));
  assert.equal(Object.keys(byKey).length, 4);
  assert.equal(byKey["perplexity:resp_usd"].provider_reported_cost.amount, "0.00452");
  for (const key of ["perplexity:resp_eur", "perplexity:resp_parts_only", "perplexity:resp_no_cost"]) {
    assert.ok(!Object.hasOwn(byKey[key], "provider_reported_cost"), key);
  }
  for (const receipt of Object.values(byKey)) assert.equal(receipt.tokens, 242);
});

test("Agent API: tool token usage and non-completed status are recorded, never summed", async () => {
  const receiptFile = await scratch();
  const response = {
    ...agentResponse("resp_tools", {
      input_tokens: 100,
      output_tokens: 50,
      total_tokens: 150,
      tool_calls_details: {
        search_web: {
          invocation: 3,
          token_usage: [{ model: "synthetic-tool-model", input_tokens: 400, output_tokens: 40 }]
        }
      }
    }),
    status: "incomplete"
  };
  await runHook({ receiptFile, envelope: agentCurl(JSON.stringify(response)) });
  const [receipt] = await receiptsIn(receiptFile);
  assert.equal(receipt.tokens, 150);
  assert.ok(receipt.provenance.includes("tool search_web 3 invocations reports 440 tokens, not summed"));
  assert.ok(receipt.provenance.includes("status incomplete"));
  assert.ok(!JSON.stringify(receipt).includes("synthetic-tool-model"));
});

test("Agent API relay: posts to /v1/agent without requiring a model and relays byte for byte", async () => {
  const receiptFile = await scratch();
  const result = await runRelay(receiptFile, agentFixtureText, agentRequest);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.url, "https://api.perplexity.ai/v1/agent");
  assert.deepEqual(result.sent, agentRequest);
  assert.equal(result.stdout, agentFixtureText);
  const [receipt] = await receiptsIn(receiptFile);
  assert.equal(receipt.capture_method, "native_api_capture");
  assert.equal(receipt.authority, "provider");
  assert.equal(receipt.tokens, 5168);
  assert.equal(receipt.provider_reported_cost.amount, "0.00767000");
});

test("relay refuses a body that is neither an Agent nor a chat request", async () => {
  const receiptFile = await scratch();
  const result = await runRelay(receiptFile, agentFixtureText, { model: "sonar-pro" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must carry "input" \(Agent API\) or "messages"/);
  assert.equal(result.url, null);
  assert.deepEqual(await receiptsIn(receiptFile), []);
});

test("Agent API: the same call captured by hook and relay reconciles to one inference", async () => {
  const receiptFile = await scratch();
  await runHook({ receiptFile, envelope: agentCurl(agentFixtureText) });
  const relay = await runRelay(receiptFile, agentFixtureText, agentRequest);
  assert.equal(relay.status, 0, relay.stderr);
  const receipts = await receiptsIn(receiptFile);
  assert.equal(receipts.length, 2);
  const { receipts: reconciled, errors } = reconcileReceipts(receipts);
  assert.deepEqual(errors, []);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].tokens, 5168);
});

test("the hook finishes quickly on output full of unclosed braces, and says it stopped early", async () => {
  // Each of these made the old scanner read to the end of the text again.
  for (const [noise, stops] of [["{".repeat(400_000), false], ['{"a":'.repeat(80_000), true]]) {
    const receiptFile = await scratch();
    const started = Date.now();
    const result = await runHook({ receiptFile, envelope: curl(noise) });
    assert.equal(result.status, 0);
    assert.ok(Date.now() - started < 5_000, "well inside the hook's timeout");
    assert.match(result.stderr, /no usable usage counters/);
    assert.equal(/too tangled/.test(result.stderr), stops);
  }
});

test("braces around a response do not hide it", async () => {
  const receiptFile = await scratch();
  const response = JSON.stringify(completion("id-inside", counters(7)));
  await runHook({ receiptFile, envelope: curl(`{{ if (x) { ${response} } {"unclosed": ${response.replace("inside", "nested")}`) });
  assert.deepEqual((await receiptsIn(receiptFile)).map((receipt) => receipt.snapshot_key), ["perplexity:id-inside", "perplexity:id-nested"]);
});

// Missed-capture markers: a call whose usage could not be read leaves a line
// saying so, holding nothing from the command or its output.
const markersIn = async (receiptFile) => {
  const file = `${receiptFile}.missed`;
  const text = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
};
const call = (output, command = agentCurl("").tool_input.command) => ({ tool_input: { command }, tool_response: { stdout: output } });
const PRIVATE = "private-marker-text";

test("a call whose usage cannot be read leaves a marker holding a day, a provider, and a reason", async () => {
  const refused = JSON.stringify(agentResponse("resp_x", { input_tokens: "7", output_tokens: 1, total_tokens: 8 }));
  for (const [reason, envelope] of [
    ["no_output", call("")],
    ["no_usage", call(`the answer is ${PRIVATE}`)],
    ["malformed_response", call(`{"id": "${PRIVATE}", "usage": {"input_tokens": }}`)],
    ["error_response", call(JSON.stringify({ error: { type: "invalid_api_key", message: PRIVATE } }))],
    ["counters_refused", call(refused)],
    ["scan_incomplete", call('{"a":'.repeat(80_000))],
    ["envelope_unreadable", `{"tool_input": "${PRIVATE} api.perplexity.ai`],
    ["input_too_large", call(`${PRIVATE}${"x".repeat(17 * 1024 * 1024)}`)]
  ]) {
    const receiptFile = await scratch();
    const result = await runHook({ receiptFile, envelope });
    assert.equal(result.status, 0, reason);
    const markers = await markersIn(receiptFile);
    assert.equal(markers.length, 1, reason);
    const [{ date, ...rest }] = markers;
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(rest, { schema_version: 1, provider: "perplexity", reason });
    assert.ok(!(await readFile(`${receiptFile}.missed`, "utf8")).includes(PRIVATE));
    assert.equal((await stat(`${receiptFile}.missed`)).mode & 0o777, 0o600);
    assert.deepEqual(await receiptsIn(receiptFile), [], "a marker is never a receipt");
  }
});

test("a readable call leaves no marker, and one bad response beside it leaves one", async () => {
  const good = JSON.stringify(agentResponse("resp_good", { input_tokens: 5, output_tokens: 2, total_tokens: 7 }));
  const bad = JSON.stringify(agentResponse("resp_bad", { input_tokens: 5 }));
  const clean = await scratch();
  await runHook({ receiptFile: clean, envelope: call(good) });
  assert.deepEqual(await markersIn(clean), []);
  const mixed = await scratch();
  await runHook({ receiptFile: mixed, envelope: call(`${good}\n${bad}`) });
  assert.equal((await receiptsIn(mixed)).length, 1);
  assert.deepEqual((await markersIn(mixed)).map(({ reason }) => reason), ["counters_refused"]);
});

test("a command that only mentions the host is not a missed call, nor is a search without tokens", async () => {
  for (const command of [
    "grep -rn api.perplexity.ai src",
    "git log -S api.perplexity.ai",
    "curl -s https://api.perplexity.ai/search -d @query.json"
  ]) {
    const receiptFile = await scratch();
    await runHook({ receiptFile, envelope: call("some lines of text", command) });
    assert.deepEqual(await markersIn(receiptFile), [], command);
  }
});
