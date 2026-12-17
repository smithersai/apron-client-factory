// CI uses only the committed GenerationEvidence and records. No model is configured.
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs"
import {resolve,join} from "node:path"
import {editProduct,loadProduct} from "../history/software-factory/prompts.mjs"
import {runInterop} from "../history/software-factory/interop.mjs"
import {runFactory} from "../history/software-factory/engine.mjs"
import {sha256,verifySeedDir} from "../history/software-factory/cache.mjs"

const read=path=>JSON.parse(readFileSync(path))
const root=resolve(".vibe/apron")
mkdirSync(root,{recursive:true})
const dir=mkdtempSync(join(root,"check-"))
console.log(dir)
// Exercise the real browser-return socket with only the shared native host.
const callbackHome=mkdtempSync(join(dir,"callback-"))
const driver=join(callbackHome,"browser-return")
execFileSync("clang",["-Wall","-O2","-fobjc-arc","-DAPRON_CALLBACK_CHECK","history/native/observe.m",
  "clients/support/window.m","-framework","AppKit","-framework","Security","-o",driver],{stdio:"inherit"})
const callbackProfile=readFileSync("history/software-factory/offline.sb","utf8")+
  "\n(allow network-inbound (local ip \"localhost:*\"))\n(allow network-outbound (remote ip \"localhost:*\"))"
execFileSync("/usr/bin/sandbox-exec",["-D","WORK="+callbackHome,"-p",callbackProfile,driver,"callback","test"],{
  env:{HOME:callbackHome,CFFIXED_USER_HOME:callbackHome,TMPDIR:callbackHome,PATH:"/usr/bin:/bin"},
  cwd:callbackHome,stdio:"inherit",timeout:20000,
})
const seedDir=resolve("factory/records")
const expectedSeedDigest=readFileSync("factory/records.sha256","utf8").trim()
assert.match(expectedSeedDigest,/^[a-f0-9]{64}$/)
const records=verifySeedDir(seedDir,expectedSeedDigest)
const original=loadProduct("factory/product.json")
assert.equal(original.language,"swift")
assert.equal(original.features.inbox.policy.prioritizeMentions,false)
const rust=editProduct(original,{language:"rust"})
assert.deepEqual({...rust,language:"swift"},original)
const variants={swift:original,rust,mentions:editProduct(original,{prioritizeMentions:true})}
// Exercise design choices independently from model-generated feature changes.
variants.presenter={...original,presentation:{accent:"ember",reading:"large",privateOnLaunch:true,slashSearch:true}}
variants.navigator={...rust,presentation:{accent:"teal",reading:"standard",privateOnLaunch:false,slashSearch:true}}
const reports={}
const cacheKeys={}
for(const [name,product] of Object.entries(variants)){
  const productPath=join(dir,name+".json")
  writeFileSync(productPath,JSON.stringify(product))
  const out=join(dir,name)
  const run=await runFactory({product,mode:"replay",seedDir,expectedSeedDigest,outDir:out})
  assert.equal(run.hits,7)
  assert.equal(run.misses,0)
  assert.equal(run.journaledEvidenceCount,7)
  assert.equal(run.tokens,0)
  cacheKeys[name]=Object.fromEntries(run.steps.map(s=>[s.stepId,s.stepKey]))
  for(const s of run.steps){
    assert.equal(s.cache,"hit")
    assert.ok(s.priorReceiptDigest)
    assert.equal(sha256(readFileSync(join(run.workDir,s.path))),s.sha256)
    assert.equal(records.entries.find(e=>e.stepKey===s.stepKey)?.model,run.provider.model)
  }
  const buildDir=join(out,"build")
  const call=(...args)=>execFileSync(process.execPath,["factory/cli.mjs",...args,"--product",productPath],{stdio:"inherit"})
  call("build","--workspace",run.workDir,"--out",buildDir,"--allow-build")
  call("verify","--build",buildDir,...(name==="presenter"?["--preview"]:[]))
  const proof=read(join(buildDir,"verification-report.json"))
  const build=read(join(buildDir,"build-manifest.json"))
  assert.equal(build.executionId,run.executionId)
  assert.equal(build.seedDigest,expectedSeedDigest)
  assert.equal(build.executableSha256,proof.executableSha256)
  assert.equal(proof.ok,true)
  assert.equal(proof.presentation.ok,true)
  assert.equal(proof.account.guestWrites,0)
  assert.equal(proof.account.draftTransfer,"explicit")
  assert.equal(proof.account.pkce,true)
  if(name==="presenter"){
    assert.equal(proof.previews.length,8)
    assert.equal(new Set(proof.previews.map(p=>p.sha256)).size,8)
    for(const image of proof.previews){
      assert.equal(sha256(readFileSync(join(buildDir,"previews",image.filename))),image.sha256)
    }
  }
  assert.deepEqual(proof.presentation.first,proof.presentation.restart)
  assert.equal(proof.propertyFuzz.cases,95)
  assert.equal(proof.propertyFuzz.events,1127)
  reports[name]={buildDir,proof,replayMs:run.elapsedMs}
}
const common=name=>Object.keys(cacheKeys.swift).filter(k=>cacheKeys.swift[k]===cacheKeys[name][k]).sort()
assert.deepEqual(common("rust"),["spec"])
assert.deepEqual(common("mentions"),["composer","contracts","reducer","spec","workflow"])
assert.deepEqual(cacheKeys.swift,cacheKeys.presenter)
assert.deepEqual(cacheKeys.rust,cacheKeys.navigator)
for(const [baseline,styled] of [["swift","presenter"],["rust","navigator"]]){
  assert.notEqual(reports[baseline].proof.executableSha256,reports[styled].proof.executableSha256)
  assert.deepEqual(reports[baseline].proof.inboxPolicy,reports[styled].proof.inboxPolicy)
}
const {swift,rust:other,mentions}=reports
assert.equal(swift.proof.propertyFuzz.projectionDigest,other.proof.propertyFuzz.projectionDigest)
assert.deepEqual(swift.proof.inboxPolicy,other.proof.inboxPolicy)
assert.notDeepEqual(swift.proof.inboxPolicy.observedOrder,mentions.proof.inboxPolicy.observedOrder)
const unseen=editProduct(original,{inboxNote:"Unknown offline change must require an author."})
await assert.rejects(runFactory({product:unseen,seedDir,expectedSeedDigest,outDir:join(dir,"unseen")}),
  error=>error.factoryReport?.missedSteps.some(s=>s.stepId==="inbox") && /cache miss/i.test(error.message))
const interop=await runInterop({swiftBuildDir:swift.buildDir,rustBuildDir:other.buildDir,outDir:join(dir,"interop")})
assert.equal(interop.ok,true)
assert.equal(interop.directions.length,2)
writeFileSync(join(dir,"check.json"),JSON.stringify({reports,cacheKeys,interop},null,2)+"\n")
console.log("Verified Swift, Rust, mentions, presenter, navigator, offline miss and bidirectional loopback",dir)
