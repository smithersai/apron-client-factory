// Exercise the actual pinned history without executing or compiling generated code.
import {test} from "node:test"
import assert from "node:assert/strict"
import {mkdtempSync, readFileSync, writeFileSync,rmSync} from "node:fs"
import {join,resolve} from "node:path"
import {tmpdir} from "node:os"
import {spawnSync} from "node:child_process"
import {DatabaseSync} from "node:sqlite"
import {loadProduct,editProduct} from "../history/software-factory/prompts.mjs"
import {runFactory,previewSteps} from "../history/software-factory/engine.mjs"
import {sha256, verifySeedDir, readSeedManifest, exportSeedEntry, verifySeedEntry} from "../history/software-factory/cache.mjs"
import {FIXED_MODEL,computeProviderId} from "./generate.mjs"
import {buildNativeClient} from "../history/software-factory/build.mjs"

test("real receipts, empty roots, offline replay, one-change invalidation and source integrity",async t=>{
  const root=mkdtempSync(join(tmpdir(),"sealed-apron-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const seedDir=resolve("factory/records")
  const expectedSeedDigest=readFileSync(seedDir+".sha256","utf8").trim()
  const verified=verifySeedDir(seedDir,expectedSeedDigest)
  assert.equal(verified.models.length,1)
  assert.equal(verified.models[0],FIXED_MODEL)
  const providerId=computeProviderId()
  assert.ok(verified.entries.every(e=>e.provider===providerId))
  const product=loadProduct("factory/product.json")
  const rust=editProduct(product,{language:"rust"})
  const mentions=editProduct(product,{prioritizeMentions:true})
  const opts={mode:"replay",model:FIXED_MODEL,providerId,seedDir,expectedSeedDigest}
  const replay=(name,changes={})=>runFactory({...opts,product,outDir:join(root,name),...changes})
  const swift=await replay("swift")
  const alt=await replay("rust",{product:rust})
  const changed=await replay("mentions",{product:mentions})
  const db=new DatabaseSync(join(root,"swift/store/factory.sqlite"),{readOnly:true})
  try {
    const count=table=>db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n
    assert.equal(count("flows_step_cache"),verified.totalEntries)
    assert.equal(count("flows_step_cache_recorded"),0,"Imported records must not claim local provenance")
  } finally { db.close() }
  const keys=new Set()
  for (const run of [swift,alt,changed]){
    assert.equal(run.hits,7)
    assert.equal(run.misses,0)
    assert.equal(run.tokens,0)
    assert.equal(run.usd,0)
    assert.equal(run.journaledEvidenceCount,7)
    for(const step of run.steps){
      keys.add(step.stepKey)
      assert.equal(step.cache,"hit")
      assert.equal(sha256(readFileSync(join(run.workDir,step.path))),step.sha256)
    }
  }
  for(const [product,run] of [[loadProduct("factory/product.json"),swift],[rust,alt],[mentions,changed]]){
    const preview=await previewSteps({...opts,product})
    assert.ok(preview.every(step=>step.status==="reuse"))
    assert.deepEqual(Object.fromEntries(preview.map(s=>[s.stepId,s.stepKey])),Object.fromEntries(run.steps.map(s=>[s.stepId,s.stepKey])))
  }
  assert.equal(keys.size,15)
  assert.equal(verified.totalEntries,keys.size,"Unexpected unreferenced output in public seed")
  const common=run=>run.steps.filter(s=>swift.steps.some(a=>a.stepKey===s.stepKey)).map(s=>s.stepId).sort()
  assert.deepEqual(common(alt),["spec"])
  assert.deepEqual(common(changed),["composer","contracts","reducer","spec","workflow"])
  const swiftOnly=join(root,"swift-records")
  const {manifest}=readSeedManifest(seedDir)
  for(const s of swift.steps){
    const e=manifest.entries[s.stepKey]
    assert.equal(e.evidence.generation.origin.executionId,s.originExecutionId)
    const {blobs}=verifySeedEntry(e,seedDir)
    const {entryDigest,...rest}=e
    assert.equal(exportSeedEntry(swiftOnly,rest,new Map([[s.path,blobs.get(s.sha256)]])).entryDigest,entryDigest)
  }
  const subset={seedDir:swiftOnly,expectedSeedDigest:verifySeedDir(swiftOnly).manifestSha256}
  const missing=id=>err=>err.factoryReport?.missedSteps.some(s=>s.stepId===id)&&/cache miss/i.test(err.message)
  await assert.rejects(replay("cold-rust",{...subset,product:rust}),missing("contracts"))
  await assert.rejects(replay("cold-feature",{...subset,product:mentions}),missing("inbox"))
  await assert.rejects(replay("unknown",{product:editProduct(product,{inboxNote:"Sort all emergency messages first"})}),missing("inbox"))
  await assert.rejects(replay("different-adapter",{providerId:"other"}),missing("spec"))
  await assert.rejects(replay("different-model",{model:"other"}),missing("spec"))
  await assert.rejects(replay("wrong-pin",{expectedSeedDigest:"0".repeat(64)}),/digest mismatch/)
  await assert.rejects(replay("swift"),/empty workspace/)
  writeFileSync(join(swift.workDir,"src/inbox.swift"),"unauthorized source")
  assert.throws(()=>buildNativeClient({workspaceDir:swift.workDir,product,outDir:join(root,"build"),allowBuild:true}),/Unrecorded source change/)
  for(const args of [["--author","--build"],["--invalid"],["--out",root]]){
    const result=spawnSync(process.execPath,["factory/generate.mjs","--out",root,...args],{encoding:"utf8"})
    assert.equal(result.status,1)
  }
})
