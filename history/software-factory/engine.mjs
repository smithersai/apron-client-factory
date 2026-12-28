// Real Smithers Flow execution engine for the Apron Software Factory.
// Drives factory/ApronFactory.vibe directly through @smthrs/flow Interpreter + @smthrs/engine FlowEngine.
// No second workflow engine, no prewritten implementations, no external side effects in replay mode.
import { ArtifactStore } from "@smthrs/artifacts"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Graph, Interpreter } from "@smthrs/flow"
import { JournalEvent } from "@smthrs/journal"
import { CacheStore } from "@smthrs/step-cache"
import { Effect, Layer, ManagedRuntime } from "effect"
import * as Digest from "effect/crypto/Digest"
import * as SecureRandom from "effect/crypto/SecureRandom"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { buildFactory, FACTORY_VERSION } from "../dist/ApronFactory.js"
import * as Evidence from "@smthrs/agent/GenerationEvidence"
import {
  buildCacheMeta,
  computeStepKey,
  exportSeedEntry,
  hydrateSeed,
  lookupCache,
  openStoreLayer,
  readSeedManifest,
  sha256,
  verifyCacheHit,
  verifySeedEntry,
} from "./cache.mjs"
import { buildStepPrompt, validateProduct } from "./prompts.mjs"
import { createProvider, OfflineCacheMissError } from "./providers.mjs"

function freshFlowMemoryLayer() {
  return Layer.mergeAll(
    FlowEngine.layerMemory,
    Action.layerImplementations,
    Flow.layerExecutionIds(Flow.derived),
    Digest.layerWebCrypto,
    SecureRandom.layerWebCrypto,
  )
}

function writeCleanFile(workDir, relPath, bytes) {
  assert.ok(!relPath.startsWith("/") && !relPath.includes(".."), "Unsafe output path: " + relPath)
  const fullPath = join(workDir, relPath)
  mkdirSync(dirname(fullPath), { recursive: true, mode: 0o700 })
  writeFileSync(fullPath, bytes, { flag: "wx", mode: 0o600 })
}

// Inspect plan topology and optionally check which steps hit/miss a seed without executing inference.
export async function inspectFactory({ product, seedDir = null, providerIdentity = null }) {
  validateProduct(product)
  const plan = buildFactory(product.language)
  const graph = Graph.build(plan.flow, { callbackIdentity: "stable" })
  if (graph.diagnostics.length > 0) {
    throw Error("Invalid Smithers flow graph: " + JSON.stringify(graph.diagnostics))
  }

  let seedInfo = null
  if (seedDir && existsSync(join(seedDir, "manifest.json"))) {
    const loaded = readSeedManifest(seedDir)
    seedInfo = {
      seedDir,
      manifestSha256: loaded.digest,
      entryCount: Object.keys(loaded.manifest.entries).length,
      languages: [...new Set(Object.values(loaded.manifest.entries).map((e) => e.language))].sort(),
      models: [...new Set(Object.values(loaded.manifest.entries).map((e) => e.model))].sort(),
    }
  }

  return {
    version: FACTORY_VERSION,
    product: product.product,
    protocol: product.protocol,
    language: product.language,
    hostAbi: product.hostAbi,
    inboxPolicy: product.features.inbox.policy,
    workflowProfile: product.features.workflow.profile,
    graphNodes: graph.nodes.length,
    diagnostics: graph.diagnostics,
    steps: plan.steps.map((s) => ({
      id: s.id,
      action: s.actionName,
      path: s.path,
      reads: [...s.reads],
      writes: [...s.writes],
      dependsOn: [...s.dependsOn],
      languageDependent: s.languageDependent,
      role: s.role,
    })),
    seed: seedInfo,
    providerIdentity,
  }
}

export function assertSeedIdentity(entries, { seedDir, model, providerId }) {
  assert.ok(entries.length > 0, "Verified seed contains no records: " + seedDir)
  for (const entry of entries) {
    assert.equal(entry.model, model, "Seed record model mismatch for " + entry.stepKey)
    assert.equal(entry.provider, providerId, "Seed record providerId mismatch for " + entry.stepKey)
  }
}

// Read-only impact preview. No workspace, provider calls or speculative cache hits.
// A descendant key is unknowable until all its declared input bytes exist.
export async function previewSteps({ product, seedDir, expectedSeedDigest, model, providerId, verifyAll = false }) {
  validateProduct(product)
  const loaded = readSeedManifest(seedDir)
  assert.ok(loaded && expectedSeedDigest && loaded.digest === expectedSeedDigest, "Untrusted records")
  const { identity: providerIdentity } = await createProvider({ provider: "offline", model, providerId })
  const inputs = new Map()
  const steps = []
  for (const step of buildFactory(product.language).steps) {
    const waiting = step.reads.filter(path => !inputs.has(path))
    if (waiting.length) {
      steps.push({ stepId: step.id, status: "pending", waiting })
      continue
    }
    const upstreamFiles = step.reads.map(path => inputs.get(path))
    const stepKey = await Effect.runPromise(computeStepKey({
      step, product, upstreamFiles, providerIdentity, ...buildStepPrompt(product, step, upstreamFiles),
    }).pipe(Effect.provide(Digest.layerWebCrypto)))
    const entry = loaded.manifest.entries[stepKey]
    steps.push({ stepId: step.id, status: entry ? "reuse" : "author", stepKey })
    if (!entry) continue
    assert.equal(entry.stepKey, stepKey)
    assert.equal(entry.action, step.actionName)
    assert.equal(entry.model, model)
    assert.equal(entry.provider, providerId)
    const { blobs } = verifySeedEntry(entry, seedDir)
    const [{path, sha256}] = entry.outputs
    assert.equal(path, step.path)
    inputs.set(path, {path, sha256, content: blobs.get(sha256).toString("utf8")})
  }
  // Hits were verified when they supplied inputs. The CLI must also verify
  // unused records from the same manifest before it can report a plan.
  if (verifyAll) {
    const { entries } = loaded.manifest
    assertSeedIdentity(Object.values(entries), { seedDir, model, providerId })
    const reused = new Set(steps.filter(step => step.status === "reuse").map(step => step.stepKey))
    for (const [key, entry] of Object.entries(entries)) {
      assert.equal(key, entry.stepKey, "Manifest key does not match entry.stepKey")
      if (!reused.has(key)) verifySeedEntry(entry, seedDir)
    }
  }
  return steps
}

export async function runFactory({
  product,
  mode = "replay", // "replay" | "record"
  outDir,
  seedDir = null,
  writeSeedDir = null,
  expectedSeedDigest = null,
  provider: providerKind = mode === "replay" ? "offline" : "cli",
  providerId = undefined,
  model = undefined,
  cliCmd = undefined,
  cliArgs = undefined,
  localDir = undefined,
  fixtureScript = undefined,
  timeoutMs = undefined,
  onStep = null,
}) {
  validateProduct(product)
  assert.ok(mode === "replay" || mode === "record", "mode must be 'replay' or 'record'")
  if (mode === "replay" && providerKind !== "offline") {
    throw Error("Replay mode must use offline provider; inference is prohibited")
  }

  const runRoot = resolve(outDir)
  mkdirSync(runRoot, { recursive: true, mode: 0o700 })
  const workDir = join(runRoot, "workspace")
  mkdirSync(workDir, { recursive: true, mode: 0o700 })
  assert.deepEqual(readdirSync(workDir), [], "Clean factory build MUST start with an empty workspace directory: " + workDir)

  const plan = buildFactory(product.language)
  const graph = Graph.build(plan.flow, { callbackIdentity: "stable" })
  assert.deepEqual(graph.diagnostics, [], "Smithers plan graph diagnostics must be empty")

  // In offline replay mode, infer model/providerId from seed manifest if caller omitted them and seed has a single unambiguous identity.
  let effectiveModel = model
  let effectiveProviderId = providerId
  if (mode === "replay" && seedDir && existsSync(join(seedDir, "manifest.json"))) {
    const loaded = readSeedManifest(seedDir)
    const entries = Object.values(loaded.manifest.entries)
    if (!effectiveModel) {
      const models = [...new Set(entries.map((e) => e.model))]
      if (models.length === 1) effectiveModel = models[0]
    }
    if (!effectiveProviderId) {
      const providers = [...new Set(entries.map((e) => e.provider))]
      if (providers.length === 1) effectiveProviderId = providers[0]
    }
  }

  const provider = await createProvider({
    provider: mode === "replay" ? "offline" : providerKind,
    providerId: effectiveProviderId,
    model: effectiveModel,
    cliCmd,
    cliArgs,
    localDir,
    fixtureScript,
    runRoot,
    timeoutMs,
  })

  const executionId = `apron-${product.language}-${randomUUID()}`
  const storeRuntime = ManagedRuntime.make(openStoreLayer(join(runRoot, "store")))
  const startMs = performance.now()
  const stepReports = new Map()
  const misses = []


  try {
    // Hydrate portable seed records into @smthrs/step-cache CacheStore + @smthrs/artifacts ArtifactStore.
    const hydrated = await storeRuntime.runPromise(hydrateSeed(seedDir, expectedSeedDigest))

    // Bind every declared Smithers Action in ApronFactory.vibe to its sealed cache-aware implementation.
    const actionLayers = plan.steps.map((step) => {
      const action = plan.actions[step.id]
      return action.toLayer(
        () =>
          Effect.tryPromise({
            try: async () => {
              const stepStart = performance.now()
              // 1. Read ONLY declared upstream artifacts from clean workDir.
              const upstreamFiles = step.reads.map((relPath) => {
                const full = join(workDir, relPath)
                assert.ok(existsSync(full), `Missing declared upstream artifact ${relPath} for ${step.actionName}`)
                const content = readFileSync(full, "utf8")
                return { path: relPath, content, sha256: sha256(content) }
              })

              // 2. Construct exact per-step prompt/system/task/specSlice.
              const { specSlice, system, prompt, task } = buildStepPrompt(product, step, upstreamFiles)

              // 3. Compute exact @smthrs/plan StepKey.content key.
              const stepKey = await storeRuntime.runPromise(
                computeStepKey({
                  step,
                  product,
                  prompt,
                  system,
                  task,
                  specSlice,
                  upstreamFiles,
                  providerIdentity: provider.identity,
                }),
              )

              // 4. Query @smthrs/step-cache CacheStore (preferring exact provenance when hydrated from seed).
              const expectedProvenance = hydrated.provenanceByKey.get(stepKey)
              const cached = await storeRuntime.runPromise(lookupCache(stepKey, expectedProvenance))
              const inputDigests = upstreamFiles
                .map(({ path, sha256: digest }) => ({ path, sha256: digest }))
                .sort((a, b) => (a.path < b.path ? -1 : 1))

              if (cached) {
                // HIT path: verify fail-closed against live identity + GenerationEvidence + ArtifactStore bytes.
                const { priorEvidence, files } = await storeRuntime.runPromise(
                  verifyCacheHit({
                    stepKey,
                    entry: cached,
                    step,
                    prompt,
                    system,
                    task,
                    upstreamFiles,
                    providerIdentity: provider.identity,
                  }),
                )

                const outputBytes = files.get(step.path)
                const outputHash = sha256(outputBytes)
                writeCleanFile(workDir, step.path, outputBytes)

                // Mint reused GenerationEvidence receipt preserving original origin & emit to SqlJournal.
                const reusedReceipt = Effect.runSync(
                  Evidence.reuseReceipt(priorEvidence.generation, {
                    executionId,
                    action: step.actionName,
                    model: provider.identity.model,
                    prompt,
                    task,
                    system,
                    inputs: inputDigests,
                    outputs: [{ path: step.path, sha256: outputHash }],
                  }),
                )
                const reusedEvidence = Effect.runSync(Evidence.createEvidence(reusedReceipt))
                await storeRuntime.runPromise(Evidence.emit(reusedEvidence, 0))

                const elapsedMs = performance.now() - stepStart
                const report = {
                  stepId: step.id,
                  action: step.actionName,
                  stepKey,
                  path: step.path,
                  sha256: outputHash,
                  cache: "hit",
                  elapsedMs,
                  model: provider.identity.model,
                  tokens: 0,
                  usd: 0,
                  originExecutionId: reusedReceipt.origin.executionId,
                  priorReceiptDigest: reusedReceipt.origin.priorReceiptDigest,
                  evidenceDigest: reusedEvidence.evidenceDigest,
                }
                stepReports.set(step.id, report)
                if (onStep) onStep(report)
                return {
                  stepId: step.id,
                  action: step.actionName,
                  stepKey,
                  path: step.path,
                  sha256: outputHash,
                  cache: "hit",
                  elapsedMs,
                  model: provider.identity.model,
                  originExecutionId: reusedReceipt.origin.executionId,
                }
              }

              // MISS path: fail closed in offline/replay mode; generate via configured provider in explicit record mode.
              misses.push({ stepId: step.id, action: step.actionName, stepKey, path: step.path })
              if (mode === "replay") {
                throw new OfflineCacheMissError(step.id, step.actionName, stepKey, product.language, provider.identity.model)
              }

              const generated = await provider.generate({
                step,
                stepKey,
                language: product.language,
                system,
                prompt,
                task,
                specSlice,
                upstreamFiles,
              })
              const outputBytes = Buffer.from(generated.content, "utf8")
              const outputHash = sha256(outputBytes)

              // Store bytes in @smthrs/artifacts ArtifactStore, emit GenerationEvidence to SqlJournal, persist in CacheStore.
              const recordedRunId = JournalEvent.companionRunId("generation", executionId)
              const createdAtMs = Math.trunc(Date.now())
              const receipt = Effect.runSync(
                Evidence.createReceipt({
                  executionId,
                  action: step.actionName,
                  model: provider.identity.model,
                  prompt,
                  task,
                  system,
                  inputs: inputDigests,
                  outputs: [{ path: step.path, sha256: outputHash }],
                }),
              )
              const freshEvidence = Effect.runSync(Evidence.createEvidence(receipt))
              const meta = buildCacheMeta({
                stepKey,
                step,
                language: product.language,
                providerIdentity: provider.identity,
                prompt,
                system,
                task,
                upstreamFiles,
                evidence: freshEvidence,
              })

              const recordedEventSeq = await storeRuntime.runPromise(
                Effect.gen(function*() {
                  const artifacts = yield* ArtifactStore.ArtifactStore
                  const cache = yield* CacheStore.CacheStore
                  const storedDigest = yield* artifacts.put(outputBytes)
                  assert.equal(storedDigest, outputHash)
                  const persisted = yield* Evidence.emit(freshEvidence, 0)
                  const putResult = yield* cache.put({
                    keyDigest: stepKey,
                    result: {
                      outputs: [{ path: step.path, sha256: outputHash }],
                      evidence: freshEvidence,
                    },
                    meta,
                    createdAtMs,
                    recordedRunId,
                    recordedEventSeq: persisted.seq,
                  })
                  if (putResult._tag === "Conflict") {
                    return yield* Effect.fail(Error("CacheStore conflict recording " + step.actionName))
                  }
                  return persisted.seq
                }),
              )

              writeCleanFile(workDir, step.path, outputBytes)

              // Export immutable portable verified seed record if recording to a seed directory.
              const targetSeedDir = writeSeedDir ?? seedDir
              if (targetSeedDir) {
                const fileBytes = new Map([[step.path, outputBytes]])
                exportSeedEntry(
                  targetSeedDir,
                  {
                    stepKey,
                    stepId: step.id,
                    action: step.actionName,
                    language: step.languageDependent ? product.language : "language-independent",
                    provider: provider.identity.provider,
                    model: provider.identity.model,
                    tools: [...(provider.identity.tools ?? [])].sort(),
                    recordedRunId,
                    recordedEventSeq,
                    createdAtMs,
                    outputs: [{ path: step.path, sha256: outputHash }],
                    meta,
                    evidence: freshEvidence,
                  },
                  fileBytes,
                )
              }

              const elapsedMs = performance.now() - stepStart
              const report = {
                stepId: step.id,
                action: step.actionName,
                stepKey,
                path: step.path,
                sha256: outputHash,
                cache: "miss",
                elapsedMs,
                model: provider.identity.model,
                tokens: generated.tokens ?? null,
                usd: generated.costUSD,
                originExecutionId: executionId,
                priorReceiptDigest: null,
                evidenceDigest: freshEvidence.evidenceDigest,
              }
              stepReports.set(step.id, report)
              if (onStep) onStep(report)
              return {
                stepId: step.id,
                action: step.actionName,
                stepKey,
                path: step.path,
                sha256: outputHash,
                cache: "miss",
                elapsedMs,
                model: provider.identity.model,
                originExecutionId: executionId,
              }
            },
            catch: (err) => (err instanceof Error ? err.message : String(err)),
          }),
        { implementationVersion: FACTORY_VERSION },
      )
    })

    const boundary = Layer.succeed(FlowEngine.SnapshotBoundary, {
      snapshot: () => Effect.sync(() => readdirSync(workDir, { recursive: true })),
      restore: () => Effect.die("Discard this attempt and rebuild in a fresh workspace"),
      diff: (before) => Effect.sync(() => readdirSync(workDir, { recursive: true }).filter((f) => !before.includes(f))),
    })

    const runtimeLayer = Layer.mergeAll(
      Interpreter.layer(plan.flow, { callbackIdentity: "stable" }),
      boundary,
      ...actionLayers,
    ).pipe(Layer.provideMerge(freshFlowMemoryLayer()))

    await Effect.runPromise(plan.flow.execute({}, { executionId }).pipe(Effect.provide(runtimeLayer)))

    // Read back and verify ALL journaled GenerationEvidence records from SqlJournal fail-closed.
    const journaled = await storeRuntime.runPromise(Evidence.readFromJournal(executionId))
    assert.equal(journaled.length, plan.steps.length, "Journaled evidence count must match plan steps")

    const elapsedMs = performance.now() - startMs
    const orderedSteps = plan.steps.map((s) => stepReports.get(s.id))
    const measurementRows = plan.steps.map((s) => {
      const r = stepReports.get(s.id)
      return {
        id: s.actionName,
        after: s.dependsOn.map((dep) => plan.steps.find((x) => x.id === dep).actionName),
        elapsedMs: r.elapsedMs,
        model: r.model,
        tokens: r.cache === "hit" ? 0 : r.tokens,
        usd: r.usd,
        cache: r.cache,
        outcome: "unverified",
        repair: false,
      }
    })
    const summary = Effect.runSync(Evidence.summarize(measurementRows, elapsedMs))

    const hitCount = orderedSteps.filter((r) => r.cache === "hit").length
    const missCount = orderedSteps.filter((r) => r.cache === "miss").length
    if (mode === "replay") {
      assert.equal(missCount, 0, "Offline replay must have zero misses")
      assert.equal(hitCount, plan.steps.length, "Offline replay must hit every step")
    }

    const report = {
      schema: "apron-factory/run-report/v1",
      factoryVersion: FACTORY_VERSION,
      executionId,
      mode,
      language: product.language,
      product: product.product,
      protocol: product.protocol,
      provider: provider.identity,
      workDir,
      seedDir: seedDir ? resolve(seedDir) : null,
      writeSeedDir: writeSeedDir ? resolve(writeSeedDir) : null,
      hydratedSeedEntries: hydrated.loaded,
      hydratedManifestSha256: hydrated.manifestSha256,
      hits: hitCount,
      misses: missCount,
      elapsedMs,
      criticalPath: summary.criticalPath,
      criticalMs: summary.criticalMs,
      tokens: summary.tokens,
      usd: summary.usd,
      files: Object.fromEntries(orderedSteps.map((r) => [r.path, r.sha256])),
      steps: orderedSteps,
      journaledEvidenceCount: journaled.length,
    }
    writeFileSync(join(runRoot, "run-report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 })
    writeFileSync(join(runRoot, "product.snapshot.json"), JSON.stringify(product, null, 2) + "\n", { mode: 0o600 })
    return report
  } catch (err) {
    // Persist diagnostic miss/failure trace for auditability even on fail-closed exit.
    const failureReport = {
      schema: "apron-factory/run-report/v1",
      factoryVersion: FACTORY_VERSION,
      executionId,
      mode,
      language: product.language,
      provider: provider.identity,
      failed: true,
      error: err?.message ?? String(err),
      elapsedMs: performance.now() - startMs,
      hits: [...stepReports.values()].filter((r) => r.cache === "hit").length,
      misses: misses.length,
      missedSteps: misses,
      completedSteps: [...stepReports.values()],
    }
    writeFileSync(join(runRoot, "run-report.json"), JSON.stringify(failureReport, null, 2) + "\n", { mode: 0o600 })
    const wrapped = new Error(failureReport.error, { cause: err })
    wrapped.factoryReport = failureReport
    throw wrapped
  } finally {
    await provider.close()
    await storeRuntime.dispose()
  }
}

// Prove selective cold Rust miss with a Swift-only seed:
// 1. Offline Swift replay against Swift seed -> 7 hits, 0 misses, 0 inference.
// 2. Flip ONLY language swift -> rust, offline replay -> fails CLOSED with 1 hit (spec) + selective cold Rust miss.
// 3. Optional (--record-rust): record Rust against the Swift-only seed -> 1 hit (spec reused by evidence!) + 6 Rust misses,
//    then prove subsequent cold offline Rust replay -> 7 hits, 0 misses!
export async function proveColdRustMiss({
  product,
  swiftSeedDir,
  outDir,
  recordRust = false,
  writeSeedDir = null,
  provider = "cli",
  providerId = undefined,
  model = undefined,
  cliCmd = undefined,
  cliArgs = undefined,
  localDir = undefined,
  fixtureScript = undefined,
  timeoutMs = undefined,
}) {
  const baseOut = resolve(outDir)
  mkdirSync(baseOut, { recursive: true, mode: 0o700 })

  const swiftProduct = validateProduct({ ...structuredClone(product), language: "swift" })
  const rustProduct = validateProduct({ ...structuredClone(product), language: "rust" })

  // Step 1: Cold clean offline Swift replay using Swift seed only.
  const swiftReplay = await runFactory({
    product: swiftProduct,
    mode: "replay",
    outDir: join(baseOut, "01-swift-offline-replay"),
    seedDir: swiftSeedDir,
    provider: "offline",
    providerId,
    model,
  })
  assert.equal(swiftReplay.hits, 7, "Expected 7/7 hits on Swift offline replay")
  assert.equal(swiftReplay.misses, 0, "Expected 0 misses on Swift offline replay")

  // Step 2: Change ONLY language swift -> rust and prove offline replay fails CLOSED after reusing spec.
  let coldRustOfflineError = null
  let coldRustOfflineReport = null
  try {
    await runFactory({
      product: rustProduct,
      mode: "replay",
      outDir: join(baseOut, "02-rust-offline-must-miss"),
      seedDir: swiftSeedDir,
      provider: "offline",
      providerId,
      model,
    })
  } catch (err) {
    coldRustOfflineError = err.message
    coldRustOfflineReport = err.factoryReport ?? null
  }
  assert.ok(coldRustOfflineError, "Rust offline replay with Swift-only seed MUST fail closed")
  assert.ok(coldRustOfflineReport, "Expected failure report from Rust offline miss")
  assert.equal(coldRustOfflineReport.hits, 1, "Language-independent spec must HIT from Swift seed before Rust contracts misses")
  assert.equal(coldRustOfflineReport.completedSteps[0].stepId, "spec")
  assert.equal(coldRustOfflineReport.missedSteps[0].stepId, "contracts")

  const proof = {
    schema: "apron-factory/cold-miss-proof/v1",
    swiftSeedDir: resolve(swiftSeedDir),
    swiftOfflineReplay: {
      hits: swiftReplay.hits,
      misses: swiftReplay.misses,
      elapsedMs: swiftReplay.elapsedMs,
      files: swiftReplay.files,
    },
    rustOfflineFailClosed: {
      failedClosed: true,
      error: coldRustOfflineError,
      reusedSteps: coldRustOfflineReport.completedSteps.map((s) => s.stepId),
      firstMissStep: coldRustOfflineReport.missedSteps[0]?.stepId ?? null,
    },
    rustRecord: null,
    rustOfflineReplay: null,
  }

  // Step 3 (optional): Explicitly record Rust using Swift-only seed -> prove 1 HIT (spec) + 6 MISSes -> then cold Rust offline replay!
  if (recordRust) {
    const combinedSeedDir = resolve(writeSeedDir ?? join(baseOut, "combined-seed"))
    // Seed the combined dir from Swift seed first by reading from swiftSeedDir and writing new Rust entries into combinedSeedDir.
    // To keep combinedSeedDir self-contained for step 4, copy swift manifest/blobs via verified replay? Even cleaner: export Swift entries if combinedSeedDir differs.
    const rustRecord = await runFactory({
      product: rustProduct,
      mode: "record",
      outDir: join(baseOut, "03-rust-selective-record"),
      seedDir: swiftSeedDir,
      writeSeedDir: combinedSeedDir,
      provider,
      providerId,
      model,
      cliCmd,
      cliArgs,
      localDir,
      fixtureScript,
      timeoutMs,
    })
    assert.equal(rustRecord.hits, 1, "Expected 1 HIT (spec reused from Swift seed) during cold Rust record")
    assert.equal(rustRecord.misses, 6, "Expected 6 selective MISSes for Rust native modules")
    assert.equal(rustRecord.steps.find((s) => s.stepId === "spec").cache, "hit")
    assert.equal(
      rustRecord.steps.find((s) => s.stepId === "spec").originExecutionId,
      swiftReplay.steps.find((s) => s.stepId === "spec").originExecutionId,
      "Reused spec must preserve original Swift seed provenance",
    )

    // Ensure combinedSeedDir also holds the reused spec entry so a cold Rust replay against combinedSeedDir alone succeeds.
    if (resolve(combinedSeedDir) !== resolve(swiftSeedDir)) {
      const swiftLoaded = readSeedManifest(swiftSeedDir)
      const specKey = rustRecord.steps.find((s) => s.stepId === "spec").stepKey
      const specEntry = swiftLoaded.manifest.entries[specKey]
      const { entryDigest: _ignored, ...withoutDigest } = specEntry
      const specBytes = new Map(
        specEntry.outputs.map(({ path, sha256: digest }) => [path, readFileSync(join(swiftSeedDir, "blobs", digest))]),
      )
      exportSeedEntry(combinedSeedDir, withoutDigest, specBytes)
    }

    const rustReplay = await runFactory({
      product: rustProduct,
      mode: "replay",
      outDir: join(baseOut, "04-rust-offline-replay"),
      seedDir: combinedSeedDir,
      provider: "offline",
      providerId: rustRecord.provider.provider,
      model: rustRecord.provider.model,
    })
    assert.equal(rustReplay.hits, 7, "Expected 7/7 hits on subsequent cold Rust offline replay")
    assert.equal(rustReplay.misses, 0, "Expected 0 misses on subsequent cold Rust offline replay")
    assert.deepEqual(rustReplay.files, rustRecord.files, "Replayed Rust files must match recorded Rust files byte-for-byte")

    proof.rustRecord = {
      hits: rustRecord.hits,
      misses: rustRecord.misses,
      elapsedMs: rustRecord.elapsedMs,
      reusedSpecOrigin: rustRecord.steps.find((s) => s.stepId === "spec").originExecutionId,
      files: rustRecord.files,
    }
    proof.rustOfflineReplay = {
      hits: rustReplay.hits,
      misses: rustReplay.misses,
      elapsedMs: rustReplay.elapsedMs,
      seedDir: combinedSeedDir,
      files: rustReplay.files,
    }
  }

  writeFileSync(join(baseOut, "cold-miss-proof.json"), JSON.stringify(proof, null, 2) + "\n", { mode: 0o600 })
  return proof
}
