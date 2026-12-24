// The limits the capture relays share, against a loopback server.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import test from "node:test";
import { relayBody, relayRequest } from "../scripts/lib/relay-request.js";

const withServer = async (handler, work) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    await work(new URL(`http://127.0.0.1:${server.address().port}/`));
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
};
const sink = () => {
  const chunks = [];
  const output = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
  return { output, text: () => Buffer.concat(chunks).toString() };
};
const body = Buffer.from("{}");

test("a server that never answers is dropped, not waited on forever", async () => {
  await withServer(() => {}, async (url) => {
    await assert.rejects(relayRequest(url, { headers: {}, body, idleMs: 100 }), { code: "ETIMEDOUT" });
  });
});

test("a response that goes silent part way is an error, not a short answer", async () => {
  await withServer((request, response) => { response.write("partial"); }, async (url) => {
    const response = await relayRequest(url, { headers: {}, body, idleMs: 100 });
    await assert.rejects(relayBody(response, { output: sink().output }));
  });
});

test("a response over the buffer limit is relayed whole and reported as unread", async () => {
  await withServer((request, response) => response.end("x".repeat(5000)), async (url) => {
    for (const [maxBytes, read] of [[5000, 5000], [4999, null]]) {
      const { output, text } = sink();
      const bytes = await relayBody(await relayRequest(url, { headers: {}, body }), { maxBytes, output });
      assert.equal(text().length, 5000);
      assert.equal(bytes?.length ?? null, read);
    }
  });
});
