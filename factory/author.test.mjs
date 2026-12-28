// Follow the documented --author path through its real processes: chooser, generate.mjs, gemini.mjs, `agy`,
// the exported recording, then an offline replay of that recording. No model, network or native build is used.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sha256 } from "../history/software-factory/cache.mjs"
import { FIXED_MODEL } from "./generate.mjs"

const json = path => JSON.parse(readFileSync(path, "utf8"))
const fingerprint = dir => Object.fromEntries(readdirSync(dir, { recursive: true }).sort()
  .filter(name => statSync(join(dir, name)).isFile())
  .map(name => [name, sha256(readFileSync(join(dir, name)))]))
const pinned = () => ({ ...fingerprint("factory/records"), lock: readFileSync("factory/records.sha256", "utf8") })

// A scripted stand-in for the hosted CLI. It records what crossed the process boundary and answers per scenario.
const agent = `
import { appendFileSync, readFileSync, readdirSync } from "node:fs"
const home = process.env.HOME, step = process.env.APRON_STEP_ID, args = process.argv.slice(2)
const scenario = readFileSync(home + "/scenario", "utf8")
if (args[0] === "--version") {
  console.log(scenario === "old version" ? "1.5.31" : "1.5.32")
  process.exit()
}
const inputs = readdirSync("inputs", { recursive: true, withFileTypes: true })
  .filter(f => f.isFile()).map(f => f.name).sort()
appendFileSync(home + "/calls", JSON.stringify({ step, args, inputs, env: Object.keys(process.env) }) + "\\n")
if (scenario === "late failure" && step === "integration") process.exit(7)
const symbols = ["apron_event", "apron_free", "apron_triage"]
const source = step === "workflow"
  ? 'import Foundation\\n// authored workflow\\nfunc workflowProfile() -> String { "Dispatch" }'
  : "import Foundation\\n" + symbols.map(s => '@_cdecl("' + s + '") public func ' + s + "() {}").join("\\n")
const events = [{ init: { model: args[args.indexOf("--model") + 1] } }]
if (scenario === "tool use") events.push({ step_update: { step_type: "tool" } })
events.push({ result: { status: "SUCCESS", num_turns: 1, response: "\`\`\`swift\\n" + source + "\\n\`\`\`", usage: { total_tokens: 11 } } })
console.log(events.map(e => JSON.stringify(e)).join("\\n"))
`

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "apron-author-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const at = (...parts) => join(root, ...parts)
  for (const dir of ["bin", "tmp"]) mkdirSync(at(dir))
  writeFileSync(at("agent.mjs"), agent)
  // The ONLY command on PATH, so an installed agy can never be reached.
  writeFileSync(at("bin", "agy"), `#!/bin/sh\nexec '${process.execPath}' "$HOME/agent.mjs" "$@"\n`, { mode: 0o700 })
  const scenario = name => writeFileSync(at("scenario"), name)
  scenario("healthy")
  const cli = (file, ...args) => spawnSync(process.execPath, ["factory/" + file + ".mjs", ...args], {
    encoding: "utf8", timeout: 60000,
    env: { PATH: at("bin"), HOME: root, TMPDIR: at("tmp"), PRIVATE_CANARY: "must stay local" },
  })
  const calls = () => existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").trim().split("\n").map(x => JSON.parse(x)) : []
  const brief = at("brief.json")
  const chosen = cli("choose", "--workflow-label", "Dispatch", "--out", brief)
  assert.equal(chosen.status, 0, chosen.stderr)
  const generate = (out, ...args) => cli("generate", "--product", brief, "--out", at(out), ...args)
  return { at, brief, calls, cli, generate, scenario }
}

test("an offline miss is authored once, exported beside the pinned records and replayed without the agent", t => {
  const { at, brief, calls, cli, generate } = setup(t)
  const before = pinned()

  const offline = generate("offline")
  assert.equal(offline.status, 1)
  assert.match(offline.stderr, /Inference is prohibited[\s\S]*Missed step\(s\): workflow \(src\/workflow\.swift\)/)
  assert.equal(json(at("offline", "run-report.json")).failed, true)
  assert.equal(existsSync(at("offline", "workspace", "src", "workflow.swift")), false)
  assert.deepEqual(calls(), [], "Offline replay must never start the agent")

  const authored = generate("authored", "--author")
  assert.equal(authored.status, 0, authored.stderr)
  assert.match(authored.stdout, /5 hit\(s\), 2 miss\(es\)/)
  assert.match(authored.stdout, /Build status:\s+skipped/)
  const report = json(at("authored", "run-report.json"))
  assert.deepEqual(report.steps.filter(s => s.cache === "miss").map(s => [s.stepId, s.tokens]), [["workflow", 11], ["integration", 11]])
  assert.match(readFileSync(at("authored", "workspace", "src", "workflow.swift"), "utf8"), /^import Foundation\n\/\/ authored workflow\n.*\n$/)

  // Only the two changed steps reach the agent, each with its declared inputs and no unrelated environment.
  const seen = calls()
  assert.deepEqual(seen.map(c => [c.step, c.inputs]), [
    ["workflow", ["architecture.md", "contracts.swift"]],
    ["integration", ["architecture.md", "composer.swift", "contracts.swift", "inbox.swift", "reducer.swift", "workflow.swift"]],
  ])
  for (const { args, env } of seen) {
    assert.ok(args.includes("--sandbox"))
    assert.equal(args[args.indexOf("--model") + 1], FIXED_MODEL)
    assert.equal(env.includes("PRIVATE_CANARY"), false)
  }
  assert.match(seen[0].args.at(-1), /Dispatch/)
  assert.match(seen[1].args.at(-1), /\/\/ authored workflow/)
  assert.deepEqual(readdirSync(at("tmp")).filter(name => name.startsWith("apron-input-only-")), [])

  // The new recording keeps every pinned record and adds exactly the two authored steps.
  const records = at("authored", "records")
  const digest = readFileSync(records + ".sha256", "utf8").trim()
  assert.equal(digest, sha256(readFileSync(join(records, "manifest.json"))))
  const { entries } = json(join(records, "manifest.json"))
  const original = json("factory/records/manifest.json").entries
  const added = Object.keys(entries).filter(key => !(key in original))
  assert.deepEqual(added.sort(), report.steps.filter(s => s.cache === "miss").map(s => s.stepKey).sort())
  for (const key of Object.keys(original)) assert.deepEqual(entries[key], original[key])
  assert.deepEqual(pinned(), before)

  const replay = (out, product) => cli("cli", "replay", "--product", product, "--seed", records, "--expect-seed-digest", digest, "--out", at(out))
  const edited = replay("replayed", brief)
  assert.equal(edited.status, 0, edited.stderr)
  assert.equal(JSON.parse(edited.stdout).hits, 7)
  assert.deepEqual(fingerprint(at("replayed", "workspace")), fingerprint(at("authored", "workspace")))
  const baseline = replay("baseline", "factory/product.json")
  assert.equal(baseline.status, 0, baseline.stderr)

  // Changing authored bytes after export stops the replay. Restoring them recovers it.
  const blob = join(records, "blobs", report.files["src/workflow.swift"])
  const bytes = readFileSync(blob)
  writeFileSync(blob, bytes.toString().replace("Dispatch", "Tampered"))
  const tampered = replay("tampered", brief)
  assert.equal(tampered.status, 1)
  assert.match(tampered.stderr, /Tampered seed blob/)
  assert.equal(existsSync(at("tampered", "workspace", "src")), false)
  writeFileSync(blob, bytes)
  assert.equal(replay("restored", brief).status, 0)
  assert.equal(calls().length, 2, "Replays must never start the agent")
})

test("failed authoring publishes no lockfile, leaves pinned records alone and recovers in a new directory", t => {
  const { at, calls, generate, scenario } = setup(t)
  const before = pinned()
  for (const [name, steps, completed] of [
    ["old version", [], false],
    ["tool use", ["workflow"], false],
    ["late failure", ["workflow", "integration"], true],
  ]) {
    scenario(name)
    const started = calls().length
    const result = generate(name, "--author")
    assert.equal(result.status, 1, name)
    assert.match(result.stderr, /CLI provider failed for src\//, name)
    assert.deepEqual(calls().slice(started).map(c => c.step), steps, name)
    const report = json(at(name, "run-report.json"))
    assert.equal(report.failed, true, name)
    assert.equal(report.completedSteps.some(s => s.stepId === "workflow"), completed, name)
    assert.equal(existsSync(at(name, "workspace", "src", "integration.swift")), false, name)
    assert.equal(existsSync(at(name, "records.sha256")), false, name)
    assert.deepEqual(readdirSync(at("tmp")).filter(entry => entry.startsWith("apron-input-only-")), [], name)
    assert.deepEqual(pinned(), before, name)
  }

  // A failed directory stays as evidence. Retrying there is refused before the agent starts.
  scenario("healthy")
  const evidence = fingerprint(at("late failure"))
  const started = calls().length
  const reused = generate("late failure", "--author")
  assert.equal(reused.status, 1)
  assert.match(reused.stderr, /must be a new directory/)
  assert.equal(calls().length, started)
  assert.deepEqual(fingerprint(at("late failure")), evidence)

  const recovered = generate("recovered", "--author")
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.equal(json(at("recovered", "run-report.json")).misses, 2)
  assert.equal(existsSync(at("recovered", "records.sha256")), true)
  assert.deepEqual(pinned(), before)
})
