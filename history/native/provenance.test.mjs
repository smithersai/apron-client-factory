// Offline transport fixture only. No provider credentials, real model or client execution.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { collect, collectEdit, verifyRecipe } from "./provenance.mjs"
import { Apron } from "../dist/apron.js"
import { generate } from "../dist/apron-custom.js"

const recipe=JSON.parse(readFileSync("clients/generation.json"))
test("only exact historical manifests qualify for the legacy review path",()=>{
  verifyRecipe(recipe)
  const stale=structuredClone(recipe)
  stale.swift.generated["src/accounts.swift"]="0".repeat(64)
  assert.throws(()=>verifyRecipe(stale))
})

test("real factory with a scripted CLI journals every action and rejects stale reuse",async t=>{
  const temp=mkdtempSync(join(tmpdir(),"offline-factory-"))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const original=join(temp,"first"),next=join(temp,"second")
  writeFileSync(join(temp,"briefs.json"),JSON.stringify(recipe.edit.revised))
  // This is the ONLY command on PATH. Its data lives entirely in this disposable test.
  writeFileSync(join(temp,"factory-fixture.cjs"),`#!${process.execPath}
const task=require("node:fs").readFileSync(0,"utf8")
const model=process.argv[process.argv.indexOf("--model")+1]
let result="// fixture "+task.split("\\n")[0]
if(!task.startsWith("Output: ")) result=require("node:fs").readFileSync(process.env.HOME+"/briefs.json","utf8")
if(task.startsWith("Output: src/integration.swift")) result+=' method: "message_send"'
if(task.startsWith("Output: docs/accounts.md")) result+=" "+model
console.log(JSON.stringify({result,modelUsage:{[model]:{}},total_cost_usd:0,duration_ms:0}))
`,{mode:0o700})
  let policy="cheap"
  function execute(...args) {
    return spawnSync(process.execPath,["history/native/generate.mjs",...args],{
      env:{FACTORY_FIXTURE:"1",FACTORY_POLICY:policy,PATH:temp,HOME:temp,TMPDIR:temp},timeout:60000,encoding:"utf8",
    })
  }
  const run=(...args)=>{
    const result=execute(...args)
    assert.equal(result.status,0,result.stderr.slice(-1600))
  }
  run(original,"swift")
  run(original,"edit")
  const edit=await collectEdit(original)
  run(original,"rust")
  const swift=await collect(original,"swift",Apron)
  const rust=await collect(original,"rust",generate(recipe.edit.revised))
  const pair={model:recipe.model,edit,swift,rust}
  verifyRecipe(pair)
  const path=join(temp,"recipe.json")
  const cli=spawnSync(process.execPath,["history/native/provenance.mjs",original,original,original,path],
    {env:{PATH:temp,HOME:temp,TMPDIR:temp},encoding:"utf8",timeout:30000})
  assert.equal(cli.status,0,cli.stderr.slice(-800))
  const exported=verifyRecipe(JSON.parse(readFileSync(path)))
  assert.equal(exported.calls,61)
  assert.equal(exported.reportedUSD,0)
  assert.deepEqual(exported.swift.generated,swift.generated)
  assert.deepEqual(exported.rust.generated,rust.generated)
  assert.equal(Object.keys(swift.records).length,30)
  assert.equal(Object.keys(rust.records).length,30)
  assert.equal(swift.records["Apron/src/integration.swift"].repairs.length,1)
  assert.throws(()=>verifyRecipe({...pair,rust:{...rust,editDigest:"0".repeat(64)}}))
  const altered=structuredClone(pair)
  delete altered.rust.records["ApronCustom/src/accounts.rs"]
  assert.throws(()=>verifyRecipe(altered))
  // Change a policy. The scripted expert changes only the accounts brief.
  // Its implementation invalidates even with an unchanged implementation model.
  policy="mixed"
  const mixed=join(temp,"mixed")
  run(mixed,"swift",original)
  const mixedRun=await collect(mixed,"swift",Apron)
  assert.ok(!mixedRun.reused.includes("src/accounts.swift"))
  assert.equal(mixedRun.reused.length,7)
  assert.ok(mixedRun.reused.includes("src/rooms.swift"))
  verifyRecipe({...pair,model:["claude-haiku-5-5","claude-sonnet-4-6"],swift:mixedRun})
  assert.throws(()=>verifyRecipe({...pair,swift:mixedRun}))
  policy="cheap"
  // No inference is possible from here. An unchanged job must restore exact raw bytes.
  writeFileSync(join(temp,"factory-fixture.cjs"),"#!"+process.execPath+"\nprocess.exit(80)")
  run(next,"swift",original)
  const second=await collect(next,"swift",Apron)
  assert.equal(second.reused.length,30)
  assert.deepEqual(second.generated,swift.generated)
  for (const row of Object.values(second.records)) {
    assert.equal(row.generation.origin.executionId,swift.executionId)
    assert.equal(row.status,"unverified")
  }
  const meta=join(next,"requests","swift-docs-contracts.md.json")
  writeFileSync(meta,JSON.stringify({...JSON.parse(readFileSync(meta)),model:["other"]}))
  await assert.rejects(collect(next,"swift",Apron))
  writeFileSync(join(original,"swift/docs/contracts.md"),"changed")
  const failed=execute(join(temp,"third"),"swift",original)
  assert.notEqual(failed.status,0)
  assert.match(failed.stderr,/raw outputs changed/)
})
