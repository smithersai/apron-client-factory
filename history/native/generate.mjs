// Run from the project root. Use a new private directory for every attempt.
// Models see only the public task and already generated, declared artifacts.
import { FlowEngine } from "@smthrs/engine"
import { Flow, Interpreter } from "@smthrs/flow"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { memory } from "../runtime.mjs"
import { challenge, validate } from "../apron/custom.mjs"
import * as Evidence from "../dist/agent/GenerationEvidence.js"
import { Edit, editor, generate, rewrite } from "../dist/apron-custom.js"
import { Apron, features } from "../dist/apron.js"
import { localRuntime, modelID } from "../factory/local.mjs"
import { bindAuthor, textHost } from "../offline-model.mjs"
import { checkAccountContract, checkTransport, desktopBrief, requireRepairCapacity } from "./desktop.mjs"
import { editFormat, editGrammar, editInput, expandEdit } from "./edit-grammar.mjs"
import { escalate } from "./escalate.mjs"
import { checkProposals, inspect, loadSource } from "./preflight.mjs"
import { importReviewedEdit, reviewedEditDigest, verifyEdit } from "./provenance.mjs"
import { byPath, entries, publishGeneration, publishRepairs, readGeneration, stores } from "./store.mjs"
import { testContract } from "./test-contract.mjs"

import { admission, cheap, forecast, nativePolicy, oncePerAction, select } from "../factory/admit.mjs"
import { local, recorder } from "../factory/report.mjs"
import { candidate, cargoManifest, compiler, generatedTests } from "./compile-proposal.mjs"

process.umask(0o077)
const root = resolve(process.argv[2])
const stage = process.argv[3]
if (!["edit", "swift", "rust"].includes(stage)) throw Error("Choose edit, swift or rust")
const work = join(root, stage)
const previous = process.argv[4] && resolve(process.argv[4])
if (previous && stage === "edit") throw Error("The editor requires a fresh run")
const startedAt = Date.now()
const timer = performance.now()
const allowance = Number(process.env.FACTORY_SECONDS ?? 3600)
if (!Number.isInteger(allowance) || allowance < 1 || allowance > 5400) throw Error("Invalid local inference time limit")
const executionId = stage + "-" + randomUUID()
const trace = recorder(stage, process.env.FACTORY_FIXTURE ? "scripted" : "proposal", root)
const policy = nativePolicy()
const attempts = Number(process.env.FACTORY_REPAIRS ?? 2)
if (![0, 1, 2].includes(attempts)) throw Error("Expected 0, 1 or 2 repairs")
const useLocal = policy === "local"
const routeId = useLocal ? "local-llama" : "scripted-cli"
const model = useLocal ? modelID : cheap
if (!useLocal && !["compile", "1"].includes(process.env.FACTORY_FIXTURE) && process.env.FACTORY_OFFLINE !== "1") {
  throw Error("Paid CLI disabled. Use the local model or verified offline reuse.")
}
const diagnostics = {}
const fixture = process.env.FACTORY_FIXTURE === "1"
if (process.env.FACTORY_FIXTURE && (useLocal || !process.env.TMPDIR || process.env.PATH !== process.env.TMPDIR)) {
  throw Error("Scripted tests require an isolated command directory")
}
const info = (usage) => ({
  model: usage.model[0],
  tokens: usage.reused ? 0 : usage.tokens ?? null,
  usd: usage.reused ? 0 : usage.costUSD ?? null,
  cache: usage.reused ? "hit" : "miss"
})
const sha = (text) => createHash("sha256").update(text).digest("hex")
const read = (path) => readFileSync(path, "utf8")
const write = (path, data) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data, { flag: "wx", mode: 0o600 })
}
const save = (path, data) => write(join(root, path), JSON.stringify(data, null, 2) + "\n")
const priorEdit = process.env.FACTORY_PRIOR_EDIT === "reviewed"
if (priorEdit && stage !== "rust") throw Error("Prior edit applies only to Rust")
const edit = stage === "rust" ? (priorEdit ? importReviewedEdit() : JSON.parse(read(join(root, "edit.json")))) : null
const edited = edit && verifyEdit(edit)
const build = edited ? generate(edited) : stage === "swift" ? Apron : null
const contractOnly = process.env.FACTORY_SCOPE === "contract"
if (contractOnly && !build) throw Error("Select a native proposal for a contract run")
const lanes = contractOnly ? build.lanes.slice(0, 1) : build?.lanes
const jobs = lanes?.flatMap((l) => [l.docs, l.tests, l.implementation]) ?? []
const flow = contractOnly ?
  Flow.make("ApronFactory/Contract", {
    payload: {},
    success: Schema.String,
    error: jobs[0].action.errorSchema,
    effects: {
      reads: jobs.flatMap((j) => j.reads),
      writes: jobs.flatMap((j) => j.writes),
      tier: "compensable",
      mode: "expected",
      onConflict: "serialize"
    },
    body: () => lanes[0].plan
  }) :
  build?.flow ?? rewrite
const gates = []
mkdirSync(root, { recursive: true, mode: 0o700 })
mkdirSync(work)
const initialFiles = readdirSync(work)
const logs = join(root, "requests")
mkdirSync(logs, { recursive: true })
const dispatches = {}
const lock = join(root, ".generation-lock")
write(lock, executionId)
let meter, evidence, runtimeModel
const ongoing = new Set()
try {
  if (priorEdit) {
    save("edit.json", edit)
    trace.outcomes.editOrigin = edit.origin
  }
  meter = admission(logs, useLocal ? { ...process.env, FACTORY_USD: "0", FACTORY_WORKERS: 1 } : process.env)
  if (useLocal && process.env.FACTORY_OFFLINE !== "1") runtimeModel = await localRuntime(root)
  const compile = build && !fixture ? compiler(root, stage) : null
  const ext = stage === "swift" ? "swift" : "rs"
  const scaffold = stage === "rust"
    ? cargoManifest
    : "import Foundation\n@main enum Bootstrap { static func main() {} }\n"
  if (compile) {
    const start = performance.now()
    const stub = stage === "swift" ? { "bootstrap.swift": scaffold } : { "integration.rs": "fn main() {}" }
    diagnostics.bootstrap = compile(stub, "bootstrap", true)
    trace.add("bootstrap", start, [], { ...local, outcome: diagnostics.bootstrap.result })
    if (diagnostics.bootstrap.result !== "pass") throw Error("Host bootstrap failed")
  }
  if (build) write(join(root, stage + "-scaffold", stage === "rust" ? "Cargo.toml" : "Bootstrap.swift"), scaffold)
  evidence = ManagedRuntime.make(stores(root))
  const prior = previous &&
    await Effect.runPromise(
      readGeneration(previous, read(join(previous, stage + ".execution"))).pipe(Effect.provide(stores(previous)))
    )
  if (prior) {
    for (const row of prior.values()) {
      for (const output of row.generation.outputs) {
        assert.equal(sha(readFileSync(join(previous, stage, output.path))), output.sha256, "raw outputs changed")
      }
    }
  }
  write(join(root, stage + ".execution"), executionId)
  const boundary = Layer.succeed(FlowEngine.SnapshotBoundary, {
    snapshot: () => Effect.sync(() => readdirSync(work, { recursive: true })),
    restore: () => Effect.die("Discard this private attempt after failure"),
    diff: (before) => Effect.sync(() => readdirSync(work, { recursive: true }).filter((f) => !before.includes(f)))
  })
  async function infer(task, system, label, model, priority) {
    if (process.env.FACTORY_OFFLINE === "1") throw Error("Offline mode prohibits inference")
    const kind = label.includes("-repair-")
      ? "repair"
      : label.includes("-src-integration.")
      ? "integration"
      : label.split("-")[1] ?? "edit"
    const since = performance.now()
    let usage
    const { cap, maxTokens } = forecast(model, task, system, kind)
    const pending = meter.call(label, priority, cap, async () => {
      if (useLocal) {
        assert.equal(model, modelID)
        const admitted = performance.now()
        const modelInput = kind === "edit" ? editInput(task) : task
        const result = await runtimeModel.generate(
          modelInput,
          system,
          maxTokens,
          kind === "edit" ? editGrammar() : undefined,
          allowance * 1000 - (performance.now() - timer)
        ).catch((error) => {
          usage = {
            model: [model],
            tokens: null,
            costUSD: 0,
            cap,
            maxTokens,
            failed: true,
            ms: performance.now() - since
          }
          save("requests/" + label + ".json", usage)
          throw error
        })
        const replacement = kind === "edit"
        if (replacement) write(join(root, "requests", "replacements.json.txt"), result.text)
        const text = replacement ? expandEdit(features, result.text) : result.text
        usage = {
          tokens: result.tokens,
          cap,
          maxTokens,
          model: [model],
          costUSD: 0,
          ms: performance.now() - admitted,
          waitMs: admitted - since,
          promptSha256: sha(task),
          systemSha256: sha(system),
          outputSha256: sha(text),
          ...(replacement ? { replacementsSha256: sha(result.text), modelInputSha256: sha(modelInput) } : {})
        }
        save("requests/" + label + ".json", usage)
        console.log(label, model, result.tokens, 0, Math.round(usage.ms))
        return { usage, text }
      }
      assert.ok(process.env.FACTORY_FIXTURE && process.env.PATH === process.env.TMPDIR)
      // A named test stub in a private root, never a paid provider on PATH.
      const cli = spawn(process.execPath, [join(process.env.TMPDIR, "factory-fixture.cjs"), "--model", model], {
        cwd: work,
        stdio: "pipe",
        timeout: 15000,
        env: { HOME: process.env.TMPDIR, TMPDIR: process.env.TMPDIR, PATH: process.env.TMPDIR }
      })
      let stdout = ""
      cli.stdout.on("data", (chunk) => stdout += chunk)
      cli.stderr.resume()
      cli.stdin.end(task)
      const exit = await new Promise((ok, fail) => {
        cli.on("close", ok)
        cli.on("error", fail)
      })
      const result = JSON.parse(stdout || "{}")
      const detail = result.modelUsage?.[model]
      const tokens = detail && Number.isInteger(detail.inputTokens) && Number.isInteger(detail.outputTokens) ?
        detail.inputTokens + detail.outputTokens + (detail.cacheReadInputTokens ?? 0) +
        (detail.cacheCreationInputTokens ?? 0) :
        null
      usage = {
        tokens,
        cap,
        maxTokens,
        model: Object.keys(result.modelUsage ?? {}),
        costUSD: result.total_cost_usd,
        ms: result.duration_ms,
        promptSha256: sha(task),
        systemSha256: sha(system),
        outputSha256: sha(result.result ?? "")
      }
      save("requests/" + label + ".json", usage)
      if (exit || result.is_error || !result.result || usage.model.length !== 1 || usage.model[0] !== model) {
        throw Error(label + " " + JSON.stringify([exit, result.subtype, usage.model]))
      }
      console.log(label, usage.model, usage.costUSD, usage.ms)
      return { usage, text: result.result.trim().replace(/^```[^\n]*\n/, "").replace(/\n```$/, "") }
    })
    ongoing.add(pending)
    try {
      return await pending
    } catch (error) {
      const dispatched = readdirSync(logs).includes(label + ".started")
      trace.add("failed/" + label, since, [], {
        model,
        cache: dispatched ? "miss" : "disabled",
        tokens: dispatched ? usage?.tokens ?? null : 0,
        usd: dispatched ? usage?.costUSD ?? null : 0,
        outcome: "fail",
        repair: kind === "repair"
      })
      throw error
    } finally {
      ongoing.delete(pending)
    }
  }

  const editSystem = useLocal ?
    editFormat :
    "Return only a JSON array of ten edited briefs, all keys intact. No code fences. Use Rust in contracts, AppKit and Cargo.toml in integration, inbox in rooms, reply and Escape in composer. Replace all Swift references. Important: create completely fresh and detailed wording for contracts, rooms, composer and integration. All three fields of these four must be entirely rewritten with at least 20 distinct word pairs per brief. Write at least 60 words total for each of these four features, using original examples. Do not keep any original sentences in them. Preserve sources exactly. Each field must have at least 30 characters."
  const host = textHost(
    async () => {
      if (build) throw Error("Unbound author action")
      const since = performance.now()
      const response = await infer(challenge.edit, editSystem, "edit", model, 10)
      trace.add(Edit.name, since, [], info(response.usage))
      return response.text
    },
    routeId,
    useLocal ? 45 * 60_000 : undefined
  )
  async function author(job) {
    const since = performance.now()
    const { path, reads, writes, prompt } = job
    const phase = path.split("/")[0]
    const feature = path.split("/")[1].split(".")[0]
    const role = phase === "docs"
      ? "spec"
      : phase === "test"
      ? "test"
      : feature === "contracts"
      ? "contract"
      : feature === "integration"
      ? "integration"
      : "implementation"
    const model = select(role, 0, policy)
    const priority = feature === "contracts"
      ? 10
      : role === "implementation"
      ? 6
      : role === "test"
      ? 5
      : feature === "integration"
      ? 4
      : 2
    const label = stage + "-" + path.replaceAll("/", "-")
    const inputs = reads.map((path) => [path, read(join(work, path))])
    const task = "Output: " + path + "\n" + prompt + "\n\n" + inputs.map(([f, s]) => f + "\n" + s).join("\n\n") +
      (role === "integration" ? "\nHost scaffold (replace bootstrap, keep manifest):\n" + scaffold : "")
    const language = stage === "swift" ?
      "Swift 5 native AppKit app. Foundation URLSessionWebSocketTask and JSONSerialization. No external packages." :
      "Rust 2021. serde_json, tungstenite with native-tls. Use a native AppKit window via Objective-C FFI. No Swift, no web UI."
    // Regression constraints belong to the factory. A changed instruction invalidates reuse.
    const contract = {
      contracts:
        "Own shared types here only. Must typecheck alone. No UI, executable or feature imports. Every declaration and its initializer must be usable by other modules. Use string IDs and v11 method names including room_list and history. Share only declarations, never implement auth, sending or session state here. Use only standard-library and Foundation types in the shared contract. No unresolved types. Define all fields and constructors. Prefer protocols or traits for behavior.",
      transport:
        "Trim pasted addresses. server.apron.chat defaults to wss://server.apron.chat/. Preserve explicit paths. Only allow ws on loopback. Reject URL credentials, queries and fragments.",
      rooms:
        "Show available and joined room titles, disambiguate duplicates and always route actions by room_id. Keep joined rooms selectable even with no messages. Scope drafts and resolved IDs by full normalized server URL (including path) and account. Guest IDs rotate. Exclude acknowledged sent message IDs from unread after reconnect, never suppress an entire past identity.",
      presentation:
        "When from.name is missing display the sender ID once. Avoid repeating the same ID as both display name and handle.",
      timeline: "Never resurrect a tombstone. A later deletion advances its log_id. Compare IDs numerically.",
      composer:
        "Keep unsent text while switching to and from an empty room. Clear only the exact draft acknowledged by request ID.",
      recovery:
        "On reconnect send history with room_id, after=successor(checkpoint), before=head inclusive. Match response id. Read result.messages[].message_id before releasing buffered events.",
      accounts:
        "Reject URL credentials, queries and fragments. Read the server notification before submitting any auth request. Verify params.auth and wait for result.you.user_id. Never send credentials on a redirect.",
      mutations:
        "The method is message for edits and deletions. Use deleted:true. Send the complete emojis set with reactions.",
      integration:
        "Use server, auth, room_list with joined, history, message for send and reply, and reactions. Never use message_send or message_edit. Wait for server.auth before sign-in and result.you.user_id before other requests. Use exactly the supplied module APIs. No duplicate type definitions, missing modules or invented local dependencies. Render a real timeline above the composer with messages from the selected room and a visible send acknowledgement. Update UI state on the main actor."
    }
    const rule = contract[path.split("/").at(-1).split(".")[0]]
    const moduleRules = stage === "swift" ?
      "All src files are one Swift module. Never repeat types or protocols supplied by contracts.swift. No imports of sibling files." :
      "One Rust crate. Integration declares mod for accounts, composer, contracts, mutations, presentation, recovery, rooms, timeline and transport. Use crate::contracts for shared types. Do not invent module names, git or path dependencies. External crates allowed: serde_json, tungstenite with native-tls."
    const system =
      (useLocal ? "Local format v5. Output one concise file without explanations. Use working macOS code. " : "") +
      language + " " + desktopBrief(stage, feature) + " " + moduleRules + (rule ? " " + rule : "") +
      " macOS arm64. Apron v11 uses text frames {method,id,params}, {id,result}, {method,params}; wait for {method:'server',params:{apron:11,auth:['guest']}} before auth guest scheme/name; wait for matching result.you.user_id before room_list (result.joined[].room_id) or message (send, reply, edit); reply_to is {message_id}, body is {text}, IDs are strings. Use only the supplied declarations. Preserve expected APIs of neighboring modules. Every non-integration feature must compile against contracts alone. No new global names outside a feature-specific namespace. No dependencies on types from tests. No network or execution. Return only the full contents of the requested file, no fences. " +
      (path.startsWith("docs/") ?
        "Concise contract, 170 words max. Give API signatures." :
        path.startsWith("test/")
        ? "Write focused executable tests, at most 55 lines. " + testContract(path)
        : "Implement working, compact, secure code. No TODOs. Prefer under 200 lines.") +
      (writes.length > 1 ? " Host supplies Cargo.toml separately. Return Rust only." : "")
    const instructions = useLocal && role === "contract"
      ? (stage === "swift" ?
        "Swift 5, format v5. Return ONLY protocol declarations for FrameTransport, ProtectedAccountStore and DesktopViewModel. Use Foundation types. Every protocol must declare operations, no method bodies or implementation comments. No executable code. ProtectedAccountStore must declare func loadToken(scope: String) throws -> String?, func saveToken(_ token: String, scope: String) throws and func deleteToken(scope: String) throws. No sign-up, password or account creation method. No structs, classes or examples." :
        "Rust 2021, format v5. Return only public traits, structs and enums. Use standard-library types. Only load/save/delete a token via the account store. No password, sign-up or account creation method. No method bodies or implementation comments. No examples.")
      : system
    const action = job.action.name
    const from = prior?.get(action)?.generation
    const hashes = Object.fromEntries(inputs.map(([k, v]) => [k, sha(v)]))
    const request = { executionId, action, model, prompt, task, system: instructions, inputs: entries(hashes) }
    const data = {}
    let receipt, usage
    if (
      from && from.model === model && from.taskSha256 === sha(task) && from.systemSha256 === sha(instructions) &&
      from.promptSha256 === sha(prompt)
    ) {
      const meta = JSON.parse(read(join(previous, "requests", label + ".json")))
      assert.deepEqual(meta.model, [model])
      assert.equal(meta.promptSha256, sha(task))
      assert.equal(meta.systemSha256, sha(instructions))
      for (const file of writes) data[file] = readFileSync(join(previous, stage, file))
      const outputs = writes.map((path) => ({ path, sha256: sha(data[path]) }))
      receipt = Effect.runSync(Evidence.reuseReceipt(from, { ...request, outputs }))
      usage = { ...meta, reused: true }
      save("requests/" + label + ".json", usage)
    } else {
      const response = await infer(task, instructions, label, model, priority)
      usage = response.usage
      if (!response.text.trim()) throw Error("Empty proposal")
      data[path] = response.text.trim() + "\n"
      if (writes.length > 1) data["Cargo.toml"] = cargoManifest
      const outputs = writes.map((path) => ({ path, sha256: sha(data[path]) }))
      receipt = Effect.runSync(Evidence.createReceipt({ ...request, outputs }))
    }
    for (const file of writes) write(join(work, file), data[file])
    const raw = await evidence.runPromise(publishGeneration(work, receipt))
    dispatches[action] = { prompt: sha(prompt), inputs: hashes, outputs: byPath(receipt.outputs), evidence: raw }
    save("requests/" + label + ".dispatch", dispatches[action])
    trace.author(job, since, info(usage))
    if (compile && phase === "src" && role !== "integration") {
      const checkStart = performance.now()
      const subset = Object.fromEntries(
        [...reads.filter((f) => f.startsWith("src/")), path].map((f) => [f.slice(4), read(join(work, f))])
      )
      const check = compile(subset, feature)
      diagnostics[feature] = check
      trace.add("compile/" + feature, checkStart, [action], { ...local, outcome: check.result })
      trace.verified(path, "compile/" + feature)
      if (role === "contract" || feature === "transport") {
        try {
          if (role === "contract") checkAccountContract(subset["contracts." + ext])
          else checkTransport(subset["transport." + ext])
        } catch (error) {
          meter.close()
          trace.outcomes.contractError = error.message
          throw error
        }
      }
      try {
        requireRepairCapacity(diagnostics, attempts)
      } catch (error) {
        meter.close()
        trace.outcomes.stopReason = error.message
        throw error
      }
      if (role === "contract" && check.result === "fail" && !contractOnly) {
        meter.close()
        throw Error("Shared source failed independent compilation")
      }
    }
    return (usage.reused ? "Reused " : "Wrote ") + writes.join(", ")
  }
  // Keep raw outputs immutable. One isolated failing feature per build can use
  // two bounded corrections. A new verification always follows a changed file.
  async function repairFeature(review) {
    const failed = jobs.find((j) =>
      j.path.startsWith("src/") && diagnostics[j.path.slice(4).split(".")[0]]?.result === "fail"
    )
    if (!failed || !attempts) return
    const path = failed.path, action = failed.action.name, filename = path.slice(4)
    const base = join(root, stage + "-review")
    const file = join(base, path)
    const shared = read(join(base, "src/contracts." + ext))
    const inputs = Object.fromEntries(failed.reads.map((f) => [f, read(join(f.startsWith("src/") ? base : work, f))]))
    const records = await evidence.runPromise(readGeneration(root, executionId))
    let current = records.get(action)
    let last = trace.rows.at(-1).id
    let since
    const system = "Fix only the compiler errors in " + filename +
      ". Use supplied interfaces exactly. No tools, network or changes to tests. Return only the complete source file."
    await escalate({
      source: read(file),
      policy,
      attempts,
      diagnose: (text, i) => compile({ ["contracts." + ext]: shared, [filename]: text }, "verify-feature-" + i),
      infer: async (text, errors, model, i) => {
        since = performance.now()
        const task = JSON.stringify({ prompt: failed.prompt, inputs, source: text, errors })
        const label = stage + "-repair-" + i
        const response = await infer(task, system, label, model, 12)
        return { ...response, task, label }
      },
      record: async ({ prior, next, model, proposal, result, attempt }) => {
        const { label, task, usage } = proposal
        const measured = entries({ [path]: sha(next) })
        const attemptReceipt = Effect.runSync(Evidence.createReceipt({
          executionId: executionId + "-" + label,
          action: action + "/repair",
          model,
          prompt: failed.prompt,
          task,
          system,
          inputs: entries(
            Object.fromEntries([...Object.entries(inputs), [path, prior]].map(([f, text]) => [f, sha(text)]))
          ),
          outputs: measured
        }))
        assert.equal(sha(prior), byPath(current.effectiveOutputs)[path])
        writeFileSync(file, next)
        await evidence.runPromise(publishGeneration(base, attemptReceipt))
        if (prior !== next) {
          current = Effect.runSync(
            Evidence.addRepair(current, {
              reason: "compiler " + attemptReceipt.receiptDigest,
              patch: JSON.stringify({ before: sha(prior), after: sha(next) }),
              repairedOutputs: measured
            })
          )
          await evidence.runPromise(Evidence.emit(current, current.repairs.length))
        }
        trace.add(label, since, [last], { ...info(usage), outcome: result.result, repair: true })
        last = label
        diagnostics[label] = result
        const before = sha(read(join(work, path)))
        if (before === sha(next)) delete review.changes[filename]
        else review.changes[filename] = { before, after: sha(next) }
      }
    })
    if (last.startsWith(stage + "-repair-")) {
      const sinceFull = performance.now()
      review.after = inspect(stage, loadSource(base, stage))
      writeFileSync(join(base, "review.json"), JSON.stringify(review, null, 2) + "\n")
      diagnostics.final = compile(candidate(base), "final", true)
      trace.add("compile/final", sinceFull, [last], { ...local, outcome: diagnostics.final.result })
    }
  }
  // A model-turn timeout or interrupted callback can be redelivered. Keep the
  // original promise for the entire execution, including terminal failures.
  const authors = oncePerAction(author)
  const layers = build ?
    [
      ...jobs.map((job) => bindAuthor(job, authors, routeId)),
      ...build.gates.map((g) =>
        g.toLayer(({ check }) =>
          Effect.sync(() => {
            trace.add(g.name, performance.now(), [jobs.at(-1).action.name], local)
            gates.push(check)
            return "Deferred for independent native verification"
          })
        )
      )
    ] :
    [editor]
  const runtime = Layer.mergeAll(Interpreter.layer(flow), boundary, ...layers).pipe(
    Layer.provideMerge(host),
    Layer.provideMerge(memory)
  )
  const output = await Effect.runPromise(flow.execute({}, { executionId }).pipe(Effect.provide(runtime)))
  const completedAt = Date.now()
  if (contractOnly) {
    assert.equal(Object.keys(dispatches).length, 3)
    trace.outcomes.firstCompile = diagnostics.contracts?.result ?? null
    trace.outcomes.scope = "shared contract only"
    if (compile && diagnostics.contracts.result !== "pass") throw Error("Contract failed")
    if (compile) {
      const since = performance.now()
      diagnostics.tests = generatedTests(compile, work, work, lanes)
      trace.add("compile/contract-tests", since, ["compile/contracts"], { ...local, outcome: diagnostics.tests.result })
      if (diagnostics.tests.result !== "pass") throw Error("Contract tests did not compile or lack assertions")
    }
  } else if (build) {
    if (Object.keys(dispatches).length !== 30 || gates.length !== 3) throw Error("Incomplete plan")
    if (compile) {
      const since = performance.now()
      diagnostics.raw = compile(candidate(work), "raw", true)
      trace.outcomes.firstCompile = diagnostics.raw.result
      trace.add("compile/raw", since, [jobs.at(-1).action.name], { ...local, outcome: diagnostics.raw.result })
    }
    const beforeRepair = performance.now()
    const review = checkProposals(work, stage, join(root, stage + "-review"))
    await evidence.runPromise(
      publishRepairs(join(root, stage + "-review"), Object.values(dispatches).map((r) => r.evidence), review.changes)
    )
    const changed = Object.keys(review.changes)
    if (changed.length) {
      trace.add("preflight/repair", beforeRepair, compile ? ["compile/raw"] : [jobs.at(-1).action.name], {
        ...local,
        repair: true
      })
      if (compile) {
        const since = performance.now()
        diagnostics.repaired = compile(candidate(join(root, stage + "-review")), "repaired", true)
        trace.add("compile/repaired", since, ["preflight/repair"], { ...local, outcome: diagnostics.repaired.result })
      }
    }
    if (compile && (diagnostics.repaired ?? diagnostics.raw).result === "fail") await repairFeature(review)
    if (compile) {
      const since = performance.now()
      diagnostics.tests = generatedTests(compile, work, join(root, stage + "-review"), lanes)
      trace.add("compile/generated-tests", since, [trace.rows.at(-1).id], {
        ...local,
        outcome: diagnostics.tests.result
      })
    }
    trace.outcomes.preflight = review.after.length ? "fail" : "pass"
    const records = await evidence.runPromise(readGeneration(root, executionId))
    assert.equal(records.size, jobs.length)
    console.log("Generated proposals only. Review source before running the separate native release gate.")
    save(stage + ".json", {
      status: "unverified",
      executionId,
      startedAt,
      completedAt,
      policy,
      initialFiles,
      revisedSha256: edited && sha(JSON.stringify(edited)),
      editDigest: priorEdit ? reviewedEditDigest : edit?.evidence.evidenceDigest ?? null,
      actions: Object.fromEntries(Object.entries(dispatches).map(([name, r]) => [name, r.prompt])),
      deferredGates: gates,
      review
    })
    if (compile && (diagnostics.final ?? diagnostics.repaired ?? diagnostics.raw).result !== "pass") {
      throw Error("Proposal did not compile")
    }
    if (compile && diagnostics.tests.result !== "pass") throw Error("Generated test suite did not compile")
    if (review.after.length) throw Error("Candidate preflight failed: " + review.after.join(", "))
  } else {
    write(join(work, "raw.json"), output)
    const revised = validate(JSON.parse(output))
    const canonical = JSON.stringify(revised)
    write(join(work, "revised.json"), canonical)
    const receipt = Effect.runSync(Evidence.createReceipt({
      executionId,
      action: Edit.name,
      model,
      prompt: challenge.edit,
      task: challenge.edit,
      system: editSystem,
      inputs: [],
      outputs: entries({ "raw.json": sha(output), "revised.json": sha(canonical) })
    }))
    const row = await evidence.runPromise(publishGeneration(work, receipt))
    save("edit.json", { executionId, startedAt, completedAt, editSha256: challenge.editSha256, revised, evidence: row })
  }
} catch (error) {
  meter?.close()
  trace.outcomes.status = "failed"
  throw error
} finally {
  await Promise.allSettled([...ongoing])
  runtimeModel?.close()
  await evidence?.dispose()
  trace.outcomes.compilations = diagnostics
  trace.outcomes.policy = policy
  if (useLocal) trace.outcomes.inferenceLimitSeconds = allowance
  trace.outcomes.budgetUsd = meter?.max ?? null
  try {
    trace.outcomes.ledger = meter.ledger()
  } catch {
    trace.outcomes.ledger = null
  }
  trace.outcomes.workers = meter?.concurrency ?? null
  try {
    trace.save()
  } finally {
    unlinkSync(lock)
  }
}
