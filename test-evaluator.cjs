"use strict";
const assert=require("node:assert/strict");
const {classificationMetrics,summarize,latencyMetrics,retryAfterMs,validateDataset,checkResponse}=require("./evaluate-research.js");
const row=(actual,prediction,more={})=>({actual,prediction,elapsedMs:null,decisionStatus:"",fallbackUsed:false,...more});
const primary=[row("safe","safe"),row("safe","safe"),row("suspicious","high"),row("suspicious","suspicious"),row("high","high"),row("high","high")];
const m=classificationMetrics(primary);
assert.equal(m.accuracy,5/6);
assert.equal(m.binary.f1,1);
assert.ok(Math.abs(m.macro.f1-(1+2/3+4/5)/3)<1e-12);
const rules=classificationMetrics([row("safe","safe"),row("safe","safe"),row("suspicious","suspicious"),row("suspicious","safe"),row("high","high"),row("high","suspicious")]);
assert.equal(rules.accuracy,4/6);
assert.equal(rules.binary.f1,6/7);
assert.ok(Math.abs(rules.macro.f1-(.8+.5+2/3)/3)<1e-12);
assert.equal(classificationMetrics([row("safe","suspicious"),row("suspicious","safe")]).perClass.safe.f1,0);
const summary=summarize([
  row("safe","safe",{elapsedMs:0,decisionStatus:"agreement"}),
  row("high","suspicious",{elapsedMs:10,decisionStatus:"uncertain"}),
  row("high","high",{fallbackUsed:true,decisionStatus:"fallback"}),
  row("safe",null,{error:"mock",errorCode:"MOCK"})
],4);
assert.equal(summary.primaryPredictionCount,2);
assert.equal(summary.failedRequests,1);
assert.equal(summary.fallbackCount,1);
assert.equal(summary.selective.definitiveCount,1);
assert.equal(summary.selective.coverageOfAttempts,.25);
assert.equal(summary.selective.coverageOfPrimary,.5);
assert.equal(summary.primaryMetrics.accuracy,.5);
assert.equal(summary.selective.metrics.accuracy,1);
assert.equal(summary.latency.primaryServerMs.mean,5);
assert.equal(latencyMetrics([row("safe","safe"),row("safe","safe",{elapsedMs:0})],"elapsedMs").count,1);
assert.equal(latencyMetrics(Array.from({length:20},(_,i)=>({ms:i+1})),"ms").p95,19);
assert.equal(retryAfterMs("2"),2000);
assert.equal(retryAfterMs(null),null);
assert.equal(retryAfterMs("0"),0);
assert.equal(retryAfterMs("not a time"),null);
assert.throws(()=>validateDataset([{id:"x",message:"Hello",label:"safe"},{id:"y",message:" hello ",label:"safe"}]),/duplicate/);
assert.doesNotThrow(()=>checkResponse({risk:"suspicious",method:"dasf",fallbackUsed:false,decisionStatus:"uncertain",disagreement:2,componentResults:{rules:"safe",groq:"high"}},"dasf"));
assert.throws(()=>checkResponse({risk:"high",method:"dasf",fallbackUsed:false,decisionStatus:"uncertain",disagreement:2,componentResults:{rules:"safe",groq:"high"}},"dasf"));
console.log("Evaluator self-tests passed (pilot arithmetic, zero F1, fallback, abstention, latency, duplicates, rate limit and fusion consistency).");
