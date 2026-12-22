/*
 * PhishGuard AI research evaluator, v2.
 * Node.js 18+ (tested with Node 24). No external packages.
 * Usage: node evaluate-research.js [dataset.json]
 * Optional env: PHISHGUARD_URL, PHISHGUARD_DELAY_MS, PHISHGUARD_RUNS
 * Does not modify the dataset or the original evaluation-results.json.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { performance } = require("node:perf_hooks");

const CLASSES = ["safe", "suspicious", "high"];
const MODES = ["rules", "groq", "hybrid", "dasf"];
const RANK = { safe: 0, suspicious: 1, high: 2 };
const isLabel = x => CLASSES.includes(x);
const isPositive = x => x === "suspicious" || x === "high";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ratio = (a, b) => b ? a / b : null;
const mean = xs => xs.length ? xs.reduce((a,b) => a+b, 0) / xs.length : null;
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function integerEnv(name, fallback, min, max) {
  const v = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return v;
}
function median(xs) {
  if (!xs.length) return null;
  const i = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[i] : (xs[i-1] + xs[i])/2;
}
function distribution(items) {
  return Object.fromEntries(CLASSES.map(c => [c, items.filter(x => x.label === c).length]));
}
function validateDataset(items) {
  if (!Array.isArray(items) || !items.length) throw new Error("Dataset must be a nonempty JSON array.");
  const ids = new Set(), texts = new Map(), duplicates = [];
  const data = items.map((item,i) => {
    const id = item?.id;
    if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim() || ids.has(String(id))) {
      throw new Error(`Row ${i+1}: missing or duplicate id.`);
    }
    if (typeof item.message !== "string" || !item.message.trim() || item.message.length > 8000 || !isLabel(item.label)) {
      throw new Error(`Row ${i+1}: invalid message or label.`);
    }
    ids.add(String(id));
    const key = item.message.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
    if (texts.has(key)) {
      const old = texts.get(key);
      duplicates.push({ first: old.id, second: id, conflictingLabels: old.label !== item.label });
    } else texts.set(key, item);
    return { id, message: item.message, label: item.label };
  });
  if (duplicates.length) throw new Error("Normalized duplicate messages detected. Review before evaluating: " + JSON.stringify(duplicates.slice(0,10)));
  return data;
}
function f1(tp,fp,fn) { return ratio(2*tp, 2*tp+fp+fn); }
function classificationMetrics(rows, includeUncertain = false) {
  const valid = rows.filter(r =>
    isLabel(r.actual) &&
    isLabel(r.prediction) &&
    (includeUncertain || r.decisionStatus !== "uncertain")
  );
  const matrix = Object.fromEntries(CLASSES.map(a => [a,Object.fromEntries(CLASSES.map(p => [p,0]))]));
  let TP=0, FP=0, TN=0, FN=0, correct=0;
  for (const r of valid) {
    matrix[r.actual][r.prediction]++;
    if (r.actual === r.prediction) correct++;
    if (isPositive(r.actual)) {
      if (isPositive(r.prediction)) TP++; else FN++;
    } else if (isPositive(r.prediction)) FP++; else TN++;
  }
  const perClass = {};
  for (const c of CLASSES) {
    const tp = matrix[c][c];
    const fp = CLASSES.filter(a => a !== c).reduce((s,a)=>s+matrix[a][c],0);
    const fn = CLASSES.filter(p => p !== c).reduce((s,p)=>s+matrix[c][p],0);
    perClass[c] = {precision:ratio(tp,tp+fp), recall:ratio(tp,tp+fn), f1:f1(tp,fp,fn), support:tp+fn};
  }
  // Fixed three-class macro average; an undefined class contribution is zero.
  // Return null for the complete macro average if there are no valid predictions.
  const macro = {};
  for (const key of ["precision","recall","f1"]) {
    macro[key] = valid.length ? mean(CLASSES.map(c=>perClass[c][key] ?? 0)) : null;
  }
  return {
    count: valid.length, correct, accuracy:ratio(correct,valid.length),
    macro, perClass, confusionMatrix:matrix,
    binary:{TP,FP,TN,FN,precision:ratio(TP,TP+FP),recall:ratio(TP,TP+FN),f1:f1(TP,FP,FN),
      falsePositiveRate:ratio(FP,FP+TN)}
  };
}
function latencyMetrics(rows, field) {
  const xs = rows.map(r=>r[field]).filter(x=>typeof x === "number" && Number.isFinite(x) && x >= 0).sort((a,b)=>a-b);
  return { count:xs.length, mean:mean(xs), median:median(xs),
    p95:xs.length ? xs[Math.ceil(.95*xs.length)-1] : null };
}
function summarize(rows, total) {
  const primary = rows.filter(
    r => !r.fallbackUsed && isLabel(r.prediction)
  );

  const fallback = rows
    .filter(r => r.fallbackUsed && isLabel(r.fallbackRisk))
    .map(r => ({ ...r, prediction: r.fallbackRisk }));

  const returned = rows.filter(
    r => isLabel(r.displayedRisk)
  );

  const definitive = primary.filter(
    r => r.decisionStatus !== "uncertain"
  );

  const agreementOnly = primary.filter(
    r => r.decisionStatus === "agreement"
  );

  const statuses = {
    agreement: 0,
    review: 0,
    uncertain: 0,
    fallback: 0,
    other: 0
  };

  for (const row of rows) {
    const s = row.decisionStatus;
    statuses[Object.hasOwn(statuses, s) ? s : "other"]++;
  }

  const primaryMetrics = classificationMetrics(primary);
  const selectiveMetrics = classificationMetrics(definitive);

  const primaryDisplayLabelMetrics =
    classificationMetrics(primary, true);

  return {
    planned: total,
    attempted: rows.length,
    notAttempted: total - rows.length,

    validPredictions: returned.length,
    failedRequests: rows.length - returned.length,

    primaryPredictionCount: primary.length,
    fallbackCount: fallback.length,

    primaryReturnRate: ratio(primary.length, rows.length),

    primaryMetrics,
    allReturnedMetrics: primaryMetrics,

    primaryDisplayLabelMetrics,
    allReturnedDisplayLabelMetrics: primaryDisplayLabelMetrics,

    fallbackOnlyMetrics: classificationMetrics(fallback),

    decisionStatusCounts: statuses,

    selective: {
      definitiveCount: definitive.length,
      uncertainCount: statuses.uncertain,
      coverageOfAttempts: ratio(definitive.length, rows.length),
      coverageOfPrimary: ratio(definitive.length, primary.length),
      selectiveRisk:
        selectiveMetrics.accuracy === null
          ? null
          : 1 - selectiveMetrics.accuracy,
      metrics: selectiveMetrics,
      agreementOnlyMetrics: classificationMetrics(agreementOnly)
    },

    latency: {
      primaryServerMs: latencyMetrics(primary, "elapsedMs"),
      returnedServerMs: latencyMetrics(returned, "elapsedMs"),
      allAttemptClientMs: latencyMetrics(rows, "clientElapsedMs")
    },

    failures: rows
      .filter(r => r.error || r.fallbackUsed)
      .map(r => ({
        id: r.id,
        fallbackUsed: r.fallbackUsed,
        code: r.errorCode,
        httpStatus: r.httpStatus,
        retryAfter: r.retryAfter,
        reason: r.error || r.fallbackReason
      }))
  };
}
function retryAfterMs(value, now=Date.now()) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const result = Number(s)*1000;
    return Number.isFinite(result) ? Math.ceil(result) : null;
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? Math.max(0,ts-now) : null;
}
async function requestJson(base, endpoint, options={}) {
  const response = await fetch(base+endpoint,{...options,signal:AbortSignal.timeout(65000)});
  const body = await response.json().catch(()=>null);
  if (!response.ok) {
    const e = new Error(body?.error || `HTTP ${response.status}`);
    e.status = response.status; e.code = body?.errorCode || `HTTP_${response.status}`;
    e.retryAfter = body?.retryAfter ?? response.headers.get("retry-after");
    throw e;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid response body.");
  return body;
}
function checkResponse(r,mode) {
  if (!isLabel(r.risk) || typeof r.fallbackUsed !== "boolean") throw new Error("Invalid risk/fallback response.");
  const expectedMethod = r.fallbackUsed ? mode+"-fallback" : mode;
  if (r.method !== expectedMethod) throw new Error(`Unexpected method: ${r.method}`);
  if (r.fallbackUsed && (!["hybrid","dasf"].includes(mode) || r.decisionStatus !== "fallback")) throw new Error("Invalid fallback status.");
  if (["hybrid","dasf"].includes(mode) && !r.fallbackUsed) {
    const a=r.componentResults?.rules,b=r.componentResults?.groq;
    if (!isLabel(a)||!isLabel(b)) throw new Error("Missing component labels.");
    const delta=Math.abs(RANK[a]-RANK[b]);
    const max=RANK[a]>=RANK[b]?a:b;
    if (mode==="hybrid" && r.risk!==max) throw new Error("Unexpected Hybrid fusion result.");
    if (mode==="dasf") {
      const status=["agreement","review","uncertain"][delta];
      if (r.decisionStatus!==status || r.disagreement!==delta || r.risk!==(delta===2?"suspicious":max))
        throw new Error("Unexpected DASF fusion result.");
    }
  }
}
function safeWrite(file,obj) {
  const temp=file+".tmp";
  fs.writeFileSync(temp,JSON.stringify(obj,null,2)+"\n");
  fs.renameSync(temp,file);
}
async function main() {
  const base=(process.env.PHISHGUARD_URL || "http://localhost:3000").replace(/\/+$/,"");
  const delay=integerEnv("PHISHGUARD_DELAY_MS",7000,0,3600000);
  const runs=integerEnv("PHISHGUARD_RUNS",1,1,100);
  const input=path.resolve(process.argv[2] || path.join(__dirname,"data","pilot-dataset.json"));
  const bytes=fs.readFileSync(input);
  const data=validateDataset(JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,"")));
  const health=await requestJson(base,"/api/health");
  if (!health.ok || !health.groqConfigured) throw new Error("Server unhealthy or Groq not configured.");
  const stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const outDir=path.join(__dirname,"results"); fs.mkdirSync(outDir,{recursive:true});
  const outfile=path.join(outDir,`research-${stamp}.json`);
  const localServer=path.join(__dirname,"server.js");
  const output={
    schemaVersion:2, startedAt:new Date().toISOString(), completedAt:null, complete:false,
    server:base, model:health.model ?? null, datasetFile:path.basename(input),
    datasetSha256:hash(bytes), datasetSize:data.length,classDistribution:distribution(data),
    evaluatorSha256:hash(fs.readFileSync(__filename)),
    localServerSha256:fs.existsSync(localServer)?hash(fs.readFileSync(localServer)):null,
    localServerHashNote:"Local file hash only; does not prove identity of the running HTTP server.",
    evaluatorEnvironment:{node:process.version,platform:process.platform,arch:process.arch,
      osRelease:os.release()},
    plannedRuns:runs,delayBetweenGroqRequestStartsMs:delay,
    definitions:{
  primary:"Valid non-fallback classifications excluding DASF uncertain decisions; review decisions remain included.",
  primaryDisplayLabels:"Valid non-fallback display labels, including DASF uncertain placeholder labels.",
  allReturned:"Valid classifications excluding DASF uncertain decisions, including marked fallbacks.",
  allReturnedDisplayLabels:"Valid display labels including uncertain placeholders and marked fallbacks.",
  selective:"Valid non-fallback decisions excluding DASF uncertain status; review labels remain included.",
  macro:"Fixed three-class mean, undefined class contribution treated as zero; null if no valid rows.",
  binary:"Suspicious/high = positive triage, safe = negative; not proof of confirmed phishing.",
  p95:"Nearest-rank percentile. Server latency excludes runner pacing. Client latency excludes runner pacing.",
  repetitions:"Each mode invokes the API independently; repeated outputs are not independent messages. Do not pool as independent samples.",
  rateLimit:"No retry on same row. Retry-After delays later Groq-dependent requests; absent/invalid header uses 60 seconds.",
   limitation:"Synthetic or convenience data is not representative real-world evidence."
  },
  runs: []
};
  let lastStart=-Infinity, cooldownUntil=0, stopReason=null;
  function save(){ safeWrite(outfile,output); }
  async function slot(){
    const wait=Math.max(0,lastStart+delay-performance.now(),cooldownUntil-performance.now());
    if(wait>900000){
      const e = new Error("Server requested cooldown longer than 15 minutes; stop and preserve partial report.");
      e.stopRun=true; throw e;
    }
    if(wait>0) await sleep(Math.ceil(wait));
    lastStart=performance.now();
  }
  function rateLimit(status,header){
    if(Number(status)===429) cooldownUntil=Math.max(cooldownUntil,performance.now()+(retryAfterMs(header)??60000));
  }
  save();
  console.log(`Dataset: ${data.length}; model: ${health.model}; runs: ${runs}; report: ${outfile}`);
  try {
    for(let run=1;run<=runs;run++){
      const record={run,startedAt:new Date().toISOString(),complete:false,results:{}};
      output.runs.push(record);
      for(const mode of MODES){
        const rows=[];
        record.results[mode]={predictions:rows,metrics:summarize(rows,data.length)};
        console.log(`Run ${run}: ${mode}`);
        for(const item of data){
          if(mode!=="rules") await slot();
          const start=performance.now();
          const row={
  id:item.id,
  actual:item.label,
  prediction:null,
  displayedRisk:null,
  fallbackRisk:null,
  method:mode,
  requestStartedAt:new Date().toISOString(),
  fallbackUsed:false,
  decisionStatus:"",
  elapsedMs:null,
  clientElapsedMs:null,
  componentResults:null,
  disagreement:null,
  confidence:null,
  fallbackReason:"",
  error:"",
  errorCode:null,
  httpStatus:null,
  retryAfter:null
};
          try{
            const r=await requestJson(base,"/api/analyze",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:item.message,mode})});
            rateLimit(r.fallbackHttpStatus,r.retryAfter);
            checkResponse(r,mode);
Object.assign(row,{
  prediction:r.fallbackUsed ? null : r.risk,
  displayedRisk:r.risk,
  fallbackRisk:r.fallbackUsed ? (r.fallbackRisk ?? null) : null,
  method:r.method,
  fallbackUsed:r.fallbackUsed,
  decisionStatus:r.decisionStatus || "",
  elapsedMs:r.elapsedMs ?? null,
  componentResults:r.componentResults ?? null,
  disagreement:r.disagreement ?? null,
  confidence:r.fallbackUsed ? null : (r.confidence ?? null),
  fallbackReason:r.fallbackReason || "",
  errorCode:r.fallbackErrorCode ?? null,
  httpStatus:r.fallbackHttpStatus ?? null,
  retryAfter:r.retryAfter ?? null
});
          }catch(e){
            row.error=String(e.message || e);row.errorCode=e.code ?? e.name ?? null;
            row.httpStatus=e.status ?? null;row.retryAfter=e.retryAfter ?? null;
            rateLimit(row.httpStatus,row.retryAfter);
          }
          row.clientElapsedMs=performance.now()-start;
          rows.push(row);
          // Maintain an internally consistent checkpoint after each request.
          record.results[mode].metrics=summarize(rows,data.length);
          save();
          process.stdout.write(row.error?"x":row.fallbackUsed?"f":".");
        }
        record.results[mode].metrics=summarize(rows,data.length);
        save();
        const m=record.results[mode].metrics;
        console.log(`\nPrimary: ${m.primaryPredictionCount}/${data.length}; fallback: ${m.fallbackCount}; failures: ${m.failedRequests}; accuracy: ${m.primaryMetrics.accuracy===null?"N/A":(100*m.primaryMetrics.accuracy).toFixed(2)+"%"}`);
      }
      record.complete=true;record.completedAt=new Date().toISOString();save();
    }
    output.complete=true;output.completedAt=new Date().toISOString();
  } catch(e) {
    stopReason=String(e.message||e);output.stopReason=stopReason;
    process.exitCode=1;
  } finally {
    for (const run of output.runs) for(const entry of Object.values(run.results)) entry.metrics=summarize(entry.predictions,data.length);
    save();
    console.log(`\n${output.complete?"Completed":"Partial report"}: ${outfile}`);
    if(stopReason)console.error(stopReason);
  }
}
module.exports={validateDataset,classificationMetrics,summarize,latencyMetrics,retryAfterMs,checkResponse};
if(require.main===module) main().catch(e=>{console.error("Evaluation stopped:",e.message);process.exitCode=1;});
