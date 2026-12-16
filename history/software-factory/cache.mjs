// Real Smithers content-addressed step cache, artifact store, journal, and portable verified seed store.
// Uses @smthrs/plan StepKey.content, @smthrs/step-cache CacheStore, @smthrs/artifacts, @smthrs/journal, and GenerationEvidence.
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared"
import { ArtifactStore } from "@smthrs/artifacts"
import * as DurableWriter from "@smthrs/database/DurableWriter"
import * as NodeDatabase from "@smthrs/database/node/NodeDatabase"
import { JournalEvent, SqlJournal } from "@smthrs/journal"
import * as JournalMigrations from "@smthrs/journal/Migrations"
import { StepKey } from "@smthrs/plan"
import { CacheStore, Migrations as StepCacheMigrations } from "@smthrs/step-cache"
import { Effect, Layer, Option } from "effect"
import * as Digest from "effect/crypto/Digest"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { lstatSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { FACTORY_VERSION } from "../dist/ApronFactory.js"
import * as Evidence from "../dist/agent/GenerationEvidence.js"

export const SEED_FORMAT = "apron-factory-seed/v1"

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex")
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]"
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}"
}

export function entryDigestOf(entry) {
  const material = {
    format: SEED_FORMAT,
    stepKey: entry.stepKey,
    stepId: entry.stepId,
    action: entry.action,
    language: entry.language,
    provider: entry.provider,
    model: entry.model,
    tools: entry.tools,
    recordedRunId: entry.recordedRunId,
    recordedEventSeq: entry.recordedEventSeq,
    createdAtMs: entry.createdAtMs,
    outputs: entry.outputs,
    meta: entry.meta,
    evidence: entry.evidence,
  }
  return sha256(canonicalJson(material))
}

// One local Smithers SQLite store (Journal + StepCache) + content-addressed ArtifactStore per run.
export function openStoreLayer(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const db = Layer.provideMerge(
    DurableWriter.layer(),
    NodeDatabase.layer({ filename: join(root, "factory.sqlite"), settings: {} }),
  )
  // Sequence journal and step-cache schema migrations cleanly on the same SQLite handle.
  const withJournalSchema = Layer.provideMerge(JournalMigrations.layer, db)
  const withAllSchemas = Layer.provideMerge(StepCacheMigrations.layer, withJournalSchema)
  const journal = SqlJournal.layer({ capacity: 256, overflow: "reject" }).pipe(
    Layer.provide(withAllSchemas),
  )
  const cache = CacheStore.layer.pipe(Layer.provide(withAllSchemas))
  const artifacts = ArtifactStore.layerFileSystem({ directory: join(root, "artifacts") }).pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  )
  return Layer.mergeAll(journal, cache, artifacts, Digest.layerWebCrypto)
}

// Compute exact @smthrs/plan StepKey.content key folding full step identity:
// action, version, language scope, hostAbi, prompt, system, task, intent slice,
// branded upstream artifact digests, hermetic read/write boundary, model, provider, tools.
export function computeStepKey({
  step,
  product,
  prompt,
  system,
  task,
  specSlice,
  upstreamFiles,
  providerIdentity,
}) {
  const sortedUpstream = [...upstreamFiles].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const tools = [...(providerIdentity.tools ?? [])].sort()
  const inputs = {
    prompt,
    system,
    task,
    specSlice,
  }
  for (const file of sortedUpstream) {
    inputs["upstream:" + file.path] = StepKey.digestInput(file.sha256)
  }

  return StepKey.content({
    body: {
      schema: "apron-factory/step-key/v1",
      factoryVersion: FACTORY_VERSION,
      action: step.actionName,
      stepId: step.id,
      language: step.languageDependent ? product.language : "language-independent",
      hostAbi: step.usesHostAbi ? product.hostAbi : null,
    },
    inputs,
    layers: [
      "provider:" + providerIdentity.provider,
      "model:" + providerIdentity.model,
      ...tools.map((t) => "tool:" + t),
      ...(providerIdentity.grammarSha256 ? ["grammar:" + providerIdentity.grammarSha256] : []),
    ],
    capabilities: {
      tools,
      outputs: [...step.writes],
    },
    environment: {
      declared: true,
      layers: [
        "factory:" + FACTORY_VERSION,
        "provider:" + providerIdentity.provider,
        "model:" + providerIdentity.model,
      ],
      capabilities: {
        network: ["none"],
        git: ["none"],
        writeSet: [...step.writes],
      },
    },
    hermetic: {
      readSet: sortedUpstream.map(({ path, sha256: digest }) => ({ path, digest })),
      writeSet: [...step.writes],
      boundaryMode: "hard",
    },
  })
}

export function buildCacheMeta({
  stepKey,
  step,
  language,
  providerIdentity,
  prompt,
  system,
  task,
  upstreamFiles,
  evidence,
}) {
  return {
    stepKey,
    stepId: step.id,
    action: step.actionName,
    language: step.languageDependent ? language : "language-independent",
    provider: providerIdentity.provider,
    model: providerIdentity.model,
    tools: [...(providerIdentity.tools ?? [])].sort(),
    promptSha256: sha256(prompt),
    systemSha256: sha256(system),
    taskSha256: sha256(task),
    inputs: [...upstreamFiles]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(({ path, sha256: digest }) => ({ path, sha256: digest })),
    evidenceDigest: evidence.evidenceDigest,
    receiptDigest: evidence.generation.receiptDigest,
    recipeDigest: evidence.generation.recipeDigest,
    outputsDigest: evidence.effectiveOutputsDigest,
  }
}

export function verifySeedEntry(entry, seedDir) {
  assert.ok(entry && typeof entry === "object", "Seed entry must be an object")
  assert.equal(typeof entry.stepKey, "string", "Seed entry missing stepKey")
  assert.match(entry.stepKey, /^[A-Za-z0-9_-]{1,256}$/, "Invalid stepKey format")
  assert.equal(typeof entry.entryDigest, "string", "Seed entry missing entryDigest")
  assert.equal(entryDigestOf(entry), entry.entryDigest, "Tampered seed entry digest for " + entry.stepKey)

  // Fail-closed verification of GenerationEvidence seal & receipt chain.
  const verified = Effect.runSync(Evidence.verifyEvidence(entry.evidence))
  assert.equal(verified.generation.action, entry.action, "Evidence action mismatch")
  assert.equal(verified.generation.model, entry.model, "Evidence model mismatch")
  assert.equal(entry.meta.stepKey, entry.stepKey, "Meta stepKey mismatch")
  assert.equal(entry.meta.evidenceDigest, verified.evidenceDigest, "Meta evidenceDigest mismatch")
  assert.equal(entry.meta.receiptDigest, verified.generation.receiptDigest, "Meta receiptDigest mismatch")
  assert.equal(entry.meta.recipeDigest, verified.generation.recipeDigest, "Meta recipeDigest mismatch")
  assert.equal(entry.meta.outputsDigest, verified.effectiveOutputsDigest, "Meta outputsDigest mismatch")
  assert.deepEqual(entry.outputs, verified.effectiveOutputs, "Entry outputs differ from verified evidence")
  assert.equal(typeof entry.recordedRunId, "string")
  assert.ok(entry.recordedRunId.length > 0)
  assert.ok(Number.isSafeInteger(entry.recordedEventSeq) && entry.recordedEventSeq >= 0)
  assert.ok(Number.isSafeInteger(entry.createdAtMs) && entry.createdAtMs >= 0)

  assert.equal(entry.recordedRunId, JournalEvent.companionRunId("generation",verified.generation.executionId), "Wrong evidence stream")
  assert.equal(verified.generation.origin.reused,false,"Only author receipts can populate the seed")
  for (const key of ["provider","model","action","language","stepId","tools"])
    assert.deepEqual(entry.meta[key],entry[key],"Wrong metadata: "+key)
  for (const key of ["promptSha256","systemSha256","taskSha256","inputs"])
    assert.deepEqual(entry.meta[key],verified.generation[key],"Wrong receipt: "+key)
  assert.equal(entry.outputs.length,1)
  const blobs = new Map()
  for (const { path, sha256: digest } of verified.effectiveOutputs) {
    const blobPath = join(seedDir, "blobs", digest)
    assert.ok(existsSync(blobPath), `Missing seed blob ${digest} for ${path}`)
    assert.ok(lstatSync(blobPath).isFile(), "Expected a regular output blob")
    const bytes = readFileSync(blobPath)
    assert.equal(sha256(bytes), digest, `Tampered seed blob ${digest} for ${path}`)
    blobs.set(digest, bytes)
  }
  return { verified, blobs }
}

export function readSeedManifest(seedDir) {
  const manifestPath = join(seedDir, "manifest.json")
  if (!existsSync(manifestPath)) return null
  assert.ok(lstatSync(manifestPath).isFile(),"Expected a regular seed manifest")
  const raw = readFileSync(manifestPath, "utf8")
  const manifest = JSON.parse(raw)
  assert.equal(manifest.factoryVersion,FACTORY_VERSION)
  assert.equal(manifest.format, SEED_FORMAT, "Unsupported seed manifest format")
  assert.ok(manifest.entries && typeof manifest.entries === "object" && !Array.isArray(manifest.entries), "Invalid seed entries")
  return { manifest, digest: sha256(raw) }
}

export function verifySeedDir(seedDir, expectedDigest = null) {
  const loaded = readSeedManifest(seedDir)
  assert.ok(loaded, "Missing seed manifest at " + join(seedDir, "manifest.json"))
  if (expectedDigest !== null) {
    assert.equal(loaded.digest, expectedDigest, "Seed manifest digest mismatch")
  }
  const summary = {
    seedDir,
    format: loaded.manifest.format,
    manifestSha256: loaded.digest,
    totalEntries: 0,
    languages: {},
    models: new Set(),
    entries: [],
  }
  for (const [key, entry] of Object.entries(loaded.manifest.entries)) {
    assert.equal(key, entry.stepKey, "Manifest key does not match entry.stepKey")
    verifySeedEntry(entry, seedDir)
    summary.totalEntries++
    summary.languages[entry.language] = (summary.languages[entry.language] ?? 0) + 1
    summary.models.add(entry.model)
    summary.entries.push({
      stepKey: entry.stepKey,
      stepId: entry.stepId,
      language: entry.language,
      model: entry.model,
      provider: entry.provider,
      outputs: entry.outputs,
      recordedRunId: entry.recordedRunId,
    })
  }
  summary.models = [...summary.models].sort()
  return summary
}

// Hydrate verified portable seed records into @smthrs/step-cache CacheStore + @smthrs/artifacts ArtifactStore.
// Fails CLOSED on any tampered manifest, evidence seal, blob hash, or conflicting cache entry.
export const hydrateSeed = (seedDir, expectedDigest = null) =>
  Effect.gen(function*() {
    const provenanceByKey = new Map()
    if (!seedDir && expectedDigest !== null) return yield* Effect.fail(Error("No seed supplied for expected digest"))
    if (!seedDir) return { loaded: 0, manifestSha256: null, provenanceByKey }
    const loaded = readSeedManifest(seedDir)
    if (!loaded) {
      if (expectedDigest !== null) {
        return yield* Effect.fail(Error("Expected seed manifest missing at " + seedDir))
      }
      return { loaded: 0, manifestSha256: null, provenanceByKey }
    }
    if (expectedDigest !== null && loaded.digest !== expectedDigest) {
      return yield* Effect.fail(Error("Seed manifest digest mismatch: expected " + expectedDigest + ", got " + loaded.digest))
    }

    const cache = yield* CacheStore.CacheStore
    const artifacts = yield* ArtifactStore.ArtifactStore

    for (const [key, entry] of Object.entries(loaded.manifest.entries)) {
      if (key !== entry.stepKey) {
        return yield* Effect.fail(Error("Tampered seed manifest key mismatch: " + key))
      }
      const { verified, blobs } = yield* Effect.try({
        try: () => verifySeedEntry(entry, seedDir),
        catch: (e) => Error("Seed verification failed: " + (e?.message ?? String(e))),
      })

      for (const [digest, bytes] of blobs.entries()) {
        const stored = yield* artifacts.put(bytes)
        if (stored !== digest) {
          return yield* Effect.fail(Error("ArtifactStore digest mismatch for " + digest))
        }
      }

      const putOutcome = yield* cache.put({
        keyDigest: entry.stepKey,
        result: {
          outputs: entry.outputs,
          evidence: verified,
        },
        meta: entry.meta,
        createdAtMs: entry.createdAtMs,
        recordedRunId: entry.recordedRunId,
        recordedEventSeq: entry.recordedEventSeq,
      })
      if (putOutcome._tag === "Conflict") {
        return yield* Effect.fail(Error("CacheStore conflict for tampered stepKey: " + entry.stepKey))
      }

      provenanceByKey.set(entry.stepKey, {
        runId: entry.recordedRunId,
        eventSeq: entry.recordedEventSeq,
      })
    }

    return {
      loaded: provenanceByKey.size,
      manifestSha256: loaded.digest,
      provenanceByKey,
    }
  })

// Re-verify a CacheStore hit fail-closed against live step identity, GenerationEvidence, and ArtifactStore bytes.
export const verifyCacheHit = ({
  stepKey,
  entry,
  step,
  prompt,
  system,
  task,
  upstreamFiles,
  providerIdentity,
}) =>
  Effect.gen(function*() {
    const artifacts = yield* ArtifactStore.ArtifactStore
    const meta = entry.meta
    const result = entry.result
    if (!meta || typeof meta !== "object" || !result || typeof result !== "object") {
      return yield* Effect.fail(Error("Malformed cached entry for " + step.actionName))
    }
    if (entry.keyDigest !== stepKey || meta.stepKey !== stepKey) {
      return yield* Effect.fail(Error("Cached keyDigest mismatch for " + step.actionName))
    }

    const priorEvidence = yield* Evidence.verifyEvidence(result.evidence)
    const gen = priorEvidence.generation
    const expectedInputs = [...upstreamFiles]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(({ path, sha256: digest }) => ({ path, sha256: digest }))

    if (gen.action !== step.actionName) {
      return yield* Effect.fail(Error("Cached action mismatch: " + gen.action))
    }
    if (gen.model !== providerIdentity.model) {
      return yield* Effect.fail(Error("Cached model mismatch: " + gen.model))
    }
    if (gen.promptSha256 !== sha256(prompt)) {
      return yield* Effect.fail(Error("Cached promptSha256 mismatch for " + step.actionName))
    }
    if (gen.systemSha256 !== sha256(system)) {
      return yield* Effect.fail(Error("Cached systemSha256 mismatch for " + step.actionName))
    }
    if (gen.taskSha256 !== sha256(task)) {
      return yield* Effect.fail(Error("Cached taskSha256 mismatch for " + step.actionName))
    }
    if (canonicalJson(gen.inputs) !== canonicalJson(expectedInputs)) {
      return yield* Effect.fail(Error("Cached upstream inputs mismatch for " + step.actionName))
    }
    if (meta.evidenceDigest !== priorEvidence.evidenceDigest || meta.outputsDigest !== priorEvidence.effectiveOutputsDigest) {
      return yield* Effect.fail(Error("Cached metadata seal mismatch for " + step.actionName))
    }
    if (canonicalJson(result.outputs) !== canonicalJson(priorEvidence.effectiveOutputs)) {
      return yield* Effect.fail(Error("Cached output list mismatch for " + step.actionName))
    }
    const outputPaths = priorEvidence.effectiveOutputs.map((o) => o.path).sort()
    const expectedPaths = [...step.writes].sort()
    if (canonicalJson(outputPaths) !== canonicalJson(expectedPaths)) {
      return yield* Effect.fail(Error("Cached output path boundary mismatch for " + step.actionName))
    }

    const files = new Map()
    for (const { path, sha256: digest } of priorEvidence.effectiveOutputs) {
      const bytes = yield* artifacts.get(digest)
      if (sha256(bytes) !== digest) {
        return yield* Effect.fail(Error("Tampered artifact blob for " + path))
      }
      files.set(path, bytes)
    }

    return { priorEvidence, files }
  })

// Atomically export one immutable verified entry + blob(s) to the portable seed directory.
export function exportSeedEntry(seedDir, entryWithoutDigest, fileBytesByPath) {
  mkdirSync(join(seedDir, "blobs"), { recursive: true, mode: 0o700 })
  for (const { path, sha256: digest } of entryWithoutDigest.outputs) {
    const bytes = fileBytesByPath.get(path)
    assert.ok(bytes, "Missing bytes to export for " + path)
    assert.equal(sha256(bytes), digest, "Output digest mismatch while exporting " + path)
    const blobPath = join(seedDir, "blobs", digest)
    if (existsSync(blobPath)) {
      assert.equal(sha256(readFileSync(blobPath)), digest, "Existing seed blob corrupted: " + digest)
    } else {
      const tmp = blobPath + ".tmp-" + process.pid + "-" + Math.random().toString(16).slice(2)
      writeFileSync(tmp, bytes, { mode: 0o600 })
      renameSync(tmp, blobPath)
    }
  }

  const entry = {
    ...entryWithoutDigest,
    entryDigest: entryDigestOf(entryWithoutDigest),
  }
  verifySeedEntry(entry, seedDir)

  const manifestPath = join(seedDir, "manifest.json")
  let entries = {}
  if (existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, "utf8"))
    assert.equal(existing.format, SEED_FORMAT)
    entries = { ...existing.entries }
    if (entries[entry.stepKey] && entries[entry.stepKey].entryDigest !== entry.entryDigest) {
      // Allow idempotent re-record only when effective outputs and recipe match; fail on conflicting mutation.
      assert.equal(
        entries[entry.stepKey].evidence.effectiveOutputsDigest,
        entry.evidence.effectiveOutputsDigest,
        "Conflicting seed record for stepKey " + entry.stepKey,
      )
    }
  }
  entries[entry.stepKey] = entry
  const sortedEntries = Object.fromEntries(Object.keys(entries).sort().map((k) => [k, entries[k]]))
  const doc = {
    format: SEED_FORMAT,
    factoryVersion: FACTORY_VERSION,
    entries: sortedEntries,
  }
  const tmpManifest = manifestPath + ".tmp-" + process.pid + "-" + Math.random().toString(16).slice(2)
  writeFileSync(tmpManifest, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 })
  renameSync(tmpManifest, manifestPath)
  return entry
}

// Helper for reading & validating a single CacheStore record by key (with optional provenance).
export const lookupCache = (stepKey, recordedBy) =>
  Effect.gen(function*() {
    const cache = yield* CacheStore.CacheStore
    const found = yield* cache.get(stepKey, recordedBy ? { recordedBy } : undefined)
    return Option.isSome(found) ? found.value : null
  })
