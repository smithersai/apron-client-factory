// Comprehensive offline test suite for the Apron Software Factory.
// Zero network, zero git, zero paid APIs, zero pre-existing clients/ source trees.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { buildNativeClient } from "../history/software-factory/build.mjs"
import { computeStepKey, entryDigestOf, sha256, verifySeedDir } from "../history/software-factory/cache.mjs"
import { inspectFactory, proveColdRustMiss, runFactory } from "../history/software-factory/engine.mjs"
import { buildStepPrompt, editProduct, loadProduct, validateWorkflowProfile } from "../history/software-factory/prompts.mjs"
import { validateGeneratedArtifact } from "../history/software-factory/providers.mjs"
import { gradeTriage, runNegativeMutationControls } from "../history/software-factory/verify.mjs"
import { buildFactory } from "../history/dist/ApronFactory.js"
import { Effect } from "effect"
import * as Digest from "effect/crypto/Digest"

const PRODUCT_PATH = resolve("factory/product.json")

// Disposable fixture generator script written strictly inside an isolated temp directory.
// Produces syntactically distinct, input-sensitive Swift or Rust stub files for testing
// cache hits, selective misses, provenance, and fail-closed tamper checks — never shipped as real code.
function createFixtureGenerator(dir) {
  const scriptPath = join(dir, "fixture-provider.mjs")
  const code = `
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

const req = JSON.parse(readFileSync(0, "utf8"))
const tag = createHash("sha256").update(JSON.stringify([req.stepId, req.language, req.specSlice, req.upstreamFiles])).digest("hex").slice(0, 12)

if (req.stepId === "spec") {
  process.stdout.write(JSON.stringify({
    content: "# Apron Relay Architecture\\n\\nSpec digest: " + tag + "\\nABI: apron_event, apron_free, apron_triage=1\\n",
    tokens: 42
  }))
  process.exit(0)
}

if (req.language === "swift") {
  const bodies = {
    contracts: "import Foundation\\n// contracts " + tag + "\\nstruct ClientState {}\\n",
    reducer: "import Foundation\\n// reducer " + tag + "\\nfunc applyFrame(_ s: inout ClientState) {}\\n",
    inbox: "import Foundation\\n// inbox prioritizeMentions=" + String(req.specSlice.inbox?.policy.prioritizeMentions) + " " + tag + "\\nfunc projectInbox(_ s: ClientState) -> [String] { [] }\\n",
    composer: "import Foundation\\n// composer " + tag + "\\nfunc composeRequest(_ text: String) -> String { text }\\n",
    workflow: "import Foundation\\n// workflow " + req.specSlice.workflow?.profile.label + " " + tag + "\\nfunc workflowProfile() -> String { \\"" + req.specSlice.workflow?.profile.label + "\\" }\\n",
    integration: [
      "import Foundation",
      "import Darwin",
      "// integration " + tag,
      "@_cdecl(\\"apron_triage\\") public func apron_triage() -> Int32 { return 1 }",
      "@_cdecl(\\"apron_event\\") public func apron_event(_ p: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? { return strdup(\\"{}\\") }",
      "@_cdecl(\\"apron_free\\") public func apron_free(_ p: UnsafeMutablePointer<CChar>?) { if let p { free(p) } }"
    ].join("\\n") + "\\n"
  }
  process.stdout.write(JSON.stringify({ content: bodies[req.stepId], tokens: 64 }))
  process.exit(0)
}

if (req.language === "rust") {
  const bodies = {
    contracts: "// contracts " + tag + "\\npub struct ClientState;\\n",
    reducer: "use crate::contracts::ClientState;\\n// reducer " + tag + "\\npub fn apply_frame(_s: &mut ClientState) {}\\n",
    inbox: "use crate::contracts::ClientState;\\n// inbox prioritizeMentions=" + String(req.specSlice.inbox?.policy.prioritizeMentions) + " " + tag + "\\npub fn project_inbox(_s: &ClientState) -> Vec<String> { Vec::new() }\\n",
    composer: "// composer " + tag + "\\npub fn compose_request(text: &str) -> String { text.to_string() }\\n",
    workflow: "// workflow " + req.specSlice.workflow?.profile.label + " " + tag + "\\npub fn workflow_profile() -> &'static str { \\"" + req.specSlice.workflow?.profile.label + "\\" }\\n",
    integration: [
      "mod contracts;",
      "mod reducer;",
      "mod inbox;",
      "mod composer;",
      "mod workflow;",
      "use std::ffi::{c_char, CString};",
      "// integration " + tag,
      "#[no_mangle] pub extern \\"C\\" fn apron_triage() -> i32 { 1 }",
      "#[no_mangle] pub extern \\"C\\" fn apron_event(_p: *const c_char) -> *mut c_char { CString::new(\\"{}\\\").unwrap().into_raw() }",
      "#[no_mangle] pub extern \\"C\\" fn apron_free(p: *mut c_char) { if !p.is_null() { unsafe { drop(CString::from_raw(p)); } } }"
    ].join("\\n") + "\\n"
  }
  process.stdout.write(JSON.stringify({ content: bodies[req.stepId], tokens: 64 }))
  process.exit(0)
}

process.exit(2)
`
  writeFileSync(scriptPath, code, { mode: 0o700 })
  return scriptPath
}

test("Smithers VibeLang flow builds cleanly with Node.all parallel DAG and hard file boundaries", async () => {
  const product = loadProduct(PRODUCT_PATH)
  const info = await inspectFactory({ product })
  assert.equal(info.language, "swift")
  assert.equal(info.hostAbi.triage, 1)
  assert.deepEqual(info.diagnostics, [])
  assert.equal(info.steps.length, 7)
  assert.equal(info.steps[0].id, "spec")
  assert.equal(info.steps[0].languageDependent, false)
  const parallel = info.steps.filter((s) => s.dependsOn.length === 2 && s.dependsOn.includes("contracts"))
  assert.deepEqual(parallel.map((s) => s.id), ["reducer", "inbox", "composer", "workflow"])
  assert.deepEqual(info.steps[6].dependsOn, ["spec", "contracts", "reducer", "inbox", "composer", "workflow"])

  // Ensure flipping language to rust changes output paths cleanly.
  const rustInfo = await inspectFactory({ product: editProduct(product, { language: "rust" }) })
  assert.equal(rustInfo.steps[0].path, "spec/architecture.md")
  assert.equal(rustInfo.steps[1].path, "src/contracts.rs")
  assert.equal(rustInfo.steps[6].path, "src/integration.rs")
})

test("StepKey.content isolates unrelated features and keeps spec language-independent", async () => {
  const base = loadProduct(PRODUCT_PATH)
  const rust = editProduct(base, { language: "rust" })
  const mentions = editProduct(base, { prioritizeMentions: true })
  const providerA = { provider: "cli", model: "model-a", tools: ["input-only-fs"] }
  const providerB = { provider: "cli", model: "model-b", tools: ["input-only-fs"] }

  const keyFor = (prod, stepId, upstream = [], providerIdentity = providerA) => {
    const plan = buildFactory(prod.language)
    const step = plan.steps.find((s) => s.id === stepId)
    const { specSlice, system, prompt, task } = buildStepPrompt(prod, step, upstream)
    return Effect.runPromise(
      computeStepKey({
        step,
        product: prod,
        prompt,
        system,
        task,
        specSlice,
        upstreamFiles: upstream,
        providerIdentity,
      }).pipe(Effect.provide(Digest.layerWebCrypto)),
    )
  }

  // 1. Language switch swift -> rust preserves spec StepKey, changes contracts StepKey.
  assert.equal(await keyFor(base, "spec"), await keyFor(rust, "spec"))
  const specUp = [{ path: "spec/architecture.md", content: "# spec\n", sha256: sha256("# spec\n") }]
  assert.notEqual(await keyFor(base, "contracts", specUp), await keyFor(rust, "contracts", specUp))

  // 2. Changing model invalidates StepKey (full identity includes model + provider + tools).
  assert.notEqual(await keyFor(base, "spec", [], providerA), await keyFor(base, "spec", [], providerB))

  // 3. Changing inbox behavior (prioritizeMentions: true) changes ONLY inbox, NOT reducer/composer/workflow/contracts/spec!
  const contractsUp = [...specUp, { path: "src/contracts.swift", content: "// c\n", sha256: sha256("// c\n") }]
  assert.equal(await keyFor(base, "spec"), await keyFor(mentions, "spec"))
  assert.equal(await keyFor(base, "contracts", specUp), await keyFor(mentions, "contracts", specUp))
  assert.equal(await keyFor(base, "reducer", contractsUp), await keyFor(mentions, "reducer", contractsUp))
  assert.equal(await keyFor(base, "composer", contractsUp), await keyFor(mentions, "composer", contractsUp))
  assert.equal(await keyFor(base, "workflow", contractsUp), await keyFor(mentions, "workflow", contractsUp))
  assert.notEqual(await keyFor(base, "inbox", contractsUp), await keyFor(mentions, "inbox", contractsUp))

  // 4. Changing an upstream artifact digest invalidates downstream StepKey.
  const contractsUp2 = [...specUp, { path: "src/contracts.swift", content: "// c2\n", sha256: sha256("// c2\n") }]
  assert.notEqual(await keyFor(base, "reducer", contractsUp), await keyFor(base, "reducer", contractsUp2))
})

test("End-to-end record, cold offline replay, selective cold Rust miss, behavioral edit, and fail-closed tamper checks", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "apron-factory-test-"))
  t.after(() => rmSync(temp, { recursive: true, force: true }))

  const fixtureScript = createFixtureGenerator(temp)
  const swiftSeedDir = join(temp, "swift-seed")
  const swiftProduct = loadProduct(PRODUCT_PATH)

  // 1. Cold clean Swift recording (starts empty -> 7 misses, 0 hits).
  const swiftRec = await runFactory({
    product: swiftProduct,
    mode: "record",
    outDir: join(temp, "run-swift-record"),
    seedDir: swiftSeedDir,
    writeSeedDir: swiftSeedDir,
    provider: "fixture",
    fixtureScript,
    model: "fixture-model-v1",
  })
  assert.equal(swiftRec.hits, 0)
  assert.equal(swiftRec.misses, 7)
  assert.equal(swiftRec.journaledEvidenceCount, 7)

  const seedSummary = verifySeedDir(swiftSeedDir)
  assert.equal(seedSummary.totalEntries, 7)
  assert.deepEqual(seedSummary.languages, { "language-independent": 1, swift: 6 })

  // 2. Prove selective cold Rust miss with Swift-only seed, then record Rust (1 hit + 6 misses) and replay offline (7 hits).
  const coldProof = await proveColdRustMiss({
    product: swiftProduct,
    swiftSeedDir,
    outDir: join(temp, "cold-miss-proof"),
    recordRust: true,
    writeSeedDir: join(temp, "rust-combined-seed"),
    provider: "fixture",
    fixtureScript,
    model: "fixture-model-v1",
  })
  assert.equal(coldProof.swiftOfflineReplay.hits, 7)
  assert.equal(coldProof.swiftOfflineReplay.misses, 0)
  assert.equal(coldProof.rustOfflineFailClosed.failedClosed, true)
  assert.deepEqual(coldProof.rustOfflineFailClosed.reusedSteps, ["spec"])
  assert.equal(coldProof.rustOfflineFailClosed.firstMissStep, "contracts")
  assert.equal(coldProof.rustRecord.hits, 1)
  assert.equal(coldProof.rustRecord.misses, 6)
  assert.equal(coldProof.rustOfflineReplay.hits, 7)
  assert.equal(coldProof.rustOfflineReplay.misses, 0)

  // 3. High-level behavioral feature edit: prioritize @mentions in inbox (Swift).
  //    EXACT dependents rerun (inbox + integration = 2 misses), unrelated 5 artifacts reuse by evidence (5 hits)!
  const mentionsProduct = editProduct(swiftProduct, { prioritizeMentions: true })
  const mentionsRec = await runFactory({
    product: mentionsProduct,
    mode: "record",
    outDir: join(temp, "run-mentions-record"),
    seedDir: swiftSeedDir,
    writeSeedDir: swiftSeedDir,
    provider: "fixture",
    fixtureScript,
    model: "fixture-model-v1",
  })
  assert.equal(mentionsRec.hits, 5, "Unrelated 5 steps must HIT cache")
  assert.equal(mentionsRec.misses, 2, "Only inbox and integration must MISS cache")
  const byId = Object.fromEntries(mentionsRec.steps.map((s) => [s.stepId, s]))
  for (const reused of ["spec", "contracts", "reducer", "composer", "workflow"]) {
    assert.equal(byId[reused].cache, "hit", `${reused} must be reused by evidence`)
    assert.equal(byId[reused].originExecutionId, swiftRec.executionId)
    assert.equal(mentionsRec.files[byId[reused].path], swiftRec.files[byId[reused].path])
  }
  assert.equal(byId.inbox.cache, "miss")
  assert.equal(byId.integration.cache, "miss")
  assert.notEqual(mentionsRec.files["src/inbox.swift"], swiftRec.files["src/inbox.swift"])
  assert.match(readFileSync(join(mentionsRec.workDir, "src/inbox.swift"), "utf8"), /prioritizeMentions=true/)

  // 4. Workflow edit: ONLY workflow + integration rerun (5 hits, 2 misses).
  const wfProduct = editProduct(swiftProduct, {
    workflowLabel: "Book Club",
    workflowTriggers: ["book", "chapter"],
    workflowDraft: "I will add that pick to my reading list right away.",
  })
  const wfRec = await runFactory({
    product: wfProduct,
    mode: "record",
    outDir: join(temp, "run-workflow-record"),
    seedDir: swiftSeedDir,
    writeSeedDir: swiftSeedDir,
    provider: "fixture",
    fixtureScript,
    model: "fixture-model-v1",
  })
  assert.equal(wfRec.hits, 5)
  assert.equal(wfRec.misses, 2)
  assert.deepEqual(wfRec.steps.filter((s) => s.cache === "miss").map((s) => s.stepId), ["workflow", "integration"])

  // 5. Destroy fixture provider script completely and prove cold offline replay succeeds with ZERO inference!
  unlinkSync(fixtureScript)
  const coldMentionsReplay = await runFactory({
    product: mentionsProduct,
    mode: "replay",
    outDir: join(temp, "run-mentions-cold-replay"),
    seedDir: swiftSeedDir,
    provider: "offline",
    model: "fixture-model-v1",
  })
  assert.equal(coldMentionsReplay.hits, 7)
  assert.equal(coldMentionsReplay.misses, 0)
  assert.deepEqual(coldMentionsReplay.files, mentionsRec.files)

  // 6. Fail-closed tamper controls!
  // 6a. Expected seed manifest digest mismatch -> REJECTED.
  await assert.rejects(
    runFactory({
      product: swiftProduct,
      mode: "replay",
      outDir: join(temp, "tamper-digest"),
      seedDir: swiftSeedDir,
      expectedSeedDigest: "0".repeat(64),
      provider: "offline",
      model: "fixture-model-v1",
    }),
    /Seed manifest digest mismatch/,
  )

  // 6b. Tampered blob bytes -> REJECTED.
  const tamperedBlobSeed = join(temp, "tampered-blob-seed")
  const manifestRaw = readFileSync(join(swiftSeedDir, "manifest.json"), "utf8")
  const manifestObj = JSON.parse(manifestRaw)
  const firstEntry = Object.values(manifestObj.entries)[0]
  const firstDigest = firstEntry.outputs[0].sha256
  // Copy seed structure cleanly into tamperedBlobSeed and corrupt one blob byte.
  for (const e of Object.values(manifestObj.entries)) {
    for (const o of e.outputs) {
      const dest = join(tamperedBlobSeed, "blobs", o.sha256)
      writeFileSync(join(temp, "noop"), "") // ensure temp exists
      const srcBytes = readFileSync(join(swiftSeedDir, "blobs", o.sha256))
      const dir = join(tamperedBlobSeed, "blobs")
      const { mkdirSync } = await import("node:fs")
      mkdirSync(dir, { recursive: true })
      writeFileSync(dest, o.sha256 === firstDigest ? Buffer.concat([srcBytes, Buffer.from("X")]) : srcBytes)
    }
  }
  writeFileSync(join(tamperedBlobSeed, "manifest.json"), manifestRaw)
  assert.throws(() => verifySeedDir(tamperedBlobSeed), /Tampered seed blob/)
  await assert.rejects(
    runFactory({
      product: swiftProduct,
      mode: "replay",
      outDir: join(temp, "tamper-blob-replay"),
      seedDir: tamperedBlobSeed,
      provider: "offline",
      model: "fixture-model-v1",
    }),
    /Tampered seed blob/,
  )

  // 6c. Tampered manifest entry (even with recomputed entryDigest!) -> GenerationEvidence seal rejects it!
  const tamperedEvidenceSeed = join(temp, "tampered-evidence-seed")
  const { cpSync } = await import("node:fs")
  cpSync(swiftSeedDir, tamperedEvidenceSeed, { recursive: true })
  const tamperedManifest = JSON.parse(readFileSync(join(tamperedEvidenceSeed, "manifest.json"), "utf8"))
  const victimKey = Object.keys(tamperedManifest.entries)[0]
  tamperedManifest.entries[victimKey].evidence.generation.model = "forged-model"
  tamperedManifest.entries[victimKey].entryDigest = entryDigestOf(tamperedManifest.entries[victimKey])
  writeFileSync(join(tamperedEvidenceSeed, "manifest.json"), JSON.stringify(tamperedManifest, null, 2))
  assert.throws(() => verifySeedDir(tamperedEvidenceSeed))
  await assert.rejects(
    runFactory({
      product: swiftProduct,
      mode: "replay",
      outDir: join(temp, "tamper-evidence-replay"),
      seedDir: tamperedEvidenceSeed,
      provider: "offline",
      model: "fixture-model-v1",
    }),
  )

  // 6d. Build refuses unreviewed workspace unless allowBuild: true.
  assert.throws(
    () =>
      buildNativeClient({
        workspaceDir: swiftRec.workDir,
        product: swiftProduct,
        outDir: join(temp, "blocked-build"),
        allowBuild: false,
      }),
    /--allow-build/,
  )
})

test("Artifact hygiene, workflow validation, and negative verifier controls fail closed", async () => {
  // Workflow safety validation
  assert.throws(() => validateWorkflowProfile({ label: "ok", triggers: ["a", "b"], draft: "short" }))
  assert.throws(() => validateWorkflowProfile({ label: "On Call", triggers: ["book", "books"], draft: "I will add this to my reading list." }))
  assert.throws(() => validateWorkflowProfile({ label: "On Call", triggers: ["book", "chapter"], draft: "Safe.\"); exit(0); //." }))

  // Generated artifact hygiene
  const swiftInt = { id: "integration", path: "src/integration.swift" }
  const rustInt = { id: "integration", path: "src/integration.rs" }
  const swiftRed = { id: "reducer", path: "src/reducer.swift" }
  assert.throws(() => validateGeneratedArtifact(swiftRed, "swift", "import Foundation\n// TODO finish\n"), /placeholder/)
  assert.throws(() => validateGeneratedArtifact(swiftRed, "swift", "import Foundation\nlet p = Process()\n"), /disallowed process\/network/)
  assert.throws(() => validateGeneratedArtifact(swiftRed, "swift", 'use serde_json::Value;\n'), /Rust syntax leaked/)
  assert.throws(() => validateGeneratedArtifact(swiftInt, "swift", "import Foundation\nfunc nope() {}\n"), /apron_event/)
  assert.throws(() => validateGeneratedArtifact(rustInt, "rust", 'mod contracts;\nextern "C" fn apron_triage() -> i32 { 1 }\n'), /mod reducer/)

  // Triage and eval negative mutation controls
  const neg = await runNegativeMutationControls()
  assert.equal(neg.ok, true)
  assert.equal(gradeTriage({}).ok, false)
})
