/*
 * Run: node validate-dasf.cjs [server.js]
 * Offline route-contract test for the supplied server.js.
 * Uses its actual code, with Express registration, dotenv and Groq fetch mocked.
 * No API key is read, no external requests or listener are opened.
 * Tests the route's status/JSON contract, not real Express transport or live Groq.
 * Only run on your own trusted source code.
 */
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const crypto=require("node:crypto");
const assert=require("node:assert/strict");
const sourcePath=path.resolve(process.argv[2] || path.join(__dirname,"server.js"));
const source=fs.readFileSync(sourcePath,"utf8");
const labels=["safe","suspicious","high"];
const rank={safe:0,suspicious:1,high:2};
// Benign keyword probes of the rule implementation, not classification examples.
const probes={safe:"Meeting notes are ready.",suspicious:"prize",high:"urgent prize cvv"};
const response=(status,body,headers={})=>({
  status,ok:status>=200&&status<300,headers:{get:k=>headers[k.toLowerCase()]??null},json:async()=>body
});
const assessment=(risk,confidence=90)=>({risk,confidence,reasons:["Mock detector explanation"],advice:["Verify independently"]});
const providerResult=body=>response(200,{choices:[{message:{content:JSON.stringify(body)}}]});
function load(configured=true){
  const handlers={};
  let provider=()=>{throw Error("Unexpected provider call");};
  let calls=0;
  const app={use(){},get(p,h){handlers["GET "+p]=h;},post(p,h){handlers["POST "+p]=h;},listen(){}};
  const express=()=>app;
  express.json=()=>()=>{};express.static=()=>()=>{};
  const mockRequire=name=>{
    if(name==="dotenv")return {config:()=>({parsed:{}})};
    if(name==="express")return express;
    if(name==="path"||name==="node:path")return path;
    throw new Error("Unexpected module in pasted server contract: "+name);
  };
  const env={PORT:"3000",GROQ_MODEL:"openai/gpt-oss-20b"};
  if(configured)env.GROQ_API_KEY="MOCK_ONLY_NOT_A_REAL_KEY";
  const quiet={log(){},error(){},warn(){}};
  const context=vm.createContext({
    require:mockRequire, __dirname:path.dirname(sourcePath), __filename:sourcePath,
    process:{env},console:quiet,AbortSignal,
    fetch:async(url,options)=>{
      calls++;
      assert.equal(url,"https://api.groq.com/openai/v1/chat/completions");
      assert.equal(options.method,"POST");
      return provider();
    }
  });
  new vm.Script(source,{filename:sourcePath}).runInContext(context,{timeout:5000});
  async function call(route,body={}){
    const handler=handlers[route];assert.equal(typeof handler,"function","Route missing: "+route);
    let status=200,value;
    const res={status(n){status=n;return this;},json(v){value=JSON.parse(JSON.stringify(v));return this;}};
    await handler({body},res);
    assert.notEqual(value,undefined,"Route did not return JSON");
    return {status,body:value};
  }
  return {setProvider(p){provider=p;},call,get calls(){return calls;}};
}
async function main(){
  const app=load(), noKey=load(false);
  const tests=[];
  async function test(name,fn,group){
    try { await fn(); tests.push({name,group,passed:true});console.log("PASS",name); }
    catch(e){ tests.push({name,group,passed:false,error:String(e.message||e)});console.log("FAIL",name,"-",e.message); }
  }
  const analyze=(a,message,mode)=>a.call("POST /api/analyze",{message,mode});
  for(const label of labels){
    await test("Rules probe: "+label,async()=>{
      const before=app.calls;const r=await analyze(app,probes[label],"rules");
      assert.equal(r.status,200);assert.equal(r.body.risk,label);assert.equal(r.body.method,"rules");
      assert.equal(r.body.fallbackUsed,false);assert.equal(app.calls,before);
    },"rules");
  }
  for(const mode of ["hybrid","dasf"]){
    for(const a of labels)for(const b of labels){
      await test(`${mode} ${a} + ${b}`,async()=>{
        app.setProvider(()=>providerResult(assessment(b)));
        const r=await analyze(app,probes[a],mode);
        assert.equal(r.status,200);assert.equal(r.body.method,mode);assert.equal(r.body.fallbackUsed,false);
        assert.deepEqual(r.body.componentResults,{rules:a,groq:b});
        const delta=Math.abs(rank[a]-rank[b]),max=rank[a]>=rank[b]?a:b;
        assert.equal(r.body.risk,mode==="dasf"&&delta===2?"suspicious":max);
        if(mode==="dasf"){
          assert.equal(r.body.decisionStatus,["agreement","review","uncertain"][delta]);
          assert.equal(r.body.disagreement,delta);
        }
        assert.ok(r.body.advice.length>0);
      },"fusion");
    }
  }
  const scenarios=[
    {name:"missing key", app:noKey,status:503,code:"GROQ_KEY_MISSING"},
    {name:"unauthorized",status:401,code:"GROQ_HTTP_401",mock:()=>response(401,{error:{message:"mock unauthorized"}})},
    {name:"rate limit",status:429,code:"GROQ_HTTP_429",retryAfter:"60",mock:()=>response(429,{error:{message:"mock rate limit"}},{"retry-after":"60"})},
    {name:"provider unavailable",status:503,code:"GROQ_HTTP_503",mock:()=>response(503,{error:{message:"mock unavailable"}})},
    {name:"timeout",status:503,mock:()=>{const e=new Error("mock timeout");e.name="TimeoutError";throw e;}},
    {name:"network failure",status:503,mock:()=>{throw new TypeError("mock network failure");}},
    {name:"invalid JSON",status:502,code:"GROQ_INVALID_JSON",mock:()=>response(200,{choices:[{message:{content:"not JSON"}}]})},
    {name:"missing advice",status:502,code:"GROQ_INVALID_SCHEMA",mock:()=>providerResult({risk:"safe",confidence:90,reasons:["Mock"]})}
  ];
  for(const scenario of scenarios)for(const mode of ["groq","hybrid","dasf"]){
    await test(`${scenario.name}: ${mode}`,async()=>{
      const target=scenario.app||app;
      if(scenario.mock)target.setProvider(scenario.mock);
      const r=await analyze(target,probes.suspicious,mode);
      if(mode==="groq"){
        assert.equal(r.status,scenario.status);
        assert.ok(r.body.error);
        if(scenario.code)assert.equal(r.body.errorCode,scenario.code);
      }else{
        assert.equal(r.status,200);assert.equal(r.body.method,mode+"-fallback");
        assert.equal(r.body.fallbackUsed,true);assert.equal(r.body.decisionStatus,"fallback");
        assert.equal(r.body.risk,"suspicious");assert.equal(r.body.fallbackHttpStatus,scenario.status);
        if(scenario.code)assert.equal(r.body.fallbackErrorCode,scenario.code);
      }
      if(scenario.retryAfter)assert.equal(r.body.retryAfter,scenario.retryAfter);
    },"fallback");
  }
  await test("Rules works without API configuration",async()=>{
    const r=await analyze(noKey,probes.safe,"rules");
    assert.equal(r.status,200);assert.equal(r.body.risk,"safe");assert.equal(noKey.calls,0);
  },"rules");
  // These are deliberately stricter than the original implementation.
  // Existing code may fail them; report the failure rather than hiding it.
  for(const [name,bad] of [["null",null],["numeric string","90"],["fraction",9.5],["negative",-1],["over 100",101]]){
    await test("Reject invalid confidence: "+name,async()=>{
      app.setProvider(()=>providerResult(assessment("safe",bad)));
      const r=await analyze(app,probes.safe,"groq");
      assert.equal(r.status,502);assert.equal(r.body.errorCode,"GROQ_INVALID_SCHEMA");
    },"strict-schema");
  }
  await test("Reject JSON null as schema error",async()=>{
    app.setProvider(()=>providerResult(null));const r=await analyze(app,probes.safe,"groq");
    assert.equal(r.status,502);assert.equal(r.body.errorCode,"GROQ_INVALID_SCHEMA");
  },"strict-schema");
  const report={generatedAt:new Date().toISOString(),sourceFile:path.basename(sourcePath),
    sourceSha256:crypto.createHash("sha256").update(source).digest("hex"),
    testType:"Offline route contract with simulated Groq responses; no live API, no HTTP transport.",
    total:tests.length,passed:tests.filter(t=>t.passed).length,failed:tests.filter(t=>!t.passed).length,
    tests};
  const dir=path.join(__dirname,"results");fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"dasf-test-results-"+new Date().toISOString().replace(/[:.]/g,"-")+".json");
  fs.writeFileSync(file,JSON.stringify(report,null,2)+"\n");
  console.log(`\n${report.passed}/${report.total} checks passed. Saved: ${file}`);
  if(report.failed)process.exitCode=1;
}
main().catch(e=>{console.error("Test harness stopped:",e.message);process.exitCode=1;});
