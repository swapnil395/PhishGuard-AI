# PhishGuard AI — research-only upgrade

This is an additive kit for the two files pasted in chat. It preserves your existing
frontend, rule weights, thresholds, model prompt, Hybrid and DASF decisions.

## 1. Back up the project

In Windows PowerShell from your project directory:

    Copy-Item server.js server.original.js
    Copy-Item evaluate.js evaluate.original.js
    if (Test-Path evaluation-results.json) { Copy-Item evaluation-results.json evaluation-results-original.json }

Extract this ZIP and copy its contents (not the outer folder) into your project next
to server.js and evaluate.js. Leave data/pilot-dataset.json untouched. The original
evaluator and report will not be overwritten.

## 2. Execute offline validations first (no API key, no Groq quota)

    node test-evaluator.cjs
    node validate-dasf.cjs server.js

The latter reads the actual server.js, uses simulated Express route handlers and
simulated provider fetch, and tests Rules, every ordered pair of detector labels
for Hybrid and DASF, and eight failure scenarios in each AI-dependent mode.
It also tests strict confidence and null-object handling. The original pasted
server is expected to fail these latter checks because Number(null) is zero,
numeric strings are accepted, out-of-range values are clamped, fractional values
are accepted, and JSON null is accessed before validation. A failure is useful
evidence, not something to discard.

This is a route contract test, not an end-to-end HTTP or live Groq test.

## 3. Optional narrow response-validation fix

Stop your running server with Ctrl+C in its original terminal. Run:

    node fix-server-validation.cjs server.js
    node --check server.js
    node validate-dasf.cjs server.js

The patch requires exact matching anchors from the pasted version and aborts
without modifying the original if they differ. It makes a timestamped backup
first. It changes only JSON object and confidence validation, not scoring,
classification prompt or fusion. This can change the fallback rate for malformed
responses; report your new server version separately from the historical pilot.

If the patch fails, send the error rather than forcing a replacement.
If the contract tests fail, send the JSON from results/ and don't report success
in the paper until the cause is resolved.

## 4. Reproduce the pilot

Terminal 1:

    node server.js

Terminal 2 (same folder):

    node evaluate-research.js data/pilot-dataset.json

The default is one run and 7000 ms minimum spacing between starts of AI-dependent
requests. The rules mode runs without pacing. Rate-limits are recorded; subsequent
requests wait for Retry-After (or 60 seconds when unavailable), without retrying or
silently replacing failed rows. A cooldown exceeding 15 minutes stops the run and
preserves the partial report. A 7-second interval is not a promise that quota
or rate limits will be avoided.

New reports are saved in results/research-<timestamp>.json.
They include a dataset hash, evaluator hash, local server hash (not a guarantee
that the server file matches the running service), model, environment, per-row
predictions, all metrics and failures. Partial checkpoints are written after
each completed request. The original results are unchanged.

To repeat the pilot three times:

    $env:PHISHGUARD_RUNS = "3"
    node evaluate-research.js data/pilot-dataset.json
    Remove-Item Env:PHISHGUARD_RUNS

Repeats share the same six messages: they are not 18 independent examples.
Model calls are made separately for Groq, Hybrid and DASF, so their outputs can
vary. For a causal comparison that isolates fusion, a future paired analysis
should apply both policies to the same recorded component labels and report that
as a separate offline experiment, not as live endpoint performance.

## 5. Dataset expansion (only after provenance is established)

Complete DATASET_DOCUMENTATION.md and prepare data/research-dataset.json.
Independently annotate the messages, deduplicate, freeze the held-out labels
before evaluating. Do not mix pilot examples into a supposedly independent test.
Keep synthetic stress tests separate from corpus performance. Confirm dataset
permissions before sending message text to a hosted API.

    node evaluate-research.js data/research-dataset.json

300 messages means 900 AI-dependent endpoint calls per run. With 7-second start
spacing this requires about 105 minutes at minimum, excluding longer requests
and cooldowns; provider quotas may require multiple planned sessions. Start with
the original six, then a smaller documented test set, before the full experiment.

## 6. Interpret the results correctly

- Primary display-label performance excludes fallback/failures but retains the
  DASF uncertain display label ("suspicious") for comparability with the pilot.
- Selective metrics exclude uncertain decisions and fallback outcomes. Coverage
  of attempted and primary rows is reported separately. Review labels remain
  included; an agreement-only breakdown is also supplied.
- Binary metrics mean positive triage = suspicious/high, not confirmed phishing.
- Macro metrics use an explicitly documented fixed-three-class convention.
- P95 is the nearest-rank percentile. Server and client timings exclude pacing.
- Independent live requests and repeated runs are not independent message samples.
- Offline fault checks demonstrate route logic only, not live availability.

For the paper, retain the historical six-message results as a pilot. Add only
measured new results, with the dataset and server hashes and the experiment date.

## 7. Send back for the research-paper update

Send the generated dasf-test-results-*.json, research-*.json, and
your dataset source/labeling details. Do not send .env, API keys, node_modules,
or unredacted private messages.
