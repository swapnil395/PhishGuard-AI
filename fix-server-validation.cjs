/*
 * Optional narrowly scoped patch to the pasted Groq server.js.
 * Usage: node fix-server-validation.cjs server.js
 * Preserves scoring, thresholds, prompts, and fusion policies.
 * Creates a timestamped backup first. Stop your running server before patching.
 */
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const file=path.resolve(process.argv[2]||path.join(__dirname,"server.js"));
let original=fs.readFileSync(file,"utf8");
let changed=original;
const eol=original.includes("\r\n")?"\r\n":"\n";
function replaceOnce(before,after){
  before=before.replace(/\n/g,eol);after=after.replace(/\n/g,eol);
  if(changed.split(before).length!==2)throw Error("Expected code anchor not found exactly once. No changes made. Please inspect the server manually.");
  changed=changed.replace(before,after);
}
try{
  replaceOnce(
    "  const risk = normalizeRisk(parsed.risk);",
    `  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = new Error("Groq response did not match the expected assessment schema.");
    error.status = 502;
    error.code = "GROQ_INVALID_SCHEMA";
    throw error;
  }

  const risk = normalizeRisk(parsed.risk);`);
  replaceOnce("  const confidence = Number(parsed.confidence);","  const confidence = parsed.confidence;");
  replaceOnce("    !Number.isFinite(confidence) ||",`    !Number.isInteger(confidence) ||
    confidence < 0 ||
    confidence > 100 ||`);
  replaceOnce("    confidence: Math.max(0, Math.min(100, confidence)),","    confidence,");
  const stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const backup=file+"."+stamp+".bak";
  fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);
  const tmp=file+".research-patch.tmp";
  fs.writeFileSync(tmp,changed,{flag:"wx"});
  fs.renameSync(tmp,file);
  console.log("Patched only response validation. Backup: "+backup);
}catch(e){console.error(e.message);process.exitCode=1;}
