import { modelID } from "../factory/local.mjs"
import {cheap,select as route} from "../factory/admit.mjs"
// Export digests and the edited brief. Only a trusted host opens the private journal.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { challenge, manifest, validate } from "../apron/custom.mjs"
import { editInput, expandEdit, editFormat } from "./edit-grammar.mjs"
import { Apron,features } from "../dist/apron.js"
import { Edit, generate } from "../dist/apron-custom.js"
import * as Evidence from "../dist/agent/GenerationEvidence.js"
import { stores, readGeneration, byPath } from "./store.mjs"

export const sha = data => createHash("sha256").update(data).digest("hex")
const json = path => JSON.parse(readFileSync(path,"utf8"))
// The two already audited manifests predate durable per-action receipts.
// Neither can be used to resume generation.
const legacy = new Set([
  "77d82f3c48ab35f61cfd5bb4d904756008082d096396fadb86dc40e49f4e1267",
  "80730bedf64ee497a3dda14105d97bdcc3e4d2630c0b3f15914472010b08c19e",
])
const jobs = plan => plan.lanes.flatMap(l=>[l.docs,l.tests,l.implementation])
const select = (paths,hashes) => Object.fromEntries(paths.map(path=>[path,hashes[path]]))

// The agent-authored edit predates per-action receipts. This opt-in import
// pins it exactly, retains its date and never manufactures new model evidence.
export const reviewedEditDigest="4bef8c1106109cf26b32f589d295ba1cca11b7c10270050aad656277d662af75"
export function importReviewedEdit(){
  const manifest=verifyRecipe(json("clients/generation.json"))
  assert.ok(legacy.has(sha(JSON.stringify(manifest))))
  const edit={...manifest.edit,origin:"pinned-prior-edit"}
  verifyEdit(edit)
  return edit
}
export function verifyEdit(edit) {
  if(edit.origin==="pinned-prior-edit"){
    const {origin,...original}=edit
    assert.equal(sha(JSON.stringify(original)),reviewedEditDigest)
    assert.equal(original.editSha256,challenge.editSha256)
    return validate(original.revised)
  }
  const revised=validate(edit.revised)
  const row=Effect.runSync(Evidence.verifyEvidence(edit.evidence))
  assert.equal(row.executionId,edit.executionId)
  assert.equal(row.status,"unverified")
  assert.ok([cheap,modelID].includes(row.generation.model))
  assert.equal(row.generation.action,Edit.name)
  assert.equal(row.generation.promptSha256,challenge.editSha256)
  assert.equal(row.generation.taskSha256,challenge.editSha256)
  assert.equal(edit.editSha256,challenge.editSha256)
  assert.deepEqual(row.generation.inputs,[])
  assert.deepEqual(row.repairs,[])
  assert.deepEqual(row.generation.outputs.map(f=>f.path),["raw.json","revised.json"])
  assert.equal(byPath(row.generation.outputs)["revised.json"],sha(JSON.stringify(revised)))
  return revised
}

export async function collectEdit(root) {
  const edit=json(join(root,"edit.json"))
  if(edit.origin==="pinned-prior-edit"){verifyEdit(edit);return edit}
  const records=await Effect.runPromise(readGeneration(root,edit.executionId).pipe(Effect.provide(stores(root))))
  assert.deepEqual([...records.values()],[edit.evidence])
  const meta=json(join(root,"requests/edit.json"))
  assert.equal(meta.systemSha256,edit.evidence.generation.systemSha256)
  assert.deepEqual(meta.model,[edit.evidence.generation.model])
  assert.equal(meta.promptSha256,challenge.editSha256)
  if(meta.model[0]===modelID){
    const replacements=readFileSync(join(root,"requests/replacements.json.txt"),"utf8")
    assert.equal(meta.modelInputSha256,sha(editInput(challenge.edit)))
    assert.equal(meta.systemSha256,sha(editFormat))
    assert.equal(meta.replacementsSha256,sha(replacements))
    const raw=readFileSync(join(root,"edit/raw.json"),"utf8")
    assert.equal(meta.outputSha256,sha(raw))
    assert.equal(expandEdit(features,replacements),raw)
  }
  for(const file of edit.evidence.generation.outputs)
    assert.equal(sha(readFileSync(join(root,"edit",file.path))),file.sha256)
  assert.deepEqual(validate(json(join(root,"edit/raw.json"))),verifyEdit(edit))
  return edit
}

export function verifyRecipe(record) {
  const historical=legacy.has(sha(JSON.stringify(record)))
  if(historical) assert.deepEqual(record.model,[cheap])
  const models=new Set([historical || record.edit.origin==="pinned-prior-edit" ? cheap : record.edit.evidence.generation.model])
  assert.equal(record.edit.editSha256,challenge.editSha256)
  const edited=historical?validate(record.edit.revised):verifyEdit(record.edit)
  if(!historical) assert.equal(record.rust.editDigest,record.edit.origin==="pinned-prior-edit"?reviewedEditDigest:record.edit.evidence.evidenceDigest)
  assert.equal(record.rust.revisedSha256,sha(JSON.stringify(edited)))
  assert.ok(record.rust.startedAt>=record.edit.completedAt)
  for (const [stage,plan] of [["swift",Apron],["rust",generate(edited)]]) {
    const receipt=record[stage]
    assert.deepEqual(receipt.actions,manifest(plan))
    assert.deepEqual(receipt.initialFiles,[])
    assert.deepEqual(Object.keys(receipt.generated).sort(),plan.outputs.toSorted())
    if(historical) continue
    assert.equal(receipt.status,"unverified")
    assert.deepEqual(Object.keys(receipt.records).sort(),Object.keys(receipt.actions).sort())
    const reused=[]
    const repairs={}
    for(const job of jobs(plan)) {
      const name=job.action.name
      const row=Effect.runSync(Evidence.verifyEvidence(receipt.records[name]))
      const gen=row.generation
      assert.equal(row.executionId,receipt.executionId)
      assert.equal(row.status,"unverified")
      const role=job.path.startsWith("docs/")?"spec":job.path.startsWith("test/")?"test":
        job.path.startsWith("src/contracts.")?"contract":job.path.startsWith("src/integration.")?"integration":"implementation"
      assert.equal(gen.model,route(role,0,receipt.policy??"cheap"))
      models.add(gen.model)
      assert.equal(gen.action,name)
      assert.equal(gen.promptSha256,receipt.actions[name])
      assert.deepEqual(byPath(gen.inputs),select(job.reads,receipt.generated))
      assert.deepEqual(byPath(gen.outputs),select(job.writes,receipt.generated))
      assert.deepEqual(Object.keys(byPath(row.effectiveOutputs)).sort(),job.writes.toSorted())
      for(const {path,sha256} of row.effectiveOutputs) {
        const before=receipt.generated[path]
        if(before!==sha256) repairs[path.replace(/^src\//,"")]={before,after:sha256}
      }
      if(gen.origin.reused) reused.push(job.path)
    }
    assert.deepEqual(repairs,receipt.review.changes)
    assert.deepEqual(reused.sort(),receipt.reused.toSorted())
  }
  assert.deepEqual([...models].sort(),record.model.toSorted())
  return record
}

export async function collect(root,stage,plan) {
  const receipt=json(join(root,stage+".json"))
  const records=await Effect.runPromise(readGeneration(root,receipt.executionId).pipe(Effect.provide(stores(root))))
  const generated={}
  const reused=[]
  assert.equal(records.size,jobs(plan).length)
  for(const job of jobs(plan)) {
    const name=job.action.name
    const row=records.get(name)
    const gen=row.generation
    const base=join(root,"requests",stage+"-"+job.path.replaceAll("/","-"))
    const dispatch=json(base+".dispatch")
    const meta=json(base+".json")
    assert.deepEqual(meta.model,[gen.model])
    assert.equal(meta.systemSha256,gen.systemSha256)
    assert.equal(meta.promptSha256,gen.taskSha256)
    assert.equal(Boolean(meta.reused),gen.origin.reused)
    assert.deepEqual(dispatch.evidence,Effect.runSync(Evidence.createEvidence(gen)))
    assert.equal(dispatch.prompt,sha(job.prompt))
    assert.deepEqual(dispatch.inputs,byPath(gen.inputs))
    assert.deepEqual(dispatch.outputs,byPath(gen.outputs))
    for (const path of job.writes) {
      generated[path]=sha(readFileSync(join(root,stage,path)))
      assert.equal(dispatch.outputs[path],generated[path],path)
      if(!path.startsWith("src/") && path!=="Cargo.toml") continue
      assert.equal(sha(readFileSync(join(root,stage+"-review",path))),byPath(row.effectiveOutputs)[path])
    }
    if(meta.reused) reused.push(job.path)
  }
  return {...receipt,workspace:receipt.executionId,generated,reused,records:Object.fromEntries(records)}
}

if(import.meta.main) {
  const [base,swift,rust,out]=process.argv.slice(2).map(path=>resolve(path))
  const calls=[...new Set([base,swift,rust])].flatMap(dir=>readdirSync(join(dir,"requests"))
    .filter(n=>n.endsWith(".json")).map(n=>({name:n,...json(join(dir,"requests",n))}))).filter(c=>!c.reused)
  const edit=await collectEdit(base)
  const swiftRun=await collect(swift,"swift",Apron)
  const rustRun=await collect(rust,"rust",generate(validate(edit.revised)))
  const generations=[...Object.values(swiftRun.records),...Object.values(rustRun.records)]
  const record=verifyRecipe({
    model:[...new Set([edit.origin==="pinned-prior-edit"?cheap:edit.evidence.generation.model,...generations.map(r=>r.generation.model)])],
    calls:calls.length,timedOutOrUnknown:calls.filter(c=>c.costUSD==null).map(c=>c.name),
    reportedUSD:calls.every(c=>Number.isFinite(c.costUSD))?calls.reduce((sum,c)=>sum+c.costUSD,0):null,
    edit,swift:swiftRun,rust:rustRun,
  })
  writeFileSync(out,JSON.stringify(record,null,2)+"\n",{flag:"wx"})
}
