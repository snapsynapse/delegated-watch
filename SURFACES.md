# Surfaces
Every place delegated work happens, and what can be recovered from each. This file is the authoritative list; the home page links it from the FAQ.
A surface is where the interaction happened. A provider is whose model answered. They are separate dimensions: an IDE extension is a surface, and the model behind it is a provider. One provider reaches you through several surfaces, and one surface routes to several providers.
## Supported services
Every agentic surface this project knows about, in one list: what ships, what was not built and how it could be, where no counter was found, and what can never be counted. The target was every surface; this list says honestly where the release stands against it. The detailed register further down gives the recovery state and evidence for each source id.

Status:
- **Ships**: an extractor, estimator, or capture is in this release. Run it now.
- **Not built**: the evidence is known to exist and the method is decided, and no reader was written. `ROADMAP.md` says where to start.
- **No counter found**: no script-readable counter had been found when work stopped. Evidence that one exists moves the row to Not built.
- **Not recoverable**: checked, and the surface keeps no usage anywhere a client can read.
- **Not countable**: no extractor can recover a token figure, for the structural reasons below.

Verification, for rows that ship. Only the first level means this release has counted someone's actual usage:
- **Real data**: this release was run against real stores, exports, or a live service, and its figures matched: day by day against an independently tested version, or call by call against the counters the service itself returned.
- **Parity**: given identical inputs, this release produces the same receipts as a version that runs against the live service, but this release has not itself been run against the live service.
- **Tool's own code**: the format was read from the tool's own recording code or schema on a real install, but that install held no usage to count, so the counting has not been checked against real usage.
- **Synthetic**: tested only against synthetic fixtures.

The Checked column gives the date of the last such run and the version of the tool it was run against. A reader goes stale silently when its tool changes how it records usage, so an old date is a reason to check again before trusting the row, and an empty cell means the row has never been run against a real install. "The 2026-12-24 check" below says what was run and what it found.

Every verification was on macOS. Windows and Linux store locations follow each tool's documented conventions and are untested; `README.md` states the supported platforms. A surface marked Not built must be installed and tested before it ships, per `ROADMAP.md`.

### Coding agents and CLIs

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Claude Code | Local transcripts, `npm run extract:claude-code` | Exact; sub-agent output is a floor on sessions from June to October 2026 | Ships | Real data | 2026-12-24, Claude Code 2.1.358 |
| Codex CLI and IDE | Local rollout files, `npm run extract:codex` | Exact | Ships | Real data | 2026-12-24, Codex 0.172.0 |
| goose, and the local models it runs | Local usage ledger, `npm run extract:goose` | Exact | Ships | Real data | 2026-12-24, goose 1.62.0, with `--cache-convention exclusive` |
| Gemini CLI | Local chat sessions, `npm run extract:gemini-cli` | Exact | Ships | Tool's own code (0.58.0) | 2026-12-24, Gemini CLI 0.58.0: store read, no reply with token counts |
| Qwen Code | Local chat sessions in Gemini CLI's format, `npm run extract:gemini-cli` | Exact | Ships | Synthetic | |
| GitHub Copilot CLI | Session state, increase at each session end, `npm run extract:copilot-cli` | Exact per session | Ships | Tool's own code (SDK 1.0.73) | 2026-12-24: no session store on the machine |
| OpenCode | Local session store under its data directory | Exact | Not built | | |
| Amp | Local thread store | Exact | Not built | | |
| Factory Droid | Local session logs | Exact | Not built | | |
| Kimi CLI | Local session logs | Exact | Not built | | |
| Grok Build CLI | Local session logs | Exact | Not built | | |
| Crush, Aider, Warp, Kiro | No persisted per-request counter found | Unassessed | No counter found | | |

### Editors and editor extensions

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Cline | Extension task counters, `npm run extract:vscode-agents` | Exact | Ships | Real store read; not yet counted, because most of its records fit both cache conventions, so the total depends on a `--token-convention` choice and nothing independent says which is right | 2026-12-24: 3 tasks, 117 requests, 109 undecided |
| Kilo Code | Extension task counters, `npm run extract:vscode-agents` | Exact | Ships | Real data | 2026-12-24 |
| Snapdev | Extension task counters, `npm run extract:vscode-agents` | Exact | Ships | Real data | 2026-12-24, with `--token-convention inclusive` |
| Roo Code | Extension task counters, `npm run extract:vscode-agents` | Exact | Ships | Synthetic | |
| Those four inside VS Code Insiders, VSCodium, Cursor, and Windsurf | The same task counters, read from each editor | Exact | Ships | Synthetic | |
| Cursor's own chat and agent | Local history database, `npm run extract:cursor` | Exact as Cursor reports it | Ships | Tool's own code (3.17.21) | 2026-12-24: database read, no messages |
| Zed agent | Local thread database, dated by thread creation, `npm run extract:zed-agent` | Exact per thread | Ships | Tool's own code (1.20.2) | 2026-12-24: database read, no threads |
| GitHub Copilot Chat in VS Code | No token counts are kept on disk | None | Not recoverable | Checked on a real install | |
| Google Antigravity | Local conversations, stored as protobuf without a published schema | Unassessed | No counter found | | |
| Windsurf's own agent, Continue, JetBrains AI Assistant and Junie | No persisted per-request counter found | Unassessed | No counter found | | |

### Desktop and chat apps

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Claude desktop app, agent sessions | Local session stores, `npm run extract:claude-code` | Exact | Ships | Real data | 2026-12-24 |
| claude.ai and Claude Design | Account data export, `npm run estimate:claude-chat` | Estimated, a floor | Ships | Real data | 2026-12-24, export dated 2026-07-27 |
| ChatGPT | Account data export, `npm run estimate:chatgpt` | Estimated | Ships | Real data | 2026-12-24, export dated 2026-07-27 |
| Gemini app, Grok, Perplexity, Microsoft Copilot, Meta AI, NotebookLM | Exports and session history, with no counter found | Dates only | No counter found | | |

### Hosted APIs and gateways

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Anthropic API | Admin Usage Report, `npm run extract:claude-api`, held for a reconciliation verdict | Exact | Ships | Real data | 2026-12-27, tokens only |
| OpenAI API | Organization Usage API, `npm run extract:openai-api` | Exact | Ships | Real data | 2026-12-27, tokens only |
| Perplexity API | Counters captured from each response, the Claude Code hook or `npm run perplexity:capture` | Exact | Ships | Parity | |
| TypeSafe API | Counters captured from each response, the same hook or `npm run typesafe:capture` | Exact | Ships | Parity | |
| OpenRouter | Per-call through `npm run openai-compatible:capture`; account-wide through its usage API | Exact | Ships per call; account-wide Not built | Synthetic | |
| xAI, Mistral, DeepSeek, Groq, Together, and other OpenAI-compatible APIs | Usage object in each response, `npm run openai-compatible:capture` | Exact | Ships | Synthetic | |
| Gemini API, Vertex AI, AI Studio | Usage metadata in each response; Cloud billing export | Exact where a counter exists | Not built | | |
| Azure OpenAI | Usage object in each response; Azure Monitor metrics | Exact for consumption | Not built | | |
| Amazon Bedrock | Usage in each response; CloudWatch metrics | Exact for consumption | Not built | | |
| LiteLLM, Helicone, Langfuse | Request-level records in the gateway's own store | Exact for what was routed through them | Not built | | |

### Local model runners

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Ollama | Counters relayed through `npm run ollama:capture` | Exact | Ships | Real data | 2026-12-24, Ollama 0.40.25, one call |
| LM Studio, llama.cpp server, vLLM, MLX server | Usage object in each OpenAI-compatible response, `npm run openai-compatible:capture` | Exact | Ships | Synthetic | |

### Seat-metered assistants, and what nothing can count

| Surface | Evidence, and how to run it | Fidelity | Status | Verification | Checked |
|---|---|---|---|---|---|
| Microsoft 365 Copilot, Amazon Q, Gemini Code Assist | Seat and activity analytics, no token counts | Dates only | No counter found | | |
| Provider-side search and research steps; image and video generation; deleted logs | Nothing a client can read | None | Not countable | | |

### The 2026-12-24 check
Every shipped local reader was run with `--dry-run` on one Mac holding about two years of real use, and each result was compared day by day with a separately maintained and separately tested record of the same machine. A dry run reads the stores and writes no receipts.

| Reader | Days compared | Result |
|---|---|---|
| Claude Code | 170 | Equal on every day |
| Claude desktop agent sessions | 26 | Equal on every day |
| Codex | 187 | Equal on 117. Higher on 55, by the remote compactions this release counts and the other record did not yet. Lower on 15, all of them days whose rollouts have since been deleted |
| goose | 7 | Equal on 6 with `--cache-convention exclusive`; the seventh differs by 32 tokens that came through the Ollama capture, not goose |
| Snapdev | 171 | Equal on every day with `--token-convention inclusive` |
| Kilo Code | 1 | Equal |
| ChatGPT export | 424 | Equal on every day |
| claude.ai export | 185 | Equal on every day |
| Claude Design export | 1 | Equal |
| Ollama capture | one call | The receipt held 564 tokens, the sum of the 562 prompt and 2 output tokens Ollama returned, and none of the prompt or the reply |
| Anthropic usage report | 83 | Run live on 2026-12-27 from 2026-06-01, without the cost report. Equal on 82 days. The 83rd is a day the other record leaves out by a reviewed exclusion |
| OpenAI usage report | 3 | Run live on 2026-12-27 from 2026-06-01, without the cost report. Equal on all 3 days that held usage |

One thing the check found that no reader can repair. Claude Code wrote many sub-agent requests before they finished and never updated them. On the store checked, 3,560 of 17,230 sub-agent requests never recorded a stop reason, against 14 of 98,041 on the main thread, and every one of them falls between June and October 2026; none appears in November or December. Their recorded output was 44,538 tokens, where finished sub-agent requests of the same visible size suggest roughly 3.6 million. Input and cache counts are unaffected. For those months Claude Code's sub-agent output is a floor, and the same is true of any tracker reading the same transcripts.

What the same run could not establish:
- Gemini CLI, Cursor and Zed are installed and their stores were read, but none held usage with token counts, so their counting is still unchecked.
- Copilot CLI, Qwen Code and Roo Code are not installed on that machine.
- Cline's store was read, but 109 of its 117 requests fit both cache conventions. The reader refuses to choose, which is correct, and no second source says which convention is right.
- The Perplexity and TypeSafe captures were not run for this check. Each needs a live call to its service.
- The two usage reports were read for tokens only. The cost report each can also read was not checked.
- The OpenAI reader refused to run until an account binding was added to `config/openai-reconciliation.json`, as designed. The check supplied one from outside the repository.
- goose and Snapdev matched under one convention each. The right convention depends on the provider behind the tool, so another install may need the other.

On 2026-12-31 the Claude Code and Codex readers were also run against fixtures published by someone else: the twelve Claude Code and Codex logs in usagebench 0.2.8 (`github.com/logwright/usagebench`, commit `edfd9c4`), nine cut from real sessions and three synthetic. Tokens, calls, output, cache reads, and cache writes matched on all twelve. One of them, a forked Codex session whose parent is not in the set, is counted in full and marked incomplete, as designed.

To repeat the check on your own machine, run each reader's command from the tables above with `--dry-run` and compare its daily totals with what the tool itself reports.

If you use a surface that is missing here, open an issue naming it. If you have established what it exposes, a pull request that adds the row with its evidence is better still. A row moves to Real data only when this release is run against a real store and matched; a report of that from anyone who uses the surface is welcome.
## The four recovery states
A surface is not simply queryable or not. The record distinguishes four states, because collapsing them is how a dashboard ends up reporting absence as zero.
| State | What exists | How it lands in the dataset |
|---|---|---|
| Exact | The surface exposes an authoritative token counter an extractor can read | A row with `fidelity: exact`, carrying token and call counts |
| Estimated | No counter, but the content needed to reconstruct one survives | A row with `fidelity: estimated`, carrying tokens and no call count |
| Dates only | Activity is evidenced, but nothing supports a token figure | A `known-activity` surface bound, never a dataset row. Bounds do not imply coverage |
| Unrecoverable | Nothing survives that any client can read | Absent. Not a zero, not an estimate, not a bound |
A surface can move between states. A provider adding a usage endpoint moves it up; a retention policy deleting logs moves it down, retroactively, for the window the policy covered.
## What decides the state
Four questions, in order. The first "no" sets the ceiling.
1. Does a counter exist anywhere a client can read, in a response body, a usage endpoint, a local transcript, or an export? No counter means Exact is out.
2. Does that counter survive? A figure shown once in a UI and never persisted is not recoverable evidence.
3. Does the content survive well enough to reconstruct a count? Text an extractor can re-tokenize supports Estimated; rendered output without model identity does not.
4. Does anything at all mark that the work happened, a file timestamp, a session index, an export manifest? If yes, the surface is Dates only rather than Unrecoverable.
## Classes that are never token-countable
These are structural, not gaps waiting on an extractor. They are restated from `README.md` because they bound what any complete record can claim.
- Provider-side web search and research steps. They run inside the provider's infrastructure mid-response. The client receives a per-call marker, never a token count.
- Image and video services billed per generated asset. There is no token counter to capture, because tokens are not the billing or accounting unit.
- Consumer chat surfaces that expose no counter at any layer. Some return rendered text only, with no usage figure in any response a client can read.
- Local inference not routed through a capture. A model run directly, through a desktop app, or through a third-party client passes through no wrapper that reads its counters.
- Deleted or rotated logs. Once retention or a reinstall removes a transcript, the counters it held exist nowhere else.
## The surface register
Status column meanings, strongest first. **Shipped**: an extractor or capture is in this release. **Documented**: the dedupe convention is specified in `DATA_CONTRACT.md` and an extractor can be written against it. **Reported**: secondary research says what the surface exposes, and nobody here has confirmed it against the product. **Recognized**: the dashboard has a label for the source id and the repository asserts nothing at all. **Structural**: a class above applies and no extractor can change it.
Reported and Recognized are both open questions, differing only in whether anything has been read about the surface. A Reported row carries a date, because vendor reporting changes and a claim about it goes stale without announcing itself. Neither is a claim of queryability.
### The second axis: where the counter comes from
Recovery state says whether a figure can exist. It does not say how much to trust it. The receipt schema's `authority` field carries that separately, as `provider`, `tool`, `reconstructed`, or `estimated`, and evidence precedence runs in that order. Five sources can all be `exact` and still not be equally authoritative:
- A **provider's own response**, returning usage alongside the completion and read by the script that made the request. Highest authority, and the only one that is contemporaneous with the request.
- A **provider's response as a command printed it**, which is what the Claude Code hook sees. Recorded as `tool`: the counter is exact, but nothing proves the printed text came from the provider.
- A **cloud billing or service telemetry export**, authoritative for consumption and usually coarser than one request.
- A **gateway or observability record**, authoritative for everything that traversed it and silent about everything that did not.
- A **client-side reconstruction**, re-tokenizing content the surface never counted. Honest as an estimate, never as a provider figure.
The dashboard's source mix shows this axis: each source is tagged with the authorities its tokens rest on, and one sentence gives the share of all shown tokens resting on a provider's counter, a tool's counter, a reconstruction, or an estimate.
| Source id | Surface | Best achievable state | Status | Basis |
|---|---|---|---|---|
| `ollama` | Local inference relayed through the shipped capture | Exact | Shipped | `scripts/ollama-capture.mjs`; counters come from the response, one receipt per call |
| `claude_code`, `claude_cowork` | Claude Code and desktop agent sessions, local transcripts | Exact | Shipped | `DATA_CONTRACT.md` dedupe key `requestId`, latest timestamp wins, zeroed copies ignored |
| `perplexity_api` | Perplexity API, captured at call time | Exact | Shipped | `scripts/perplexity-capture.mjs`; counters from each Agent API or older chat/completions response, deduped by the response's own id, so a call captured twice counts once |
| `typesafe_api` | TypeSafe API, captured at call time | Exact | Shipped | `scripts/typesafe-capture.mjs`; no request id is exposed ([System One response schema](https://docs.typesafe.ai/api/system-one.md), checked 2026-11-24), so receipts key on a SHA-256 of the canonical response |
| generic | Any source exposing a cumulative snapshot | Exact | Documented | `DATA_CONTRACT.md` `snapshot_key` dominance rules |
| `claude_api`, `openai_api` | Organization usage reports for hosted provider APIs | Exact | Shipped | `scripts/extract-claude-api.js` and `scripts/extract-openai-api.js`; provider authority and account-labeled receipts. A report covers every client using the organization's keys, so both extractors quarantine it until a human reconciliation decision establishes whether it is additive. Anthropic currently has one global reconciliation mode; OpenAI binds each decision and display alias to one unique stable non-secret organization scope. Aggregate equality alone does not establish overlap |
| n/a | Gemini, Vertex, xAI APIs | Exact | Reported (2026-09-22) | Secondary research: per-request usage metadata. No source id yet |
| n/a | Azure OpenAI, Bedrock | Exact for consumption, coarser per request | Reported (2026-09-22) | Secondary research: cloud billing and service telemetry are authoritative for consumption; per-request token detail generally needs client-side or gateway instrumentation |
| n/a | Gateways and observability layers: LiteLLM, OpenRouter, Helicone, Langfuse | Exact for everything that traversed them | Reported (2026-09-22) | Secondary research: request-level records with a stable identity, covering every provider behind the layer and nothing that bypassed it. Highest-yield extractor target per `ROADMAP.md` item 5 |
| `codex` | Codex CLI and IDE | Exact | Shipped | `scripts/extract-codex.js`; cumulative token_count snapshots per rollout, plus remote compactions from `token_usage_record` |
| `cline`, `roo_code`, `kilo`, `snapdev` | Cline-family VS Code agent extensions | Exact | Shipped | `scripts/extract-vscode-agents.js`; settled api_req_started counters per task, convention decided per record |
| `chatgpt`, `claude_chat`, `claude_design` | Consumer chat products with a content export | Estimated | Shipped | `scripts/estimate-chatgpt.js` and `scripts/estimate-claude-chat.js`; four characters per token over the exported content. No counter exists, and re-sent context is not modeled, so each is a floor |
| `gemini`, `grok`, `perplexity_chat` | Consumer chat products | Dates only, pending evidence of a counter | Reported (2026-09-22) | Secondary research: consumer subscriptions generally report quotas, message windows, or credits rather than authoritative token totals. That makes Dates only the working assumption and Exact the claim requiring evidence, which inverts the burden of proof for this row group. Unconfirmed per product |
| n/a | Seat-metered assistants: GitHub Copilot, Microsoft 365 Copilot, Amazon Q, Gemini Code Assist | Dates only | Reported (2026-09-22) | Secondary research: admin analytics report seats, active users, and feature usage. Underlying token counts are generally not exposed to a subscriber |
| `qwen_local`, `llama_local`, `gemma_local`, `deepseek_local`, `devstral_local`, `gpt_oss` | Local models | Exact when run through goose or relayed through a capture, otherwise Unrecoverable | Shipped for goose and Ollama | The state is decided by whether the call passes through a capture, not by the model. llama.cpp, LM Studio, MLX, and vLLM each expose per-call counters and none has a capture yet |
| n/a | Provider-side search and research steps | Unrecoverable | Structural | Per-call marker only |
| n/a | Image and video generation services | Unrecoverable | Structural | No token accounting unit |
| n/a | Deleted or rotated logs | Unrecoverable | Structural | Evidence destroyed |
### Reading this table honestly
Every Reported and Recognized row is an open question, not a promise. A Reported row rests on secondary research about a vendor, which is the weakest evidence this file admits: it is what someone published about the product, not what anyone here observed it do. Every reader the repository ships has a Shipped row, and no other reader exists. Adding a row's extractor requires a verified dependency closure against the store it reads and a test proving that an absent source reads as unavailable rather than as a measured zero, which is the requirement in `CONTRIBUTING.md`. Until that exists, the surface contributes nothing and the dataset says so by leaving it out.
Hosted and external execution remains bounded by the meter that produced the evidence. An organization report sees calls made with that organization's keys, a gateway sees only traffic routed through it, and a local capture sees only calls that passed through the capture. None of those receipts proves that every external or hosted route used by a person was observed.
If you verify a surface's real behavior, open a pull request that moves its row and cites how you established it. A row promoted without evidence is the failure this project exists to prevent.
## Adding a surface
1. Establish which state the surface can reach, using the four questions above.
2. Write the extractor read-only and idempotent against the store it reads, per invariant 9 in `INTENT.md`.
3. Key its receipts so the reconciliation rules apply, per the dedupe table in `DATA_CONTRACT.md`.
4. Prove that an unreadable source is classified, not swallowed: does not exist and cannot be read are different findings, and only the first is evidence of absence.
5. Add the source id to the dashboard's label map, and move its row here with the basis that justifies it.
