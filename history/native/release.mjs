import { requireReviewedChecks } from "./release-gate.mjs"
import { nativeProperties } from "../factory/hidden.mjs"
import { recorder,local } from "../factory/report.mjs"
// Build and observe only reviewed source. The generation directory is never executable input.
import { promisify } from "node:util"
import { randomUUID } from "node:crypto"
import { stores, publishRelease, storeFiles } from "./store.mjs"
import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { existsSync, copyFileSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Flow, Action, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { memory } from "../runtime.mjs"
import { FlowEngine } from "@smthrs/engine"
import { gradePair, treeDigest } from "../apron/custom.mjs"
import { verifyRecipe, sha } from "./provenance.mjs"
import { root as native, executable } from "./replay.mjs"
import { checkBinary, checkManifest } from "./custom/verify.mjs"
import { verify } from "./verify.mjs"

const read=path=>JSON.parse(readFileSync(path,"utf8"))
const executionId = "release-"+randomUUID()
const customization=existsSync("clients/variant.json")?read("clients/variant.json"):null
const generationDigest=sha(readFileSync("clients/generation.json"))
const recipe=verifyRecipe(read("clients/generation.json"))
mkdirSync(native,{recursive:true})
const root=mkdtempSync(join(native,"check-"))
console.log("Release run",root)
const trace=recorder("reviewed", "native-release",root)
const results=join(root,"observations")
mkdirSync(results)
const release=join(root,"release")
const command=(file,...args)=>{
  const processResult=spawnSync(file,args,{stdio:"inherit",env:{...process.env,APP_OUT:release,RELEASE_OBSERVER:"1"}})
  if(processResult.error || processResult.status!==0) throw processResult.error ?? Error(file+" failed "+(processResult.signal??processResult.status))
  return processResult.status
}
const digest=path=>sha(readFileSync(path))
const save=(name,record)=>writeFileSync(join(results,name+".json"),JSON.stringify(record,null,2)+"\n",{flag:"wx"})
const inputHashes=lang=>{
  const files=readdirSync("clients/"+lang+"/src").sort().map(f=>"src/"+f)
  if(lang==="rust") files.push("Cargo.toml","Cargo.lock")
  return Object.fromEntries([
    ...files.map(f=>[f,digest("clients/"+lang+"/"+f)]),
    ...["support/window.m","support/window.h","support/main.c"].map(f=>[f,digest("clients/"+f)]),
  ])
}
const objects=lang=>({
  core:digest(join(release,lang==="swift"?"harbor.o":"librelay.a")),
  window:digest(join(release,"window.o")),
})
const inputsBefore={swift:inputHashes("swift"),rust:inputHashes("rust")}
const built={}, observers={}
let observerExit, properties
const verified={}
const capture=async (app,lang)=>{
  const { projections,executableSha256 }=verified[app]
  const a=read(join(results,app+"-first.json")), b=read(join(results,app+"-restart.json"))
  const inputs=inputHashes(lang)
  assert.deepEqual(inputs,inputsBefore[lang],"Sources changed during the build")
  assert.deepEqual(objects(lang),built[lang].objects,"Objects changed after linking")
  assert.equal(built[lang].binary,executableSha256)
  assert.equal(executableSha256,digest(executable(app,root)))
  const observerSha256=digest(join(results,app+"-observer"))
  const compilerExit=read(join(release,app+".exit"))
  const version=readFileSync(join(release,app+".compiler"),"utf8").split("\n")[0]
  assert.match(version,lang==="swift"?/Swift version/:/^rustc /)
  const {rendering,draft,triage,customSession,...session}=a
  assert.equal(customSession,Boolean(customization))
  return {
    ...recipe[lang],
    build:{compiler:lang==="swift"?"swiftc":"rustc",version,exit:compilerExit,testExit:observerExit,
      inputs,tree:treeDigest(inputs),executable:executableSha256},
    evidence:{
      kind:"reviewed", compilerExit, observerExit, observerSha256,
      linkedObjects:built[lang].objects,observerObjects:observers[lang],
      release:"Executable replay and endpoint tests", controller:"Offscreen AppKit with a scripted WebSocket peer",
      events:"AppKit",network:"deny-outbound-ip",
      changedSinceGeneration:Object.keys(inputs).filter(f=>inputs[f]!==recipe[lang].generated[f]).sort(),
    },
    capture:{...session,releaseSha256:executableSha256,native:{...session.native,executableSha256:observerSha256},
      projections,desktop:{...draft,...b.draft,...rendering}},
    ...(triage && {triage:{...triage,...b.triage}}),
  }
}

const sources=["clients/**","history/factory/**","history/native/**","history/apron/**","history/dist/**"]
const action=(name,writes,reads=[])=>Action.make("ApronFactory/"+name,{
  payload:{},success:Schema.String,error:Schema.String,tier:"compensable",
  effects:{tier:"compensable",reads:[...sources,...reads],writes,mode:"expected",onConflict:"serialize"},
})
const dir=root.slice(process.cwd().length+1)
const binaries=dir+"/release/**", observations=dir+"/observations/**"
const Build=action("BuildReviewedClients",[binaries,dir+"/target/**"])
const Observe=action("ObserveNativeSessions",[observations],[binaries])
const Grade=action("GradeAndPackage",[observations,dir+"/clients/**",dir+"/packages/**",dir+"/artifacts/**",dir+"/evidence.sqlite*"],[observations,binaries])
const flow=Flow.make("ApronFactory/Release",{
  payload:{},success:Schema.String,error:Schema.String,
  effects:{reads:[...sources,binaries,observations],writes:[dir+"/**"],tier:"compensable",mode:"expected",onConflict:"serialize"},
  body:()=>Node.andThen(Build.call({}),Node.andThen(Observe.call({}),Grade.call({}))),
})
const handler=(action,task)=>action.toLayer(()=>Effect.tryPromise({
  try:async()=>{
    console.log(action.name)
    const start=performance.now()
    let outcome="fail"
    try {
      const message=await task()
      outcome="pass"
      return message
    } finally {
      trace.add(action.name,start,trace.rows.slice(-1).map(r=>r.id),{...local,outcome})
    }
  },catch:e=>String(e.stack??e)
}))
const snapshot=()=>[release,results,join(root,"packages")].flatMap(dir=>{
  try{return readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).map(f=>{
    const path=join(f.parentPath,f.name);return path+" "+digest(path)
  })}catch(e){if(e.code==="ENOENT")return [];throw e}
})
const boundary=Layer.succeed(FlowEngine.SnapshotBoundary,{
  snapshot:()=>Effect.sync(snapshot),restore:()=>Effect.die("Rebuild in a fresh release directory"),
  diff:prior=>Effect.sync(()=>snapshot().filter(v=>!prior.includes(v))),
})
const layers=Layer.mergeAll(Interpreter.layer(flow),boundary,
  handler(Build,()=>{
    command("clients/build.sh")
    for(const [lang,app] of [["swift","Harbor"],["rust","Relay"]]) {
      built[lang]={objects:objects(lang),binary:digest(executable(app,root))}
    }
    return "Ad-hoc signatures verified"
  }),
  handler(Observe,async()=>{
    for(const lang of ["swift","rust"]) observers[lang]=objects(lang)
    // The desktop observer and binary probes have independent processes.
    // Wait for every runner to exit even when another one fails.
    const sessions=promisify(execFile)("history/native/observe.sh",[],{env:{...process.env,APP_OUT:release,RELEASE_OBSERVER:"1"},timeout:60000})
    const completed=await Promise.allSettled([
      sessions,
      nativeProperties(root,{Harbor:built.swift.binary,Relay:built.rust.binary}),
      verify("Harbor",root),verify("Relay",root)
    ])
    for(const item of completed) if(item.status==="rejected") throw item.reason
    observerExit=sessions.child.exitCode
    assert.equal(observerExit,0)
    properties=completed[1].value
    verified.Harbor=completed[2].value
    verified.Relay=completed[3].value
    return "Both observer processes restarted"
  }),
  handler(Grade,async()=>{
    const [baseline,custom]=await Promise.all([
      capture("Harbor","swift"),capture("Relay","rust")
    ])
    const pair={baseline,edit:recipe.edit,custom}
    save("properties",properties)
    trace.outcomes.properties=properties
    const score=await gradePair(pair,{reviewed:true})
    assert.equal((await gradePair(pair)).ok,false,"Reviewed repairs cannot pass as pristine generated apps")
    save("pair",pair);save("score",score)
    requireReviewedChecks(score, properties, { Harbor:built.swift.binary, Relay:built.rust.binary })
    trace.outcomes.offlineScore={passed:score.passed,total:score.total}
    assert.equal(generationDigest,digest("clients/generation.json"))
    const files=Object.fromEntries(["observations/pair.json","observations/score.json","observations/properties.json",
      ...["Harbor","Relay"].map(app=>"release/"+app+".app/Contents/MacOS/"+app)
    ].map(f=>[f,digest(join(root,f))]))
    assert.equal(files["release/Harbor.app/Contents/MacOS/Harbor"],pair.baseline.build.executable)
    assert.equal(files["release/Relay.app/Contents/MacOS/Relay"],pair.custom.build.executable)
    const customChecks={}
    if(customization){
      checkManifest(customization)
      for(const [path,hash] of Object.entries(customization.scaffoldHashes.generated)){
        assert.match(path,/^(?:clients|history)\/[a-zA-Z0-9._/-]+$/)
        assert.ok(!path.includes(".."))
        assert.equal(digest(path),hash)
      }
      for(const app of ["Harbor","Relay"]){
        customChecks[app]=checkBinary(app,root,customization.designs[app].profile,customization.briefs[app])
      }
      mkdirSync(join(root,"clients"))
      copyFileSync("clients/variant.json",join(root,"clients/variant.json"))
      files["clients/variant.json"]=digest("clients/variant.json")
    }
    const packages=join(root,"packages")
    mkdirSync(packages,{recursive:true})
    mkdirSync(join(packages,"verify"))
    const archive=promisify(execFile)
    const archived=Promise.allSettled(["Harbor","Relay"].map(async app=>{
      const command=(file,...args)=>archive(file,args,{timeout:15000})
      await command("ditto","-c","-k","--keepParent",join(release,app+".app"),join(packages,app+".zip"))
      await command("unzip","-tq",join(packages,app+".zip"))
      const extracted=join(packages,"verify")
      await command("ditto","-x","-k",join(packages,app+".zip"),extracted)
      const bundle=join(extracted,app+".app")
      await command("codesign","--verify","--strict",bundle)
      const binary=files["release/"+app+".app/Contents/MacOS/"+app]
      assert.equal(digest(join(bundle,"Contents/MacOS",app)),binary)
      assert.equal(digest(executable(app,root)),binary)
      return ["packages/"+app+".zip",digest(join(packages,app+".zip"))]
    }))
    const report=await Effect.runPromise(Effect.gen(function*(){
      const inputs={"generation.json":generationDigest}
      for(const [lang,row] of [["swift",pair.baseline],["rust",pair.custom]]) {
        for(const [name,hash] of Object.entries(row.build.inputs)){
          const path=name.startsWith("support/") ? name : lang+"/"+name
          if(inputs[path]) assert.equal(inputs[path],hash)
          inputs[path]=hash
        }
      }
      yield* storeFiles("clients",inputs)
      // Archive checks run concurrently with artifact storage. Journal a pass
      // only when both extractions and mandatory signature checks succeeded.
      for(const result of yield* Effect.promise(()=>archived)) {
        if(result.status==="rejected") throw result.reason
        const [path,hash]=result.value
        files[path]=hash
      }
      return yield* publishRelease(root,executionId,files,{
        generationDigest,source:customization?.kind??"legacy-manifest",...(customization?{customChecks}:{}),checkId:"ApronFactory/ReviewedPair",
        result:score.ok?"pass":"fail",passed:score.passed,total:score.total,
        inputs:{swift:pair.baseline.build.tree,rust:pair.custom.build.tree},
      })
    }).pipe(Effect.provide(stores(root))))
    save("provenance",report)
    return score.passed+"/"+score.total+" reviewed-client checks passed"
  }),
).pipe(Layer.provideMerge(memory))
try {
  console.log(await Effect.runPromise(flow.execute({}, {executionId}).pipe(Effect.provide(layers))))
  trace.outcomes.reviewedRelease="pass"
} finally {
  // The release package is separate from the generator and cannot qualify a raw proposal.
  trace.save()
}
