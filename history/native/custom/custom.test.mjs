import { Effect } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as Evidence from "../../dist/agent/GenerationEvidence.js"
import { Design, instruction } from "../../dist/Customize.js"
import { modelID } from "../../factory/local.mjs"
import { sha } from "../provenance.mjs"
import { validate } from "./design.mjs"
import { scaffold } from "./scaffold.mjs"
import { challenge, checkManifest } from "./verify.mjs"

const Harbor = { label: "Garden", first: "seed", second: "flower", draft: "I can bring a few plants." }
const Relay = { label: "Support", first: "ticket", second: "refund", draft: "I will follow up on this." }
const sample = { include: ["flower", "SEED"], exclude: ["hello", "coffee"], draftIncludes: "plants" }
test("reject executable text, ambiguous triggers, unknown fields and malformed replies", () => {
  for (
    const extra of [
      { draft: "I would like to help" },
      { draft: "I can help.\"); exit(0); //." },
      { first: "seed\n" },
      { label: "My \u0000" },
      { second: "seed" },
      { unexpected: 23 }
    ]
  ) assert.throws(() => validate({ ...Harbor, ...extra }))
  assert.deepEqual(challenge(Harbor, sample).ids, ["1", "2"])
  assert.throws(() => challenge(Relay, sample))
  assert.throws(() => challenge(Harbor, { ...sample, exclude: [] }))
})
test("source-only deterministic template and variant identity", (t) => {
  const create = () => {
    const root = mkdtempSync(join(tmpdir(), "source-"))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    return root
  }
  const root = create()
  const first = scaffold(root, { Harbor, Relay })
  assert.deepEqual(first, scaffold(create(), { Harbor, Relay }))
  assert.throws(() => scaffold(root, { Harbor, Relay }))
  const changed = scaffold(create(), { Harbor: Relay, Relay: Harbor })
  assert.notEqual(first.namespace, changed.namespace)
  assert.equal(
    first.generated["clients/swift/src/transport.swift"],
    changed.generated["clients/swift/src/transport.swift"]
  )
  for (const file of ["clients/swift/src/focus.swift", "clients/rust/src/focus.rs"]) {
    assert.notEqual(first.generated[file], changed.generated[file])
    assert.equal(first.generated[file], sha(readFileSync(join(root, file))))
  }
  for (const path of readdirSync(root, { recursive: true })) {
    assert.doesNotMatch(path, /\.app|\.zip|\.a$|\.o$|target|\.vibe/)
  }
})
test("manifest refuses substituted prompts, profiles, receipts and generated sources", () => {
  const manifest = {
    kind: "prompt-customized-source-scaffold",
    briefs: {},
    designs: {},
    scaffoldHashes: { generated: {} }
  }
  for (const [app, profile] of Object.entries({ Harbor, Relay })) {
    const prompt = "Sort messages for " + profile.label
    const receipt = Effect.runSync(
      Evidence.createReceipt({
        executionId: app,
        action: Design.name,
        prompt,
        task: prompt,
        system: instruction,
        model: modelID,
        inputs: [],
        outputs: [{ path: app + ".json", sha256: sha(JSON.stringify(profile)) }]
      })
    )
    manifest.briefs[app] = { prompt }
    manifest.designs[app] = { profile, evidence: Effect.runSync(Evidence.createEvidence(receipt)) }
  }
  const dir = mkdtempSync(join(tmpdir(), "manifest-"))
  try {
    manifest.scaffoldHashes = scaffold(dir, { Harbor, Relay })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  checkManifest(manifest)
  for (
    const mutate of [
      (m) => m.briefs.Harbor.prompt += "!",
      (m) => m.designs.Relay.profile.label = "New",
      (m) => m.designs.Harbor.evidence = m.designs.Relay.evidence,
      (m) => delete m.scaffoldHashes.generated["clients/rust/src/focus.rs"]
    ]
  ) {
    const m = structuredClone(manifest)
    mutate(m)
    assert.throws(() => checkManifest(m))
  }
})
