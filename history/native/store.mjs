// One private, local Smithers journal and content store per factory run.
// The caller owns the directory. No ambient database settings or cloud upload.
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared"
import * as NodeDatabase from "@smthrs/database/node/NodeDatabase"
import * as DurableWriter from "@smthrs/database/DurableWriter"
import * as Evidence from "../dist/agent/GenerationEvidence.js"
import { createHash } from "node:crypto"
import { Journal, JournalEvent, SqlJournal } from "@smthrs/journal"
import * as Migrations from "@smthrs/journal/Migrations"
import { ArtifactStore } from "@smthrs/artifacts"
import * as Digest from "effect/crypto/Digest"
import { Effect, Layer } from "effect"
import { join } from "node:path"
import { existsSync, readFileSync } from "node:fs"
import assert from "node:assert/strict"

export function stores(root) {
  const db = Layer.provideMerge(DurableWriter.layer(), NodeDatabase.layer({
    filename:join(root,"evidence.sqlite"), settings:{},
  }))
  const journal = SqlJournal.layer({capacity:128,overflow:"reject"}).pipe(
    Layer.provide(Layer.provideMerge(Migrations.layer,db)))
  const artifacts = ArtifactStore.layerFileSystem({directory:join(root,"artifacts")}).pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer,NodePath.layer)))
  return Layer.mergeAll(journal, artifacts, Digest.layerWebCrypto)
}

// Publish bytes before referencing them. Read back through the same public service.
export const storeFiles = (base, hashes) => Effect.gen(function*(){
  const store = yield* ArtifactStore.ArtifactStore
  yield* Effect.forEach(Object.entries(hashes), ([file,expected]) => Effect.gen(function*(){
    const bytes=readFileSync(join(base,file))
    const digest=yield* store.put(bytes)
    assert.equal(digest,expected,file)
    assert.ok(bytes.equals(yield* store.get(digest)),file)
  }),{concurrency:4,discard:true})
})

export const entries = hashes => Object.entries(hashes).map(([path,sha256])=>({path,sha256}))
export const byPath = rows => Object.fromEntries(rows.map(({path,sha256})=>[path,sha256]))

// Only the host passes a trusted private run directory. Never import a candidate database.
export const readGeneration = (root,executionId) => Effect.gen(function*(){
  assert.ok(existsSync(join(root,"evidence.sqlite")),"Missing trusted generation journal")
  const records = yield* Evidence.readFromJournal(executionId)
  const store = yield* ArtifactStore.ArtifactStore
  const latest = new Map()
  for (const record of records) {
    const {action,receiptDigest,outputs} = record.generation
    if (latest.has(action)) assert.equal(latest.get(action).generation.receiptDigest,receiptDigest)
    for (const file of [...outputs,...record.effectiveOutputs]) {
      const bytes = yield* store.get(file.sha256)
      assert.equal(createHash("sha256").update(bytes).digest("hex"),file.sha256)
    }
    latest.set(action,record)
  }
  assert.ok(latest.size,"Empty generation journal")
  return latest
})

export const publishGeneration = (base,receipt) => Effect.gen(function*(){
  yield* storeFiles(base,byPath(receipt.outputs))
  const raw = yield* Evidence.createEvidence(receipt)
  yield* Evidence.emit(raw)
  return raw
})

export const publishRepairs = (base,records,changes) => Effect.gen(function*(){
  const pending = new Set(Object.keys(changes))
  for (const raw of records) {
    const revised = {}
    const patch = {}
    for (const {path,sha256} of raw.generation.outputs) {
      const key = path.replace(/^src\//,"")
      const change = changes[key]
      revised[path]=sha256
      if (!change || !pending.has(key)) continue
      assert.equal(change.before,sha256)
      pending.delete(key)
      revised[path]=change.after
      patch[path]=change
    }
    if (!Object.keys(patch).length) continue
    yield* storeFiles(base,revised)
    const repaired = yield* Evidence.addRepair(raw,{
      reason:"Apron deterministic preflight", patch:JSON.stringify(patch), repairedOutputs:entries(revised),
    })
    yield* Evidence.emit(repaired,1)
  }
  assert.equal(pending.size,0,"Repair without a declared output")
})

// Reviewed clients predate per-action journals. Preserve that distinction explicitly.
export const publishRelease = (root,executionId,files,report) => Effect.gen(function*(){
  const journal=yield* Journal.Journal
  yield* storeFiles(root,files)
  const runId=JournalEvent.companionRunId("native-release",executionId)
  const payload={executionId,kind:"reviewed",files,...report}
  yield* journal.emitDurableUnfenced(new JournalEvent.Input({
    runId,sourceId:JournalEvent.SourceId.make("ApronFactory/GradeAndPackage"),
    sourceSeq:JournalEvent.SourceSeq.make(0),dedupe:"content",eventType:"apron.release.v1",payload,
  }))
  const page=yield* journal.entries({runId,limit:2})
  assert.deepEqual(page.entries.map(e=>e.payload),[payload])
  return payload
})
