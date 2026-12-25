// Bounded, offline property tests for the editable brief, its step keys and the printed save command.
//   FACTORY_PROPERTY_SEED=7 FACTORY_PROPERTY_SCALE=10 node --test history/factory.properties.test.mjs
// A failure prints its shrunk input and a replay command. Keep that input in the property's examples.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema } from "effect"
import * as Digest from "effect/crypto/Digest"
import { applyChoices } from "../factory/choose.mjs"
import { computeProviderId, FIXED_MODEL } from "../factory/generate.mjs"
import { buildFactory } from "./dist/ApronFactory.js"
import { computeStepKey, sha256 } from "./software-factory/cache.mjs"
import { previewSteps } from "./software-factory/engine.mjs"
import { buildStepPrompt, DEFAULT_PRESENTATION, loadProduct } from "./software-factory/prompts.mjs"

const { FACTORY_PROPERTY_SEED: seed = 20261218, FACTORY_PROPERTY_SCALE: scale = 1, FACTORY_PROPERTY_REPLAY: replay } = process.env
function property(name, executions, arbitrary, check, examples) {
  test(name, { timeout: 30000 * scale }, async () => {
    if (!replay) for (const example of examples) await check(example)
    const report = await Effect.runPromise(Fuzz.run(arbitrary,
      value => Effect.promise(async () => { await check(value); return true }),
      { seed: Number(seed), executions: executions * scale, maxFindings: 1, ...(replay ? { replay } : {}) }))
    // A replayed input that no longer fails does not match its recorded failure.
    if (replay && report._tag === "ReplayMismatch") return
    const [found] = report.findings ?? report.flaky ?? []
    assert.equal(report._tag, "Passed", found && "shrunk input " + JSON.stringify(found.input) + "\n" +
      found.failure.defect?.message + "\nFACTORY_PROPERTY_REPLAY='" + found.replay +
      "' node --test --test-name-pattern='" + name + "' history/factory.properties.test.mjs")
  })
}
const pick = values => Arbitrary.map(Arbitrary.schema(Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: values.length - 1 }))), i => values[i])
const list = (item, max) => Arbitrary.map(Arbitrary.array(item), rows => rows.slice(0, max))
const original = loadProduct("factory/product.json")
const steps = ["spec", "contracts", "reducer", "inbox", "composer", "workflow", "integration"]

// Who reads each editable field? Stated from the product contract, not derived from specSliceFor.
const prose = (id, ...others) => [[...others, id], p => { p.features[id].summary += " Revised." },
  p => { p.features[id].requirements.push("Keep prior behavior.") }]
const editable = {
  name: [steps, p => { p.product = "Harbor" }],
  language: [steps.slice(1), p => { p.language = "rust" }],
  presentation: [[], p => { p.presentation = { ...DEFAULT_PRESENTATION, accent: "ember" } }],
  contracts: prose("contracts", "spec"), reducer: prose("reducer"), inbox: prose("inbox"),
  composer: prose("composer"), workflow: prose("workflow"), integration: prose("integration"),
  mentions: [["inbox"], p => { p.features.inbox.policy.prioritizeMentions = true }],
  // These join to the same prompt text but are different policies.
  notes: [["inbox"], p => { p.features.inbox.policy.notes = ["By room; by title"] },
    p => { p.features.inbox.policy.notes = ["By room", "by title"] }],
  triggers: [["workflow"], p => { p.features.workflow.profile.triggers.reverse() }],
}
const names = Object.keys(editable)
// Variant 0 is the published brief.
const edits = list(pick(names.flatMap(name => editable[name].map((_, variant) => [name, variant]))), 4)
function brief(state) {
  const product = structuredClone(original)
  for (const [name, variant] of Object.entries(state)) if (variant) editable[name][variant](product)
  return product
}
async function keysOf(product) {
  const keys = {}
  for (const step of buildFactory(product.language).steps) {
    const files = step.reads.map(path => ({ path, content: "upstream", sha256: sha256(path) }))
    const key = upstreamFiles => Effect.runPromise(computeStepKey({ step, product, upstreamFiles,
      providerIdentity: { provider: "property", model: "none" }, ...buildStepPrompt(product, step, files),
    }).pipe(Effect.provide(Digest.layerWebCrypto)))
    keys[step.id] = await key(files)
    assert.equal(await key(files.toReversed()), keys[step.id], "Listing order moved " + step.id)
  }
  return keys
}
property("an edit changes exactly the step keys that read it", 80, Arbitrary.all([edits, edits]), async ([before, after]) => {
  const from = Object.fromEntries(before), to = { ...from, ...Object.fromEntries(after) }
  const moved = names.filter(name => (from[name] ?? 0) !== (to[name] ?? 0))
  const a = await keysOf(brief(from)), b = await keysOf(brief(to))
  assert.deepEqual(steps.filter(id => a[id] !== b[id]), steps.filter(id => moved.some(name => editable[name][0].includes(id))))
}, [[[["notes", 1]], [["notes", 2]]], [[], [["presentation", 1]]]])

const records = { model: FIXED_MODEL, providerId: computeProviderId(), seedDir: resolve("factory/records"),
  expectedSeedDigest: readFileSync("factory/records.sha256", "utf8").trim() }
property("a plan reuses pinned steps, authors first misses and defers dependents", 40, edits, async changes => {
  const state = Object.fromEntries(changes), status = {}
  // The records hold the published brief in both languages, plus mentions first in Swift.
  const pinned = id => names.every(name => !state[name] || name === "language" ||
    !editable[name][0].includes(id) || (name === "mentions" && !state.language))
  for (const id of steps) {
    const needs = id === "integration" ? steps.slice(0, 6) : steps.slice(0, Math.min(2, steps.indexOf(id)))
    status[id] = needs.some(need => status[need] !== "reuse") ? "pending" : pinned(id) ? "reuse" : "author"
  }
  const plan = await previewSteps({ ...records, product: brief(state) })
  assert.deepEqual(Object.fromEntries(plan.map(s => [s.stepId, s.status])), status)
}, [[], [["mentions", 1]], [["mentions", 1], ["language", 1]]])

// Each choice: its flag, then where an independent model writes the value.
const ui = key => (p, v) => { p.presentation = { ...DEFAULT_PRESENTATION, ...p.presentation, [key]: v } }
const options = {
  language: [v => ["--language", v], (p, v) => { p.language = v }, "swift", "rust"],
  prioritizeMentions: [v => ["--inbox", v ? "mentions" : "chronological"], (p, v) => { p.features.inbox.policy.prioritizeMentions = v }, true, false],
  accent: [v => ["--accent", v], ui("accent"), "teal", "indigo"], reading: [v => ["--reading", v], ui("reading"), "large", "standard"],
  privateOnLaunch: [v => ["--launch", v ? "private" : "visible"], ui("privateOnLaunch"), true, false],
  slashSearch: [v => ["--slash-search", v ? "on" : "off"], ui("slashSearch"), true, false],
  workflowDraft: [v => ["--workflow-draft", v], (p, v) => { p.features.workflow.profile.draft = v }, "I'll take a look, thanks."],
  inboxNote: [v => ["--inbox-note=" + v], (p, v) => { p.features.inbox.policy.notes.push(v.trim()) }],
}
const marks = ["a", " ", "'", '"', "$HOME", "`", "\\", "!", "*", "~", "#", ";", "&", "|", "(", "<", "\u00e9", "-"]
const note = Arbitrary.map(list(pick(marks), 10), tail => [["inboxNote", "n" + tail.join("")]])
const choices = Arbitrary.map(Arbitrary.all([list(pick(Object.entries(options).flatMap(([key, [, , ...values]]) =>
  values.map(value => [key, value]))), 6), pick([false, true]), note]), ([rows, noted, extra]) => Object.fromEntries(noted ? [...rows, ...extra] : rows))
function chosen(base, changes) {
  const next = structuredClone(base)
  for (const [key, value] of Object.entries(changes)) options[key][1](next, value)
  return next
}
property("choices apply in any order and touch nothing else", 250, Arbitrary.all([choices, choices]), ([first, second]) => {
  const base = applyChoices(original, first), before = structuredClone(base), expected = chosen(base, second)
  assert.deepEqual(base, chosen(original, first))
  assert.deepEqual(applyChoices(base, second), expected)
  assert.deepEqual(Object.entries(second).reverse().reduce((p, [key, value]) => applyChoices(p, { [key]: value }), base), expected)
  assert.deepEqual(base, before, "Changed its input")
}, [[{ slashSearch: true }, { slashSearch: false }]])

// Preview in a disposable directory, then run the exact printed command through a real shell.
function savePreview(changes) {
  const cwd = mkdtempSync(join(tmpdir(), "apron-property-"))
  try {
    for (const dir of ["factory", "history"]) symlinkSync(resolve(dir), join(cwd, dir))
    const run = { cwd, encoding: "utf8", timeout: 20000, env: { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH } }
    const args = Object.entries(changes).flatMap(([key, value]) => options[key][0](value))
    const preview = spawnSync(process.execPath, ["factory/choose.mjs", "--product=factory/product.json", ...args], run)
    assert.equal(preview.status, 0, preview.stderr)
    const command = preview.stdout.split("Save this branch\n")[1]?.split("\n")[0]
    if (!args.length) return assert.equal(command, undefined)
    const saved = spawnSync("/bin/sh", ["-c", command], run), product = chosen(original, changes)
    assert.equal(saved.status, 0, command + "\n" + saved.stderr)
    assert.deepEqual(loadProduct(join(cwd, ".vibe/product-" + product.language + ".json")), product)
  } finally { rmSync(cwd, { recursive: true, force: true }) }
}
property("the printed save command reproduces the preview", 12, choices, savePreview,
  [{}, { inboxNote: "it's $HOME `x`" }, { language: "rust", slashSearch: false }])
// Known defect: the preview accepts --inbox-note=-x, then prints --inbox-note -x, which parseArgs rejects.
test("the printed save command keeps a note that starts with a dash",
  { todo: "print --inbox-note=VALUE in factory/choose.mjs" }, () => savePreview({ inboxNote: "-x" }))
