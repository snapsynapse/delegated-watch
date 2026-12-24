// The outgoing request the capture relays share. A relay passes the response
// through untouched, so its limits protect the relay itself: a connection that
// goes silent is dropped, and a response too large to hold is still relayed
// but not buffered, which leaves its usage unknown rather than guessed.

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

// Silence, not duration: a local model can take many minutes to answer a long
// prompt and sends nothing while it works.
export const RELAY_IDLE_MS = 30 * 60 * 1000;
export const RELAY_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export const relayRequest = (target, { headers, body, idleMs = RELAY_IDLE_MS }) =>
  new Promise((accept, reject) => {
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const outgoing = send(target, {
      method: "POST",
      timeout: idleMs,
      headers: { ...headers, "content-type": "application/json", "content-length": body.length }
    });
    outgoing.once("timeout", () => {
      outgoing.destroy(Object.assign(new Error(`no data for ${Math.round(idleMs / 1000)} seconds`), { code: "ETIMEDOUT" }));
    });
    outgoing.once("response", accept);
    outgoing.once("error", reject);
    outgoing.end(body);
  });

// Writes the response to stdout byte for byte. Resolves to the whole body, or
// to null when it passed the buffer limit; `onBytes` sees every chunk, and a
// caller that reads as it goes can pass `buffer: false`.
export const relayBody = async (response, { onBytes, buffer = true, maxBytes = RELAY_MAX_BUFFER_BYTES, output = process.stdout } = {}) => {
  let chunks = buffer ? [] : null;
  let size = 0;
  for await (const chunk of response) {
    const bytes = Buffer.from(chunk);
    if (!output.write(bytes)) await new Promise((accept) => output.once("drain", accept));
    onBytes?.(bytes);
    size += bytes.length;
    if (chunks && size > maxBytes) chunks = null;
    chunks?.push(bytes);
  }
  return chunks ? Buffer.concat(chunks) : null;
};
