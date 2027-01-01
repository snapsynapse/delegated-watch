# Delegated.watch

[![Project Status: Inactive – The project has reached a stable, usable state but is no longer being actively developed; support/maintenance will be provided as time allows.](https://repostatus.org/badges/latest/inactive.svg)](https://repostatus.org/#inactive)
A local-first record of the work you delegate to AI models, counted in tokens, that refuses to lower a committed number without a stated reason and is honest about what it cannot see.
Tokens here are the units a language model consumes reading and writing text. Not cryptocurrency: there is no blockchain, no supply, no burning in that sense, and no token count is ever converted into money. Not to be confused with delegated.to, a different company.
![Dashboard rendering synthetic demonstration data](docs/screenshot.png)
The dashboard above renders synthetic demonstration data. `npm run dev` serves it from a checkout, as described under "See the dashboard".
## Record
This README is the standing record of the project.
[![Play the video "Delegated Watch: for the record" on YouTube](docs/imgs/legacy-poster.png)](https://youtube.com/watch?v=qkEX_lWx3Dw&list=PLD3ZryqTzRWY&index=20)
[Watch the video](https://youtube.com/watch?v=qkEX_lWx3Dw&list=PLD3ZryqTzRWY&index=20), which tells the same story in 2 minutes 25 seconds. The dashboard in it shows synthetic data. It is number 20 in the [for the record playlist](https://youtube.com/playlist?list=PLD3ZryqTzRWY).
<details>
<summary>Transcript of the video</summary>
<p>AI providers counted our tokens, but each one counted only its own. Delegated Watch put them into one record, kept on our own machine. It was for anyone using more than one AI model. Chat apps, coding agents, hosted APIs and local models went into one daily record, across machines, as far back as the evidence survived.</p>
<p>It started with Nate B. Jones, and a post about building a token burn dashboard. Sam wanted changes: local models counted too, and a history reaching back to the first public LLMs. We couldn't find a tool that did that. So Sam built one, and used it extensively. In September of twenty twenty-six, it became a public repository.</p>
<p>This was the dashboard, filmed with synthetic data. Each square was a day. A dashed square meant no evidence had been recovered, and unknown was never written down as zero. The importer protected that history. In this example, a new receipt tried to cut a recorded day from thirty-six thousand tokens to ten thousand. It was refused, because a falling number usually meant a lost log, not a better count.</p>
<p>Tools from different model families sat side by side, so we could compare usage from one to the next. And each number was marked exact or estimated. It also left the money out: no price table, no budgets, no cost estimates. Sam wanted a record for history and learning, not for billing.</p>
<p>Version one point oh was the final release, at the end of twenty twenty-six. The data format was frozen, and the roadmap became a guide to picking it up again.</p>
<p>When it began, we couldn't find another tool for this. By the end, many others had grown up to meet the need. Sam kept using it, and kept a personal record with it. But it didn't need to be maintained in public any longer. Delegated Watch: many models, one history. For the record.</p>
</details>

- **Status.** Inactive, in the repostatus.org sense: stable, usable, and no longer developed. 1.0.0 is the final planned release.
- **Why it stopped.** When it began, the author could find no other tool that did this. Many have since grown up to meet the need, so it no longer has to be maintained in public. The author still uses it, and any further work on it happens in a private repository. A record kept with it is public at https://sam-rogers.com/ai-usage/.
- **What was finished first.** The release was completed so that the project can be picked up later. The data contract is frozen, `SURFACES.md` lists every reader with the date it was last checked against a real install, and `ROADMAP.md` says what was not built and where to start on each item.
- **Where the code lives.** This repository. Anyone may fork it under the MIT license; nothing here needs the author's permission or involvement.
- **The website.** The project was published at delegated.watch from September 2026. That domain is not being renewed. Once it expires, anything served at that address is not this project and was not written or checked by its author. Do not follow install instructions from it.
- **Reports.** A serious defect may still be fixed as time allows; `SECURITY.md` says how to report one.
## A worked receipt, synthetic
Every identity, date, and count in this section is invented. Nothing here is anyone's measured usage.
A receipt is one source's counters for one day, written by an extractor or a capture tool after scrubbing. This one is the first of four in `fixtures/receipts/day-one.jsonl`, the fixture the demo imports. It is shown as data to read, not as a receipt to import into a record of your own.
Literal
```json
{
  "schema_version": 2,
  "date": "2025-01-04",
  "timezone": "UTC",
  "source": "codex",
  "provider": "openai",
  "surface": "cli",
  "account_alias": "example",
  "origin": "machine/example",
  "snapshot_key": "synthetic:codex:2025-01-04:machine/example",
  "authority": "tool",
  "interval": { "start": "2025-01-04", "end": "2025-01-04" },
  "tokens": 4200,
  "calls": 6,
  "fidelity": "exact",
  "provenance": "synthetic: local tool counter, day one"
}
```
`fidelity: "exact"` classifies the fixture's counter the way a real tool counter would be classified. It does not make these provider-verified numbers.
The same fixture holds a second receipt for that day: a `claude_chat` estimate of 1,800 tokens with no call count. The importer merges both into one daily row. This is the row it writes, captured from the importer itself run over the fixture:
Literal
```json
{
  "date": "2025-01-04",
  "timezone": "UTC",
  "sources": {
    "codex": {
      "tokens": 4200,
      "fidelity": "exact",
      "calls": 6,
      "authority": "tool",
      "by_origin": { "machine/example": 4200 }
    },
    "claude_chat": {
      "tokens": 1800,
      "fidelity": "estimated",
      "authority": "estimated",
      "by_origin": { "account/example-provider": 1800 }
    }
  },
  "total": 6000,
  "driver": "unreviewed",
  "evidence": "imported from local receipts; pending review"
}
```
| Synthetic receipt | What the row records |
|---|---|
| `codex`: 4,200 tokens, 6 calls, exact, from the tool's own counter | `sources.codex`: 4,200 tokens, 6 calls, fidelity `exact`, authority `tool`, attributed to `machine/example` |
| `claude_chat`: 1,800 tokens, no call count, estimated | `sources.claude_chat`: 1,800 tokens, fidelity `estimated`, authority `estimated`, and no `calls` field at all |
| Both, for 2025-01-04 | `total` 6,000, and driver `unreviewed` until someone reviews what the work was |
Each source keeps its own fidelity and records where its counter came from. An exact entry and an estimated one sit side by side, and the total is not an exact measurement because one of its parts is. A count the source never reported stays absent; it is never written as zero. Importing a row does not review it, and a token count says how much the model read and wrote, not how good or how valuable the work was.
This example is synthetic. A real record covers only the supported sources, and only the intervals for which evidence survives.
## Try it on the synthetic fixtures
Install Node 24 (the pinned LTS line) or the verified-compatible Node 26 line. There are no runtime dependencies, so there is no install step. Clone into a fresh directory, separate from any checkout that holds a record of your own. Cloning contacts GitHub; nothing after it reads a provider, an account, or the network.
Literal
```bash
git clone https://github.com/snapsynapse/delegated-watch.git && cd delegated-watch
```
Confirm the running Node version is supported.
Literal
```bash
npm run check:runtime
```
Walk the importer's gates. This runs the real importer against throwaway copies of the synthetic dataset and the fixture receipts, deletes the copies when it finishes, and leaves this checkout's own files untouched.
Literal
```bash
npm run demo:import
```
It prints one line per scenario:
| Synthetic scenario | What the line reports |
|---|---|
| `day-one.jsonl` | Two new rows, 2025-01-04 and 2025-01-05, both with driver `unreviewed` |
| `regression.jsonl` | Refused: an exact claim of 10,000 tokens for 2025-01-02 `codex` would lower the committed 36,327, and the dataset is left as it was |
| `estimated.jsonl` | An estimated `claude_chat` entry joins 2025-01-09 beside two exact sources, and each keeps its own fidelity |
| A receipt dated today, generated at run time | Held back until its Sunday-to-Saturday week is complete in the timezone set in `config/profile.json` |
A scenario that does not behave as expected says so on its line, and the command then exits 1 with a count of how many did not. Exit 0 means all four outcomes occurred. This demonstrates the importer's behavior on fixtures, not any provider's accuracy or any record's completeness.
## See the dashboard
Literal
```bash
npm run dev
```
It prints a loopback address. Open it, and its `/demo/` route for the dashboard, then press Control-C in the terminal to stop. It serves the shipped synthetic dataset, not the rows `demo:import` added, which were deleted with their temporary copies. Nothing is published.
## Three invariants
- Unknown is never zero. A day with no recovered evidence is absent from the dataset entirely, not written in as a zero. A zero-token row is valid only when the source reports positive call activity or measured token components, and the dashboard renders that evidence differently from an absent day.
- The day is not counted until it has ended. A row describes a whole calendar day in the configured timezone. By default the importer holds back the whole Sunday-to-Saturday week in progress and imports it once that week has fully elapsed, so the record ends on the last complete Saturday; `import_weeks: "daily"` in `config/profile.json` holds back only the day in progress.
- A blocked regression is evidence loss, not a correction. The importer refuses to lower an already-committed exact value, because a number that falls usually means the source log disappeared rather than that the original count was wrong; lowering it on purpose requires an explicit flag, a confirmation, and a written reason.
## What this is
A chain of receipts, one deterministic importer, one JSON dataset, and one static page that renders it. An extractor or capture tool reads a provider's own counters and writes a scrubbed receipt carrying a token count, a call count, and a provenance note. The importer merges receipts into a single local-first record, applying gates that keep the record honest as it grows. Nothing here calls out to a server at read time.
## What this is not
- No cost modeling and no price table, by construction, not as a display flag you can turn back on; there is no unit conversion from tokens to a currency anywhere in the schema or the code. Where a provider computes its own charge (Perplexity per call, the Anthropic and OpenAI organization cost reports per day), the local receipt keeps that figure verbatim as provenance; it never enters the dataset or the page.
- No budgets or alerts. Nothing here watches a number and tells you to stop.
- No leaderboard or scoreboard. A day's total is not ranked against anyone else's.
- No backend. The dashboard is a static page built from one JSON file.
- No cloud sync. Receipts and the dataset live on disk and are never uploaded by the tool. Hosted captures send the inference request only to the endpoint the operator selects, and usage extractors make explicitly authorized read-only requests to provider reporting APIs.
- No prompt text ever enters the record. Extractors and captures read only counters, identifiers, and timestamps; the schema has no field for prompt or response content.
## What it cannot see
The full surface register, every source id with the recovery state it can reach and the basis for that classification, is in [SURFACES.md](SURFACES.md). It distinguishes four states rather than two: exact, estimated, dates only, and unrecoverable. The classes below are the structural ones, where no extractor can change the answer.
- Provider-side web search and research steps. These run inside the provider's own infrastructure mid-response, and the client never receives a token count for them, only a per-call marker.
- Consumer chat surfaces that expose no counter. Some hosted chat interfaces return only rendered text, with no usage figure available at any layer a client can read.
- Image and video services without a usage ledger. A service billed per generated asset rather than per token has no token counter to capture in the first place.
- Local inference that is not routed through a capture. A model run directly, through an app, or through a third-party client never passes through a wrapper that reads its counters, so the call leaves no trace here.
- Deleted or rotated logs. Once a transcript or session log is removed by a retention policy or a reinstall, the counters it held cannot be recovered from anywhere else.
## How data flows
Receipt JSONL, written by an extractor or a capture tool, is merged by `npm run import` under the gates described in `DATA_CONTRACT.md`. The result is `public/data/daily-burn.json`, the one dataset file. `npm run build` bakes it into `docs/demo/index.html`, a self-contained page that renders straight from disk, and renders the home page at `docs/index.html` from `src/landing.html`, with `docs/sitemap.xml` beside it. Neither served page is hand-edited, and every public URL either one names comes from `config/site.json`.
The dataset shipped with this candidate is synthetic demonstration data, not anyone's real usage. Regenerate it with `npm run demo:data`, and walk the same importer gates a real receipt would face with `npm run demo:import`.
## Running it on your own record
The goal is that you install this, point it at your own machine and accounts, and see all of your own delegated work: every surface, every provider, as far back as the evidence survives. [SURFACES.md](SURFACES.md#supported-services) keeps the one list of every surface: what ships, how each was verified, what was not built, and what cannot be counted.
One command finds every surface this machine has, imports it, and builds your dashboard:
Literal
```bash
npm run refresh
```
The first run switches this checkout to a record of your own: it creates `config/record.json` and a `record/` directory, both git-ignored, so a clone holding your record cannot publish it by being committed. A different `dir` in that file is accepted only if git ignores it too. From then on every command works on your record instead of the shipped synthetic demo; delete `config/record.json` to go back. Your dashboard is `record/index.html`; open it directly, or run `npm run dev` and visit the address it prints. Run `npm run refresh` again whenever you want it current. `npm run validate` still checks the shipped demo dataset; the import validates your record every time it writes it.
Each extractor reports every store it looks for as read, not found, or unreadable. A store that is not there writes nothing. One that cannot be read, or whose records cannot be counted without a decision from you, is reported as unknown and leaves its previous receipts alone; the rest of the run carries on and the summary says which.
The [guides](guides/README.md) take it from there, one per kind of source:
- [Local agent transcripts](guides/local-agent-transcripts.md): Claude Code, Codex, goose, the VS Code agent extensions, Cursor, Zed, Gemini CLI, and Copilot CLI, and the decisions some of them need from you.
- [Local and OpenAI-compatible captures](guides/local-and-openai-compatible-captures.md): Ollama, LM Studio, llama.cpp, vLLM, MLX, and hosted APIs that speak the chat completions shape.
- [Organization usage reports](guides/organization-usage-reports.md): the Anthropic and OpenAI admin reports, reconciling them with local extractors, and what an unreachable preflight means.
- [Consumer chat exports](guides/consumer-chat-exports.md): claude.ai and ChatGPT usage, estimated from account exports.
- [Perplexity and TypeSafe capture](guides/perplexity-and-typesafe-capture.md): the Claude Code hook and the scripted relays.
- [Reading your record](guides/reading-your-record.md): the decisions the dashboard informs, shown on the synthetic dataset.
- [Commands](guides/commands.md): every `npm run` script, one line each.
For any other source, write receipts to the contract in `DATA_CONTRACT.md` and run `npm run import` against them. Writing an extractor for a service that is not yet supported is covered in `CONTRIBUTING.md`.
## Supported platforms
- **Node.** 24.18 or later on the Node 24 LTS line, which is the pinned line, or Node 26. `npm run check:runtime` refuses any other. There are no runtime dependencies.
- **macOS.** Supported. Every reader checked against a real install was checked here, and `SURFACES.md` dates each check.
- **Linux.** The test suite passes on Ubuntu on both Node lines in CI, against synthetic fixtures. No reader has been run against a real Linux install, so each tool's store location there follows its documentation and is unverified.
- **Windows.** Untested. Nothing runs there in CI, and store locations and path handling are unverified.
- **Browser.** The dashboard is one self-contained static page. A smoke test loads it in Chrome or Chromium where one is installed, and `INTENT.md` records the accessibility scans. No other browser was tested.
The data contract is frozen at 1.0.0. `DATA_CONTRACT.md` says what a later version may change.
## Roadmap
What was not built, where to start on each item, and what has been decided against permanently, is in [ROADMAP.md](ROADMAP.md).
## Status
1.0.0, the final planned release. Its readers, importer, and dashboard are the same code as 0.8.0. The data contract is frozen, the supported platforms are stated as they were tested, and the roadmap is a guide for resuming the work. Read the 0.8.0 upgrade notes in `CHANGELOG.md` before updating from 0.7.0 or earlier: two reader fixes can raise past days. The importer holds back the week in progress by default, and personal records stay local unless their owner elects to publish them.
## Contributing
Development has stopped and no work is scheduled; an archived repository accepts no issues or pull requests at all. A fork is the way to continue it. Ground rules, commit conventions, and what a change to a design invariant requires are in [CONTRIBUTING.md](CONTRIBUTING.md). Report a vulnerability privately as described in [SECURITY.md](SECURITY.md), not in a public issue.
## Attribution
Origin, lineage, and license attribution are recorded in `ATTRIBUTION.md`.
## License
MIT. Copyright Snap Synapse LLC. See [LICENSE](LICENSE).
