import { FlowEngine } from "@smthrs/engine"
import { Interpreter } from "@smthrs/flow"
import { Effect, Layer } from "effect"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { memory } from "../../runtime.mjs"
import * as Evidence from "../../dist/agent/GenerationEvidence.js"
import { Customize, Design, designer, instruction } from "../../dist/Customize.js"
import { admission } from "../../factory/admit.mjs"
import { localRuntime, modelID } from "../../factory/local.mjs"
import { textHost } from "../../offline-model.mjs"
import { sha } from "../provenance.mjs"
import { publishGeneration, stores } from "../store.mjs"
export const grammar =
  String.raw`root ::= "{\"label\":" title ",\"first\":" word ",\"second\":" word ",\"draft\":" reply "}"
word ::= "\"" [a-z]{3,18} "\""
title ::= "\"" [A-Z] [a-zA-Z ]{2,12} "\""
reply ::= "\"" [A-Z] [a-zA-Z ,'-]{15,90} [.!?] "\""` + "\n"
export function validate(profile) {
  assert.deepEqual(Object.keys(profile).sort(), ["draft", "first", "label", "second"])
  for (const value of Object.values(profile)) {
    assert.equal(typeof value, "string")
    assert.equal(value.trim(), value)
    assert.ok(!/[\r\n]/.test(value))
  }
  assert.match(profile.label, /^[A-Z][a-zA-Z ]{2,12}$/)
  assert.match(profile.first, /^[a-z]{3,18}$/)
  assert.match(profile.second, /^[a-z]{3,18}$/)
  assert.ok(
    !profile.first.includes(profile.second) && !profile.second.includes(profile.first),
    "Use two independent triggers"
  )
  assert.match(profile.draft, /^[A-Z][a-zA-Z ,'-]{15,90}[.!?]$/)
  return profile
}
export async function design(root, briefs) {
  const limit = performance.now() + 180000
  const requests = join(root, "requests")
  mkdirSync(requests)
  const meter = admission(requests, { FACTORY_WORKERS: 1, FACTORY_CALLS: 2, FACTORY_USD: "0" })
  const model = await localRuntime(root)
  const boundary = Layer.succeed(FlowEngine.SnapshotBoundary, {
    snapshot: () => Effect.succeed([]),
    restore: () => Effect.void,
    diff: () => Effect.succeed([])
  })
  const results = {}
  try {
    for (const app of ["Harbor", "Relay"]) {
      const executionId = randomUUID(), prompt = briefs[app].prompt
      assert.equal(typeof prompt, "string")
      assert.ok(prompt.trim().length > 0 && prompt.length <= 1200)
      const host = textHost(async (request) => {
        assert.ok(JSON.stringify([request.messages, request.system]).includes(JSON.stringify(prompt).slice(1, -1)))
        return (await meter.call(app, 0, 0, async () => {
          const since = performance.now()
          const { text, tokens } = await model.generate(prompt, instruction, 158, grammar, limit - since)
          const usage = { model: modelID, costUSD: 0, tokens, ms: performance.now() - since, output: sha(text) }
          writeFileSync(join(requests, app + ".json"), JSON.stringify(usage), { flag: "wx" })
          return { usage, text }
        })).text
      }, "local-llama")
      const layers = Layer.mergeAll(Interpreter.layer(Customize), boundary, designer).pipe(
        Layer.provideMerge(host),
        Layer.provideMerge(memory)
      )
      const output = await Effect.runPromise(
        Customize.execute({ prompt }, { executionId }).pipe(Effect.provide(layers))
      )
      const path = app + ".json"
      writeFileSync(join(root, path), output, { flag: "wx" })
      const receipt = Effect.runSync(
        Evidence.createReceipt({
          executionId,
          action: Design.name,
          prompt,
          task: prompt,
          system: instruction,
          model: modelID,
          inputs: [],
          outputs: [{ path, sha256: sha(output) }]
        })
      )
      const evidence = await Effect.runPromise(publishGeneration(root, receipt).pipe(Effect.provide(stores(root))))
      results[app] = { profile: validate(JSON.parse(output)), evidence }
      console.log(app, "design recorded")
    }
    return results
  } finally {
    model.close()
  }
}
if (import.meta.main) {
  process.umask(0o077)
  const root = mkdtempSync(resolve(".vibe/native/design-"))
  console.log(root)
  await design(root, JSON.parse(readFileSync(new URL("./briefs.json", import.meta.url))))
}
