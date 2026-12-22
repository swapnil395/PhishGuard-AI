
/*
 * PhishGuard AI - Research Evaluation Runner
 *
 * Dataset: data/pilot-dataset.json
 * Labels: safe | suspicious | high
 *
 * Synthetic pilot data is for pipeline testing only.
 * It must not be used to claim real-world generalisation.
 */

const fs = require("fs");
const path = require("path");

const BASE_URL =
  process.env.PHISHGUARD_URL || "http://localhost:3000";

const DELAY_MS = Math.max(
  0,
  Number(process.env.PHISHGUARD_DELAY_MS || 7000)
);

const datasetPath = path.join(
  __dirname,
  "data",
  "pilot-dataset.json"
);

const classes = ["safe", "suspicious", "high"];
const modes = ["rules", "groq", "hybrid", "dasf"];

const positive = value =>
  value === "suspicious" || value === "high";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function safeDiv(a, b) {
  return b ? a / b : null;
}

function median(values) {
  if (!values.length) return null;

  const mid = Math.floor(values.length / 2);

  return values.length % 2
    ? values[mid]
    : (values[mid - 1] + values[mid]) / 2;
}

// ------------------------------------------
// REQUEST HANDLING
// ------------------------------------------

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      body.error || `HTTP ${response.status}`
    );

    error.status = response.status;
    error.code = body.errorCode || `HTTP_${response.status}`;
    error.retryAfter =
      body.retryAfter || response.headers.get("retry-after");

    throw error;
  }

  return body;
}

async function predict(message, mode) {
  return requestJson(`${BASE_URL}/api/analyze`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ message, mode })
  });
}

// ------------------------------------------
// DATASET VALIDATION
// ------------------------------------------

function validateDataset(dataset) {
  if (!Array.isArray(dataset) || dataset.length === 0) {
    throw new Error("Dataset must be a non-empty JSON array.");
  }

  const ids = new Set();

  for (const [index, item] of dataset.entries()) {
    if (
      !item ||
      typeof item.message !== "string" ||
      !item.message.trim() ||
      !classes.includes(item.label)
    ) {
      throw new Error(
        `Invalid dataset row ${index + 1}. ` +
        "Require a non-empty message and label safe|suspicious|high."
      );
    }

    if (item.message.length > 8000) {
      throw new Error(
        `Dataset row ${index + 1} exceeds 8000 characters.`
      );
    }

    if (item.id !== undefined) {
      if (ids.has(String(item.id))) {
        throw new Error(`Duplicate dataset ID: ${item.id}`);
      }

      ids.add(String(item.id));
    }
  }
}

function classDistribution(dataset) {
  return Object.fromEntries(
    classes.map(label => [
      label,
      dataset.filter(item => item.label === label).length
    ])
  );
}

// ------------------------------------------
// CLASSIFICATION METRICS
// ------------------------------------------

function calculateMetrics(rows) {
  const valid = rows.filter(row =>
    classes.includes(row.actual) &&
    classes.includes(row.prediction)
  );

  const matrix = Object.fromEntries(
    classes.map(actual => [
      actual,
      Object.fromEntries(
        classes.map(predicted => [predicted, 0])
      )
    ])
  );

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  for (const row of valid) {
    matrix[row.actual][row.prediction]++;

    const actualPositive = positive(row.actual);
    const predictedPositive = positive(row.prediction);

    if (actualPositive && predictedPositive) tp++;
    else if (!actualPositive && predictedPositive) fp++;
    else if (!actualPositive && !predictedPositive) tn++;
    else fn++;
  }

  const precision = safeDiv(tp, tp + fp);
  const recall = safeDiv(tp, tp + fn);

  const f1 =
    precision !== null &&
    recall !== null &&
    precision + recall > 0
      ? 2 * precision * recall / (precision + recall)
      : null;

  const perClass = {};

  for (const label of classes) {
    const classTP = matrix[label][label];

    const classFP = valid.filter(row =>
      row.actual !== label && row.prediction === label
    ).length;

    const classFN = valid.filter(row =>
      row.actual === label && row.prediction !== label
    ).length;

    const classPrecision = safeDiv(
      classTP,
      classTP + classFP
    );

    const classRecall = safeDiv(
      classTP,
      classTP + classFN
    );

    perClass[label] = {
      precision: classPrecision,
      recall: classRecall,

      f1:
        classPrecision !== null &&
        classRecall !== null &&
        classPrecision + classRecall > 0
          ? 2 * classPrecision * classRecall /
            (classPrecision + classRecall)
          : null,

      support: valid.filter(
        row => row.actual === label
      ).length
    };
  }

  const latencies = valid
    .map(row => Number(row.elapsedMs))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  return {
    count: valid.length,

    accuracy: safeDiv(
      valid.filter(
        row => row.actual === row.prediction
      ).length,
      valid.length
    ),

    binary: {
      TP: tp,
      FP: fp,
      TN: tn,
      FN: fn,
      precision,
      recall,
      f1,

      falsePositiveRate: safeDiv(fp, fp + tn)
    },

    perClass,
    confusionMatrix: matrix,

    meanLatencyMs: latencies.length
      ? latencies.reduce((sum, value) => sum + value, 0) /
        latencies.length
      : null,

    medianLatencyMs: median(latencies)
  };
}

// ------------------------------------------
// COMPLETE METHOD REPORT
// ------------------------------------------

function metrics(rows) {
const successfulRows = rows.filter(row =>
  !row.error && classes.includes(row.prediction)
);

const failedRows = rows.filter(row =>
  Boolean(row.error) || !classes.includes(row.prediction)
);

  const uncertainRows = rows.filter(
    row => row.decisionStatus === "uncertain"
  );

  const fallbackRows = rows.filter(
    row => row.fallbackUsed &&
      !row.error &&
      classes.includes(row.prediction)
  );

  // A DASF abstention is not a definitive prediction,
  // even though its API response contains risk: "suspicious".
  const definitiveRows = successfulRows.filter(row =>
    classes.includes(row.prediction) &&
    row.decisionStatus !== "uncertain"
  );

  // Primary metrics exclude fallbacks, abstentions and failures.
  const primaryRows = definitiveRows.filter(
    row => !row.fallbackUsed
  );

  const statusCounts = {
    agreement: 0,
    review: 0,
    uncertain: 0,
    fallback: 0,
    other: 0
  };

  for (const row of rows) {
    const status = row.decisionStatus;

    if (statusCounts[status] !== undefined) {
      statusCounts[status]++;
    } else {
      statusCounts.other++;
    }
  }

  const attempted = rows.length;

  return {
    attempted,

    successfulResponses: successfulRows.length,

    definitivePredictionCount: definitiveRows.length,

    primaryPredictionCount: primaryRows.length,

    fallbackCount: fallbackRows.length,

    uncertainCount: uncertainRows.length,

    failedRequests: failedRows.length,

    // Primary model/method results only.
    primaryMetrics: calculateMetrics(primaryRows),

    // Definitive results including valid fallback predictions.
    allReturnedMetrics: calculateMetrics(definitiveRows),

    // Fallback performance is reported separately.
    fallbackMetrics: calculateMetrics(fallbackRows),

    coverage: {
      primary: safeDiv(primaryRows.length, attempted),
      includingFallbacks: safeDiv(definitiveRows.length, attempted)
    },

    abstentionRate: safeDiv(
      uncertainRows.length,
      attempted
    ),

    reviewRate: safeDiv(
      statusCounts.review,
      attempted
    ),

    fallbackRate: safeDiv(
      fallbackRows.length,
      attempted
    ),

    failedRequestRate: safeDiv(
      failedRows.length,
      attempted
    ),

    fallbackReasons: fallbackRows.map(row => ({
      id: row.id,
      reason: row.fallbackReason || "Reason not supplied",
      errorCode: row.fallbackErrorCode || null,
      httpStatus: row.fallbackHttpStatus || null
    })),

    decisionStatusCounts: statusCounts
  };
}

// ------------------------------------------
// REQUEST PACING
// ------------------------------------------

let lastGroqRequestStartedAt = 0;

async function waitForGroqSlot() {
  if (lastGroqRequestStartedAt !== 0) {
    const elapsed = Date.now() - lastGroqRequestStartedAt;
    const remaining = DELAY_MS - elapsed;

    if (remaining > 0) {
      await sleep(remaining);
    }
  }

  lastGroqRequestStartedAt = Date.now();
}

// ------------------------------------------
// MAIN EVALUATION
// ------------------------------------------

async function main() {
  if (!fs.existsSync(datasetPath)) {
    throw new Error(`Dataset not found: ${datasetPath}`);
  }

  const dataset = JSON.parse(
    fs.readFileSync(datasetPath, "utf8")
  );

  validateDataset(dataset);

  const health = await requestJson(
    `${BASE_URL}/api/health`
  );

  if (!health.ok) {
    throw new Error("PhishGuard server health check failed.");
  }

  if (!health.groqConfigured) {
    console.log(
      "\nWARNING: Groq is not configured. " +
      "Groq requests may fail; Hybrid and DASF may use fallback."
    );
  }

  const results = {};

  console.log("\n========== PHISHGUARD EVALUATION ==========");
  console.log(`Server: ${BASE_URL}`);
  console.log(`Dataset size: ${dataset.length}`);
  console.log(`Model: ${health.model}`);
  console.log(`Groq request start spacing: ${DELAY_MS} ms`);

  console.log(
    "Class distribution:",
    classDistribution(dataset)
  );

  for (const mode of modes) {
    const rows = [];

    console.log(`\nRunning ${mode.toUpperCase()}...`);

    for (const [index, item] of dataset.entries()) {
      const id = item.id ?? `ROW${index + 1}`;

      try {
        if (mode !== "rules") {
          await waitForGroqSlot();
        }

        const result = await predict(item.message, mode);

        rows.push({
          id,
          actual: item.label,
          prediction: result.risk ?? null,

          decisionStatus: result.decisionStatus || "",

          elapsedMs: result.elapsedMs ?? null,

          fallbackUsed: Boolean(result.fallbackUsed),

          fallbackReason: result.fallbackReason || "",

          fallbackErrorCode: result.fallbackErrorCode || "",

          fallbackHttpStatus: result.fallbackHttpStatus || null,

          method: result.method || mode,

          componentResults: result.componentResults || null,

          disagreement: result.disagreement ?? null,

          confidence: result.confidence ?? null,

          error: ""
        });

        if (result.fallbackUsed) {
          console.log(
            `\n  FALLBACK ${id}: ` +
            `${result.fallbackReason || "Reason not supplied"}`
          );
        }

        process.stdout.write(".");

      } catch (error) {
        rows.push({
          id,
          actual: item.label,
          prediction: null,

          decisionStatus: "",
          elapsedMs: null,

          fallbackUsed: false,
          fallbackReason: "",

          fallbackErrorCode: error.code || "",
          fallbackHttpStatus: error.status || null,

          method: mode,

          componentResults: null,
          disagreement: null,
          confidence: null,

          error: String(error.message || error)
        });

        console.log(`\n  ERROR ${id}: ${error.message}`);

        if (error.status === 429) {
          console.log(
            `  Rate limit. Retry-After: ${
              error.retryAfter || "not supplied"
            }`
          );
        }

        process.stdout.write("x");
      }
    }

    results[mode] = {
      metrics: metrics(rows),
      predictions: rows
    };

    const report = results[mode].metrics;

    const primaryAccuracy = report.primaryMetrics.accuracy;
    const overallAccuracy = report.allReturnedMetrics.accuracy;

    console.log(`\n${mode.toUpperCase()} SUMMARY`);

    console.log(
      `Primary definitive predictions: ${report.primaryPredictionCount}`
    );

    console.log(`Uncertain / abstentions: ${report.uncertainCount}`);
    console.log(`Fallbacks: ${report.fallbackCount}`);
    console.log(`Failed requests: ${report.failedRequests}`);

    console.log(
      `Primary coverage: ${
        report.coverage.primary === null
          ? "N/A"
          : (report.coverage.primary * 100).toFixed(2) + "%"
      }`
    );

    console.log(
      `Abstention rate: ${
        report.abstentionRate === null
          ? "N/A"
          : (report.abstentionRate * 100).toFixed(2) + "%"
      }`
    );

    console.log(
      `Primary accuracy: ${
        primaryAccuracy === null
          ? "N/A"
          : (primaryAccuracy * 100).toFixed(2) + "%"
      }`
    );

    console.log(
      `Accuracy including fallbacks: ${
        overallAccuracy === null
          ? "N/A"
          : (overallAccuracy * 100).toFixed(2) + "%"
      }`
    );
  }

  // ------------------------------------------
  // SAVE RESULTS
  // ------------------------------------------

  const output = {
    generatedAt: new Date().toISOString(),

    server: BASE_URL,

    model: health.model,

    datasetFile: "data/pilot-dataset.json",

    datasetSize: dataset.length,

    classDistribution: classDistribution(dataset),

    delayBetweenGroqRequestStartsMs: DELAY_MS,

    warning:
      "Results describe only this supplied dataset. " +
      "Synthetic or convenience samples are not representative real-world evidence.",

    binaryDefinition:
      "suspicious and high are phishing-positive; safe is negative.",

    metricDefinitions: {
      primaryMetrics:
        "Definitive predictions excluding fallback results, uncertain abstentions and failed requests.",

      allReturnedMetrics:
        "Definitive predictions including valid fallback results; excludes uncertain abstentions and failed requests.",

      coverage:
        "Definitive predictions divided by all attempted requests. Primary coverage excludes fallback predictions.",

      abstentionRate:
        "Uncertain DASF responses divided by all attempted requests.",

      reviewRate:
        "DASF review responses divided by all attempted requests.",

      fallbackRate:
        "Valid fallback predictions divided by all attempted requests.",

      failedRequestRate:
        "Failed or invalid prediction requests divided by all attempted requests."
    },

    results
  };

  const outputPath = path.join(
    __dirname,
    "evaluation-results.json"
  );

  fs.writeFileSync(
    outputPath,
    JSON.stringify(output, null, 2)
  );

  console.log("\n========== EVALUATION COMPLETE ==========");
  console.log(`Saved results: ${outputPath}`);
}

main().catch(error => {
  console.error("\nEvaluation stopped:", error.message);
  process.exitCode = 1;
});
