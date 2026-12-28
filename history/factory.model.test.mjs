// Exhaustive finite-state checks of the factory planner, tied to the production code.
// Model    A hand-written step graph. State: the sealed records present. Transition: author a ready step.
// Checked  Every authoring order, all 2^7 record sets for three pinned products, and every single
//          choice from each of the 1536 products reachable through AXES.
// Linked   previewSteps, applyChoices, buildStepPrompt and computeStepKey are the real ones.
// Assumed  Authors return the same bytes for the same step key. SHA-256 does not collide.
// Bounds   Two values per text choice, one inbox note, no builds. Not a general proof.
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import * as Digest from "effect/crypto/Digest"
import { applyChoices } from "../factory/choose.mjs"
import { computeProviderId, FIXED_MODEL } from "../factory/generate.mjs"
import { buildFactory } from "./dist/ApronFactory.js"
import { computeStepKey, sha256 } from "./software-factory/cache.mjs"
import { previewSteps } from "./software-factory/engine.mjs"
import { buildStepPrompt, loadProduct, presentationFor } from "./software-factory/prompts.mjs"

const shared = ["spec", "contracts"], features = ["reducer", "inbox", "composer", "workflow"]
const READS = { spec: [], contracts: ["spec"], ...Object.fromEntries(features.map(f => [f, shared])),
  integration: [...shared, ...features] }
const STEPS = Object.keys(READS), FULL = 2 ** STEPS.length - 1
const bit = step => 1 << STEPS.indexOf(step)
const has = (state, step) => (state & bit(step)) !== 0
const pathOf = (step, lang) => step === "spec" ? "spec/architecture.md" : `src/${step}.${lang === "swift" ? "swift" : "rs"}`

// A record counts only when everything it was derived from counts too.
const usable = (state, step, reads = READS) => has(state, step) && reads[step].every(d => usable(state, d, reads))
const waitingFor = (state, step, reads = READS) => reads[step].filter(d => !usable(state, d, reads))
const statusOf = (state, step) => waitingFor(state, step).length ? "pending" : has(state, step) ? "reuse" : "author"

// Breadth first from an empty store, so any counterexample is a shortest one.
function explore(canAuthor) {
  const traces = new Map([[0, []]]), orders = new Map([[0, 1]])
  for (const [state, trace] of traces) {
    const orphan = STEPS.find(s => has(state, s) && READS[s].some(d => !has(state, d)))
    if (orphan) return { violation: "orphan " + orphan, trace }
    const next = STEPS.filter(s => !has(state, s) && canAuthor(state, s))
    if (!next.length && state !== FULL) return { violation: "stuck", trace }
    for (const step of next) {
      const to = state | bit(step)
      orders.set(to, (orders.get(to) ?? 0) + orders.get(state))
      if (!traces.has(to)) traces.set(to, [...trace, step])
    }
  }
  return { violation: null, states: traces.size, orders: orders.get(FULL) }
}

const scratch = mkdtempSync(join(tmpdir(), "apron-model-"))
after(() => rmSync(scratch, { recursive: true, force: true }))
const local = path => fileURLToPath(new URL("../factory/" + path, import.meta.url))
const pinned = JSON.parse(readFileSync(local("records/manifest.json"), "utf8"))
const original = loadProduct(local("product.json"))

// Plan against a seed directory holding only the chosen genuine records.
let seeds = 0
function planWith(product, keys) {
  const seedDir = join(scratch, "seed-" + seeds++)
  mkdirSync(seedDir)
  symlinkSync(local("records/blobs"), join(seedDir, "blobs"), "dir")
  const raw = JSON.stringify({ ...pinned, entries: Object.fromEntries(keys.map(k => [k, pinned.entries[k]])) })
  writeFileSync(join(seedDir, "manifest.json"), raw)
  return previewSteps({ product, model: FIXED_MODEL, providerId: computeProviderId(), seedDir, expectedSeedDigest: sha256(raw) })
}

test("model: every authoring order is dependency-safe, never sticks and ends complete", () => {
  const ready = reads => (state, step) => !waitingFor(state, step, reads).length
  assert.deepEqual(explore(ready(READS)), { violation: null, states: 19, orders: 24 })
  // Invalid transition: integration stops waiting for the inbox. The checker must return the trace.
  const skipsInbox = { ...READS, integration: READS.integration.filter(d => d !== "inbox") }
  assert.deepEqual(explore(ready(skipsInbox)), { violation: "orphan integration",
    trace: ["spec", "contracts", "reducer", "composer", "workflow", "integration"] })
})

test("conformance: the planner matches the model on every record set, whatever else is stored", async () => {
  const all = Object.keys(pinned.entries)
  for (const edits of [{}, { language: "rust" }, { prioritizeMentions: true }]) {
    const product = applyChoices(original, edits), full = await planWith(product, all)
    assert.deepEqual(full.map(s => [s.stepId, s.status]), STEPS.map(s => [s, "reuse"]))
    const keys = full.map(s => s.stepKey), foreign = all.filter(k => !keys.includes(k))
    assert.equal(foreign.length, 8)
    for (let state = 0; state <= FULL; state++) {
      // An author step must name the very key whose record later turns it into reuse.
      const expected = STEPS.map((stepId, i) => statusOf(state, stepId) === "pending"
        ? { stepId, status: "pending", waiting: waitingFor(state, stepId).map(d => pathOf(d, product.language)) }
        : { stepId, status: statusOf(state, stepId), stepKey: keys[i] })
      const present = keys.filter((_, i) => has(state, STEPS[i]))
      for (const extra of [[], foreign]) assert.deepEqual(await planWith(product, [...present, ...extra]), expected,
        `${JSON.stringify(edits)} state ${state}, ${extra.length} foreign records`)
    }
  }
})

// Each choice: its values, then every step it may invalidate.
const inbox = ["inbox", "integration"], workflow = ["workflow", "integration"]
const AXES = {
  language: [["swift", "rust"], STEPS.slice(1)],
  prioritizeMentions: [[false, true], inbox],
  inboxNote: [[undefined, "Sort by room title first"], inbox],
  workflowLabel: [["On Call", "Dispatch"], workflow],
  workflowTriggers: [[["incident", "outage"], ["deploy", "rollback"]], workflow],
  workflowDraft: [[original.features.workflow.profile.draft, "Thanks, I will take a look at this today."], workflow],
  accent: [["indigo", "teal", "ember"], []], reading: [["standard", "large"], []],
  privateOnLaunch: [[false, true], []], slashSearch: [[false, true], []],
}
const plans = { swift: buildFactory("swift").steps, rust: buildFactory("rust").steps }
async function keysFor(product) {
  const outputs = new Map(), keys = []
  for (const step of plans[product.language]) {
    const upstreamFiles = step.reads.map(path => outputs.get(path))
    const key = await Effect.runPromise(computeStepKey({ step, product, upstreamFiles,
      providerIdentity: { provider: "model", model: "none" }, ...buildStepPrompt(product, step, upstreamFiles),
    }).pipe(Effect.provide(Digest.layerWebCrypto)))
    outputs.set(step.path, { path: step.path, content: key, sha256: sha256(key) })
    keys.push(key)
  }
  return keys
}

test("conformance: each choice sets only itself and invalidates exactly its own steps", async () => {
  const names = Object.keys(AXES), start = names.map(() => 0)
  const settle = product => ({ ...product, presentation: { ...presentationFor(product) } })
  const seen = new Map([[start.join(), { at: start, product: original, keys: await keysFor(original) }]])
  let edges = 0
  for (const { at, product, keys } of seen.values()) for (const [i, name] of names.entries())
    for (const [value, choice] of AXES[name][0].entries()) {
      // Notes append instead of replacing, so the bounded model adds its note once.
      if (name === "inboxNote" && (!value || at[i])) continue
      const to = at.with(i, value), next = applyChoices(product, { [name]: choice }), ui = presentationFor(next)
      if (name in ui) assert.equal(ui[name], choice)
      if (!seen.has(to.join())) seen.set(to.join(), { at: to, product: next, keys: await keysFor(next) })
      const target = seen.get(to.join()), label = `${name}=${choice} from ${at}`
      assert.deepEqual(settle(next), settle(target.product), label + " touched another choice")
      const changed = STEPS.filter((_, s) => keys[s] !== target.keys[s])
      assert.deepEqual(changed, at[i] === value ? [] : AXES[name][1], label)
      edges++
    }
  assert.deepEqual([seen.size, edges], [1536, 1536 * 19 + 768])
  // Combined choices must not cancel out: one key per distinct relevant setting.
  const distinct = STEPS.map((_, s) => new Set([...seen.values()].map(row => row.keys[s])).size)
  assert.deepEqual(distinct, [1, 2, 2, 8, 2, 16, 64])
})
