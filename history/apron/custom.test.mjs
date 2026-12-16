// Synthetic observer records, never evidence that an app was built.
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowEngine } from "@smthrs/engine"
import { Graph, Interpreter } from "@smthrs/flow"
import { Effect, Layer } from "effect"
import { memory } from "../runtime.mjs"
import { offline } from "../offline-model.mjs"
import { Apron, features as original } from "../dist/apron.js"
import { features as example, editPrompt } from "../dist/apron-custom.js"
import { control } from "./eval.mjs"
import { challenge, treeDigest, gradePair, manifest, prepare, runPair } from "./custom.mjs"

function observed(build, workspace, compiler, char) {
  const capture = control()
  capture.native.executableSha256 = char.repeat(64)
  if (compiler === "rustc") capture.native.images = ["AppKit"]
  const inputs = Object.fromEntries(build.outputs.filter(path => !path.startsWith("docs/")).map(path => [path, char.repeat(64)]))
  capture.releaseSha256 = capture.native.executableSha256
  return {
    generated: { ...inputs }, capture, workspace, initialFiles: [], actions: manifest(build),
    build: { compiler, exit: 0, testExit: 0, tree: treeDigest(inputs), executable: char.repeat(64), inputs },
  }
}

// Offline model has no file capabilities. The test observes dispatched prompts only.
const boundary = Layer.succeed(FlowEngine.SnapshotBoundary, {
  snapshot: () => Effect.succeed([]), restore: () => Effect.void, diff: () => Effect.succeed([]),
})

const root = mkdtempSync(join(tmpdir(), "apron-pair-"))
try {
  const prompts = structuredClone(example)
  const cosmetic = structuredClone(example)
  cosmetic[3].tests += " Use a different font."
  prompts[0].tests = "Use Rust stubs for two independently connected servers named Chat. Assert that duplicate IDs cannot merge the two inboxes or expose another tenant's drafts. Exercise keyboard-only input without sockets."
  prompts[3].tests = "Start in ops at message 101. Navigate with J/K/J to dev/102, ops/101 and back. Keep dev highlighted when 103 arrives. Press D without transmitting anything. Reboot and verify the two ops rows remain. Cover room discovery, fallback, membership changes and presence."
  prompts[5].tests = "Choose the second row and reply using R. Enter jkd as literal text and dismiss with Escape. Press R again and send once to dev with reply_to 102. Preserve newline input, retryable errors, draft isolation, mentions and out-of-order confirmations."
  prompts[9].tests = "With outbound access blocked, run Cargo offline tests and launch the compiled AppKit process. Use VoiceOver controls for login, membership, keyboard-only triage, sending, editing, reactions, reconnect and logout. Record wire observations and reject browser wrappers."
  const jobs = prepare(prompts).jobs
  assert.equal(jobs.length, 30)
  assert.deepEqual(jobs.at(-1).writes, ["src/integration.rs", "Cargo.toml"])
  const baseline = observed(Apron, "/isolated/swift", "swiftc", "a")
  const calls = []
  const pair = await runPair(baseline, root, {
    async edit({ flow, editor }) {
      assert.ok(editor)
      const { nodes, diagnostics } = Graph.build(flow, {})
      assert.deepEqual(diagnostics, [])
      const actions = nodes.filter(n => n.kind === "ActionCall")
      assert.equal(actions.length, 1)
      assert.equal(actions[0].ast.action, "ApronCustom/EditPrompts")
      assert.equal(editPrompt(actions[0].ast.payload.original), challenge.edit)
      calls.push("edit")
      const requests = []
      const runtime = Layer.mergeAll(Interpreter.layer(flow), editor, boundary).pipe(
        Layer.provideMerge(offline(requests, () => JSON.stringify(prompts))),
        Layer.provideMerge(memory))
      const text = await Effect.runPromise(flow.execute({}, { executionId: "test-apron-edit" }).pipe(Effect.provide(runtime)))
      assert.equal(requests.length, 1)
      assert.ok(requests[0].includes("Rewrite the supplied Swift generation prompts"))
      assert.ok(requests[0].includes(original[3].docs))
      assert.ok(!requests[0].includes(example[3].docs))
      return text
    },
    async generate({ workspace, build, revisedSha256 }) {
      calls.push("generate")
      assert.deepEqual(readdirSync(workspace), [])
      assert.equal(build.lanes[3].tests.prompt, prompts[3].tests)
      assert.ok(jobs.some(job => job.prompt === prompts[3].tests))
      const requests = []
      const authors = build.lanes.flatMap(lane => [lane.docs.layer, lane.tests.layer, lane.implementation.layer])
      const gates = build.gates.map(gate => gate.toLayer(() => Effect.succeed("fixture only")))
      const runtime = Layer.mergeAll(Interpreter.layer(build.flow), boundary, ...authors, ...gates).pipe(
        Layer.provideMerge(offline(requests)), Layer.provideMerge(memory))
      await Effect.runPromise(build.flow.execute({}, { executionId: "test-apron-rust" }).pipe(Effect.provide(runtime)))
      assert.equal(requests.length, 30)
      for (const { prompt, writes } of jobs) {
        const expected = JSON.stringify("Output: " + writes.join(", ") + "\n" + prompt).slice(1, -1)
        assert.equal(requests.filter(request => request.includes(expected)).length, 1, writes.join(", "))
      }
      assert.ok(requests.every(request => !request.includes(original[3].docs)))
      return {
        ...observed(build, workspace, "rustc", "b"), revisedSha256, startedAt: Date.now(),
        triage: {
          initial: ["ops/101", "dev/102"], keys: ["j", "k", "j"], selected: ["dev/102", "ops/101", "dev/102"],
          afterArrival: "dev/102", pointerEvents: [], replyKeys: ["r", "j", "k", "d", "Escape", "r", "Return"],
          afterEscape: "dev/102", restoredText: "jkd", whileTyping: [],
          sent: [{ method: "message", id: "reply", params: { room_id: "dev", reply_to: { message_id: "102" }, body: { text: "jkd" } } }],
          resolveKey: "d", resolveWrites: [], remaining: ["ops/101", "ops/103"], restarted: ["ops/101", "ops/103"], otherServer: ["dev/102"],
        },
      }
    },
  })
  assert.deepEqual(calls, ["edit","generate"])
  assert.deepEqual((await gradePair(pair)).failed, [])
  assert.equal((await gradePair({})).passed, 0)
  for (const invalid of [original, example, cosmetic, [], prompts.toReversed()]) {
    await assert.rejects(runPair(baseline, root, { edit: () => JSON.stringify(invalid), generate: () => calls.push("invalid") }))
  }
  assert.deepEqual(calls, ["edit","generate"])
  const defects = [
    ["delta/edited-prompts", p => p.edit.revised = original],
    ["delta/edited-prompts", p => p.edit.editSha256 = "bad"],
    ["delta/edited-prompts", p => p.edit.revised[0].sources = []],
    ["delta/prompt-lineage", p => p.edit.revised[3].tests += " A different instruction."],
    ["delta/prompt-lineage", p => p.custom.actions = p.baseline.actions],
    ["delta/prompt-lineage", p => p.custom.startedAt = p.edit.completedAt - 1],
    ["delta/clean-workspaces", p => p.custom.workspace = p.baseline.workspace],
    ["delta/clean-workspaces", p => p.custom.initialFiles.push("client.swift")],
    ["delta/distinct-clients", p => p.custom = p.baseline],
    ["delta/distinct-clients", p => p.custom.build.executable = p.baseline.build.executable],
    ["delta/rust-build", p => p.custom.build.compiler = "swiftc"],
    ["delta/rust-build", p => delete p.custom.build.inputs["src/rooms.rs"]],
    ["delta/rust-build", p => p.custom.capture.native.executableSha256 = "bad"],
    ["delta/rust-build", p => p.custom.build.testExit = 1],
    ["delta/rust-build", p => p.custom.generated["src/rooms.rs"] = "e".repeat(64)],
    ["delta/rust-build", p => p.custom.build.tree = "c".repeat(64)],
    ["delta/swift-baseline", p => delete p.baseline.capture.releaseSha256],
    ["delta/swift-baseline", p => p.baseline.capture.native.executableSha256 = "f".repeat(64)],
    ["delta/keyboard-inbox", p => p.custom.triage.pointerEvents.push("click")],
    ["delta/keyboard-inbox", p => p.custom.triage.selected[1] = "dev/102"],
    ["delta/draft-focus", p => p.custom.triage.restoredText = ""],
    ["delta/reply-routing", p => p.custom.triage.sent[0].params.room_id = "ops"],
    ["delta/local-resolution", p => p.custom.triage.resolveWrites.push("read")],
    ["delta/local-resolution", p => p.custom.triage.restarted.push("dev/102")],
    ["custom/delivery-order", p => p.custom.capture.delivery.replyFirst = []],
    ["baseline/native-process", p => p.baseline.capture.native.images.push("WebKit")],
  ]
  for (const [name, mutate] of defects) {
    const invalid = structuredClone(pair)
    mutate(invalid)
    const result = await gradePair(invalid)
    assert.ok(!result.ok && result.failed.includes(name), name + " " + JSON.stringify(result.failed))
  }
  console.log("Synthetic pair only. 92/92 passed. Empty capture, five invalid edits and", defects.length, "mutations rejected.")
} finally {
  rmSync(root, { recursive: true, force: true })
}
