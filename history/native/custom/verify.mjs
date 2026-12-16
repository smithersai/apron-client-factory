import assert from "node:assert/strict"
import { invoke } from "../replay.mjs"

import { Effect } from "effect"
import * as Evidence from "../../dist/agent/GenerationEvidence.js"
import { Design, instruction } from "../../dist/Customize.js"
import { modelID } from "../../factory/local.mjs"
import { sha } from "../provenance.mjs"
import { readGeneration, stores } from "../store.mjs"
import { generateNative } from "./scaffold.mjs"

// The examples are withheld from the author. Test the actual release executable.
export function challenge(profile, samples) {
  const { include, exclude, draftIncludes } = samples
  for (const cases of [include, exclude]) {
    assert.ok(Array.isArray(cases) && cases.length >= 2 && cases.length <= 50)
    for (const s of cases) assert.ok(typeof s === "string" && s.trim() && s.length <= 300)
  }
  assert.ok(typeof draftIncludes === "string" && draftIncludes.trim())
  assert.ok(profile.draft.toLowerCase().includes(draftIncludes.toLowerCase()), "Draft missed the request")
  const tests = [...include.map((text) => ({ text, match: true })), ...exclude.map((text) => ({ text, match: false }))]
  const messages = tests.map(({ text }, i) => ({ message_id: String(i + 1), body: { text } }))
  const ids = messages.filter((_, i) => tests[i].match).map((m) => m.message_id)
  return { messages, ids }
}
export function checkBinary(name, root, profile, samples) {
  const { messages, ids } = challenge(profile, samples)
  const results = invoke(name, [{ profile: true }, { focus: messages }, { focus: [] }, {
    focus: messages.toReversed()
  }], root)
  assert.deepEqual(results, [{ profile }, { ids }, { ids: [] }, { ids: ids.toReversed() }])
  return { inputs: messages.length, matched: ids.length, reverse: true, empty: true }
}

export function checkManifest(variant) {
  assert.equal(variant.kind, "prompt-customized-source-scaffold")
  for (
    const [app, file, language] of [["Harbor", "clients/swift/src/focus.swift", "swift"], [
      "Relay",
      "clients/rust/src/focus.rs",
      "rust"
    ]]
  ) {
    const { profile, evidence } = variant.designs[app]
    const { generation: g } = Effect.runSync(Evidence.verifyEvidence(evidence))
    assert.equal(g.model, modelID)
    assert.equal(g.action, Design.name)
    assert.equal(g.origin.reused, false)
    assert.equal(g.promptSha256, sha(variant.briefs[app].prompt))
    assert.equal(g.taskSha256, g.promptSha256)
    assert.equal(g.systemSha256, sha(instruction))
    assert.deepEqual(g.outputs, [{ path: app + ".json", sha256: sha(JSON.stringify(profile)) }])
    assert.equal(variant.scaffoldHashes.generated[file], sha(generateNative(profile, language)))
  }
}
export async function checkJournal(root, variant) {
  checkManifest(variant)
  for (const { evidence } of Object.values(variant.designs)) {
    const rows = await Effect.runPromise(readGeneration(root, evidence.executionId).pipe(Effect.provide(stores(root))))
    assert.deepEqual(rows.get(Design.name), evidence)
  }
}
