# Privacy
## What enters the record
Each row and each receipt carries only: date, source, tokens, calls, fidelity, an origin alias, a driver category, and a scrubbed evidence phrase describing a work family. Nothing else is retained.
## What never does
Prompts, responses, and transcripts never enter a receipt or the dataset. Conversation or document titles never enter it either; a reviewer may look at one locally, but only a generic description of the review signal is committed. Secrets, credentials, API keys, and auth artifacts never enter it. File paths, account ids, and other customer data never enter it.
## The privacy gate
`npm run privacy:receipts` is a read-only scan across every retained receipt source and every daily label. It fails on secret-shaped strings (provider keys, common platform tokens, JSON Web Tokens, and private key blocks), URLs, local file paths, email addresses, markup, and evidence text longer than a short generic phrase should be. It applies the same patterns to the origin labels in each daily row's `by_origin`, and fails on an origin or machine alias derived from this machine's hostname unless that label was configured or kept on purpose, as described under "Origins and aliases are labels". `npm run refresh` runs it before the import and stops if it finds anything, naming the file and line. It cannot prove that ordinary prose contains no private identity, so scrubbing at the point of capture remains the primary control and the scan is a backstop, not a substitute.
## Missed-capture markers
When a capture hook sees an API call and cannot read its usage, it adds a line to a file beside the receipts, such as `scratch/receipts/perplexity-api.jsonl.missed`. The line exists so that a missing count is reported as unknown instead of passing for a day with no calls. It was reviewed on 2026-12-23 before it was added:
- What it holds: a calendar day, `perplexity` or `typesafe`, a reason from a fixed list in `scripts/lib/missed-capture.js`, and a schema version. The code chooses every value. None is copied from the command or its output.
- What was left out on purpose: the command, the endpoint, the model, the response id or a hash of it, the provider's error text, the time of day, and the machine and origin labels. None is needed to say that a count is missing.
- What it still reveals: that a call to that provider was probably made on that day, and how many went uncounted. A receipt already reveals the first.
- Where it goes: nowhere. It is git-ignored and readable by its owner only. The importer prints a summary and never adds it to the record, the exports, or the page.
- What enforces this: `npm run privacy:receipts` fails on a marker line with any other field or value, without quoting it, and `npm run refresh` runs that check first.
## Who on this machine can read it
New receipts, held receipts, missed-capture markers, and record files are created readable by their owner only, in directories only the owner can open. A receipt file or directory made by 0.6.2 or earlier keeps the mode it had. To close those too, run this from the repository root.

Literal
```bash
find scratch receipts record -exec chmod go-rwx {} + 2>/dev/null
```
## What the public verifiers check, and what they do not
Three checks guard what this repository publishes, and each reports what it did not do as plainly as what it did.
- `npm run verify:candidate` checks every shipped file against a positive inventory and the synthetic dataset against the reserved identities, the `synthetic:` evidence prefix, and the synthetic date range. It always reports a comparison against a real aggregate dataset as passed, failed, or not evaluated. Public CI runs offline and reports not evaluated, which means no comparison happened, not that none was needed. A maintainer comparing against a real record passes `--reference-data PATH` with `--require-reference-data`, and only the number of shared `(date, source, tokens)` triples is ever printed.
- `npm run eval:served` checks the committed served tree. With `public_mode` set to `synthetic`, the mode must be a declared option, `config/site.json` must declare a synthetic dataset, the rows inlined in the built page must equal `public/data/daily-burn.json`, and every inlined row must pass the same synthetic-data rules. It never fetches the deployed site; checking the live deployment is a separate release step.
- `npm run eval:code` refuses a realistic token count written into a comment or an embedded example in shipped code unless the line says it is synthetic, an example, or a documented limit. A failure names the file and line, never the number.
The generated synthetic values are independent of any real record because a fixed seed is their only input, not because of their calendar year: a real record can cover the same dates.
## Origins and aliases are labels
An origin or machine alias in a receipt is a label. It is the one given with `--tag`, or set as `origin` or `machine_alias` in `config/profile.json` or `TOKEN_DASHBOARD_MACHINE_ALIAS`, such as `machine/example`. Where none is set, it is a random label generated on the first run, such as `machine-0a1b2c3d4e/profile-5f6a7b`, and saved in `config/identity.json`, which git ignores. No hostname, username, IP address, or device identifier goes into it. An account alias is the same: a chosen label, not a raw account id or email address.
Keep `config/identity.json`. Deleting it makes the same store look like a new one. A checkout copied to another machine must not take the file along, or two stores will share one label. Several checkouts on one machine can share a label by setting `TOKEN_DASHBOARD_IDENTITY_FILE` to one path.
### Records made by 0.6.2 or earlier
Through 0.6.2 the default origin was the hostname and username, and the default machine alias was a hash of the hostname, which this page wrongly said never happened. If a checkout already holds receipts or a record labelled that way, the first run keeps those labels, because replacing them would make one store look like two and count its days twice. It says so once, and `npm run privacy:receipts` reports how many kept labels it found. Treat such a record as naming your machine and your account on it: do not share its dataset, its detail CSV, or its receipts without replacing those labels in the copy you share. The built page inlines the dataset, so the same applies to `record/index.html`.
## What the built page inlines
The static dashboard build inlines the dataset itself, plus narrow, reduced projections of two supporting configuration files: an interval register, holding timezone and each source interval's start, end, and status only, and an evidence manifest, holding aggregate receipt, request, and coverage counts only. Neither projection carries evidence text, request identity, correlation hashes, snapshot keys, or account or machine aliases.
## The dev server
`npm run dev` binds to `127.0.0.1` only. It is not reachable from another device on the network, and it serves the same self-contained build that `npm run build` produces, so previewing locally never opens a wider surface than the shipped artifact.
