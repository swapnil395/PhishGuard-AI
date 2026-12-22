# PhishGuard AI — Groq edition

A Node.js/Express phishing-message research prototype using a Rules detector and Groq-hosted language model.

## Features
- Rules-based heuristic scoring (original weights retained).
- Groq AI contextual classification using the Groq Chat Completions API and strict JSON Schema output.
- Hybrid conservative fusion: selects the higher ordinal risk from Rules and Groq.
- DASF disagreement-aware selective fusion:
  - disagreement 0: agreement; return the shared label.
  - disagreement 1: return the higher label with `decisionStatus: review`.
  - disagreement 2: abstain from a definitive verdict with `decisionStatus: uncertain`.
  - Groq/API failure: explicit Rules fallback marked `fallbackUsed: true` and `decisionStatus: fallback`.
- Browser-local history and CSV export.
- Evaluation runner for Rules, Groq, Hybrid, and DASF with classification metrics, latency, fallback and uncertainty counts.

## 📸 Application Screenshots

### PhishGuard AI Dashboard

The dashboard provides an overview of locally saved phishing detection research, including scan statistics, risk distribution, analysis methods, and recent activity.

![PhishGuard AI Dashboard](screenshots/dashboard.png)

## 🏗️ System Architecture

PhishGuard AI uses a modular detection workflow combining rule-based analysis and Groq-powered language model classification.

```mermaid
flowchart TD
    A[User Email or SMS] --> B[Express.js Backend]
    B --> C{Selected Detection Mode}

    C -->|Rules| D[Rule-Based Detector]
    C -->|Groq| E[Groq AI Classifier]
    C -->|Hybrid| F[Hybrid Detection]
    C -->|DASF| G[DASF Fusion]

    F --> D
    F --> E
    G --> D
    G --> E

    D --> H[Risk Assessment]
    E --> H
    F --> H
    G --> H

    H --> I[Detection Result]
    I --> J[Safe / Suspicious / High / Uncertain]
    J --> K[Review and Local Research History]
```

## Windows setup
1. Extract the ZIP to a folder.
2. Open PowerShell in that folder.
3. Run `npm install`.
4. Copy `.env.example` to `.env` (only if `.env` does not already exist): `Copy-Item .env.example .env`.
5. Create a Groq API key at https://console.groq.com/keys and add it to `.env`:

   ```env
   GROQ_API_KEY=your_groq_api_key_here
   GROQ_MODEL=openai/gpt-oss-20b
   PORT=3000
   ```

6. Run `npm start`.
7. Open http://localhost:3000.

Rules mode works without an API key. Groq, Hybrid, and DASF require a valid Groq API key and an internet connection. The configured default model `openai/gpt-oss-20b` supports Groq strict structured outputs; model availability and account limits are controlled by Groq.

## API
`GET /api/health` returns API configuration status and model identifier (never the key).

`POST /api/analyze` accepts:

```json
{"message":"message text","mode":"rules|groq|hybrid|dasf"}
```

DASF responses include `decisionStatus`, `disagreement`, `componentResults`, `risk`, `reasons`, and `fallbackUsed`.

## Evaluation dataset
Create `data/pilot-dataset.json` as an array of independently labelled records:

```json
[
  {"id":"m001","message":"Example message text","label":"safe"},
  {"id":"m002","message":"Example message text","label":"suspicious"},
  {"id":"m003","message":"Example message text","label":"high"}
]
```

Run `npm run evaluate` while the server is running. Inspect `evaluation-results.json`. Synthetic examples are suitable for functional smoke tests only, not representative performance claims. All four modes should be evaluated on the same held-out labelled messages.

## Security and limitations
- Keep `.env` private; never put the API key in `public/`, source control, screenshots, or the paper.
- Messages submitted in Groq, Hybrid, and DASF modes are sent to Groq's hosted inference service. Use synthetic or authorized, privacy-sanitized content only.
- If a Gemini key was previously exposed, revoke it in Google AI Studio. Do not reuse or publish it.
- Groq confidence is self-reported, not calibrated.
- Rule score is heuristic and keyword-based.
- URLs are inspected as text only; the app does not visit URLs, inspect email headers, or verify domains.
- DASF is a decision policy over Rules and Groq outputs, not an independently trained model.
- `uncertain` is an abstention state, not a fourth ground-truth class. The UI displays a Suspicious caution badge while exposing `decisionStatus: uncertain`.
- Browser history is local to one browser profile; there is no authentication or shared database.
