# Perplexity and TypeSafe capture
Use this when you call the Perplexity or TypeSafe API. The usage object in each API response is the only count that will ever exist for a call, and it is gone once the response is discarded.
Perplexity publishes no usage endpoint. TypeSafe publishes none either, as of 2026-11-24: the [TypeSafe docs index](https://docs.typesafe.ai/llms.txt) lists the System One and List models endpoints and no usage, billing, or metering endpoint, and usage is returned only in each [System One response](https://docs.typesafe.ai/api/system-one.md) as `usage.input_tokens` and `usage.output_tokens`.
This guide needs your own source: calls to either API. The shipped fixtures do not include one.
## From Claude Code
Register the capture hook once per machine, then restart Claude Code. One hook covers both providers.
Literal
```bash
npm run install:perplexity-hook
```
It edits your Claude Code `settings.json` with a private backup, preserves everything else in it, and refuses a file it cannot parse. Re-running it repoints the existing entry rather than adding a second, so it is safe after moving or re-cloning this repository. Check what is registered:
Literal
```bash
npm run install:perplexity-hook -- --check
```
The hook keeps the counters and never the query or answer. It can only capture what a command printed, so a command that prints just the answer text discards the usage object first. Print the raw response, or at least its `id`, `model`, `created_at` (or `created`), and `usage` fields.
### What the hook will not import by itself
The hook reads whatever a command printed, and any command that mentions the provider's host can print anything, including a saved response or a page someone else wrote. So its receipts carry `tool` authority, not `provider`, and it holds a receipt for review instead of recording it when:
- One call, or all the calls from one command together, report more than 2,000,000 tokens (a limit in the code, not a provider figure).
- A Perplexity response states a `created_at` or `created` time more than 24 hours old or more than 10 minutes ahead.
The hook also reads at most 16 MB of input and stops early on output made of unclosed braces, and says so when it does.
A held receipt goes to `scratch/receipts/perplexity-api.jsonl.held` or `scratch/receipts/typesafe-api.jsonl.held`. The importer never reads those files, and says on every run how many receipts are waiting. To accept one you recognise, move its line to the file of the same name without `.held`. To reject it, delete the line. Check before accepting: once an exact figure is imported, lowering it takes an explicit correction.
### When a call could not be counted
If the hook sees a call and finds no usable counters, it adds a line to `scratch/receipts/perplexity-api.jsonl.missed` or `scratch/receipts/typesafe-api.jsonl.missed` with the day, the provider, and a reason. Every import then says how many calls may be missing, and why. A sudden run of `no_usage` or `counters_refused` usually means a script stopped printing the usage object or the provider changed its response.
A marker never becomes a count. If you still have the response, run it through the hook again or print its usage fields; if you do not, the figure is unknown. Delete the line, or the file, once you have looked. The hook tells a call from a mention by looking for a client such as `curl` in the command, so a script that calls the API without the host in its command line is not seen at all, and an unusual command can be marked by mistake.
## From a script
For scripted calls outside Claude Code, relay a request body through the capture, which returns the response unchanged. The relay reads the response from the provider itself, so its receipts carry `provider` authority. The request body is read from standard input, here a file named `request.json` in the current directory.
Literal
```bash
npm run perplexity:capture < request.json
```
Literal
```bash
npm run typesafe:capture < request.json
```
For Perplexity, a body with `input` goes to the Agent API (`POST /v1/agent`, documented in its [API reference](https://docs.perplexity.ai/api-reference/agent-post), checked 2026-12-23) and needs no `model`. A body with `messages` goes to the older `/chat/completions`, which Perplexity retired on 2026-09-27; its response shape is still read. Cached input, reasoning, and tool tokens are named in provenance and never added to the total.
Receipts are written to `scratch/receipts/perplexity-api.jsonl` and `scratch/receipts/typesafe-api.jsonl`, and the next `npm run refresh` or `npm run import` picks them up.
## How TypeSafe receipts are keyed
A TypeSafe System One response carries no request id and no timestamp, as of 2026-11-24: its [response schema](https://docs.typesafe.ai/api/system-one.md) has only `model`, `answers`, and `usage`. So its receipts key on a SHA-256 of the canonical response, and two byte-identical responses on one day count once.
## What it cannot see
A call whose response was never printed or relayed leaves no count anywhere. Provider-side web search and research steps run inside the provider's infrastructure, and the client receives only a per-call marker for them, never a token count. The state of each hosted API is in [SURFACES.md, hosted APIs and gateways](../SURFACES.md#hosted-apis-and-gateways).
