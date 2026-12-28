import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DEFAULT_PRESENTATION, editProduct, loadProduct, validateProduct } from "../history/software-factory/prompts.mjs"
import { canonicalJson } from "../history/software-factory/cache.mjs"
import { previewSteps } from "../history/software-factory/engine.mjs"
import { verifyPresentation } from "../history/software-factory/verify.mjs"
import { computeProviderId, FIXED_MODEL } from "./generate.mjs"
import { applyChoices, runInteractive, shellQuote } from "./choose.mjs"

const original = loadProduct("factory/product.json")
const plan = product => previewSteps({
  product, model: FIXED_MODEL, providerId: computeProviderId(),
  seedDir: resolve("factory/records"),
  expectedSeedDigest: readFileSync("factory/records.sha256", "utf8").trim(),
})

test("unsupported or contradictory choices fail before requesting an author", () => {
  for (const change of [
    p => p.appearance = { theme: "ocean" },
    p => p.features.search = { summary: "saved searches" },
    p => p.features.inbox.policy.excludeSelf = false,
    p => p.features.inbox.policy.excludeResolved = false,
    p => p.features.workflow.profile.trigger = "oops",
    p => p.presentation = { ...DEFAULT_PRESENTATION, accent: "sky" },
    p => p.presentation = { ...DEFAULT_PRESENTATION, privateOnLaunch: "false" },
    p => p.presentation = { ...DEFAULT_PRESENTATION, shortcut: "x" },
  ]) {
    const product = structuredClone(original)
    change(product)
    assert.throws(() => validateProduct(product))
  }
})

test("sorting JSON keys preserves pinned records while reordering requirements changes the spec", async () => {
  const sorted = JSON.parse(canonicalJson(original))
  const baseline = await plan(original)
  assert.ok(baseline.every(step => step.status === "reuse"))
  assert.deepEqual(await plan(sorted), baseline)

  sorted.features.contracts.requirements.reverse()
  const [spec, ...downstream] = await plan(sorted)
  assert.equal(spec.status, "author")
  assert.ok(downstream.every(step => step.status === "pending"))
})

test("real step keys stay reusable for host choices and defer downstream predictions for missing inputs", async () => {
  const baseline = await plan(original)
  assert.equal(baseline.length, 7)
  assert.ok(baseline.every(s => s.status === "reuse"))
  const presentation = { accent:"teal", reading:"large", slashSearch:true, privateOnLaunch:true }
  assert.deepEqual(await plan({...original,presentation}), baseline)
  for (const [edits, miss] of [
    [{language:"rust",prioritizeMentions:true}, "inbox"],
    [{workflowLabel:"Dispatch"}, "workflow"],
    [{inboxNote:"Sort by room title first"}, "inbox"],
  ]) {
    const impact = await plan(editProduct(original, edits))
    assert.deepEqual(impact.filter(s => s.status === "author").map(s => s.stepId), [miss])
    assert.deepEqual(impact.filter(s => s.status === "pending").map(s => s.stepId), ["integration"])
    assert.equal(impact.filter(s => s.status === "reuse").length, 5)
  }
})

test("the AppKit gate rejects missing restart evidence, wrong colors, sizes, hotkeys and privacy defaults", () => {
  const initial = {slashSearch:false,privateOnLaunch:false,accentRGB:[270,230,630],messageSize:15}
  const phases = {first:{presentation:initial},restart:{presentation:initial}}
  assert.equal(verifyPresentation(original, phases).ok, true)
  assert.throws(() => verifyPresentation(original, {first:phases.first}))
  for (const change of [{slashSearch:true},{privateOnLaunch:true},{accentRGB:[640,210,100]},{messageSize:18}]) {
    assert.throws(() => verifyPresentation(original,{...phases, restart:{presentation:{...initial,...change}}}))
  }
})

test("choose, save, branch, plan and reject invalid choices without clobbering a prior intent", t => {
  const dir = mkdtempSync(join(tmpdir(), "apron-choices-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const originalFile = join(dir, "one's build.json"), next = join(dir, "next.json")
  const cli = (file, ...args) => spawnSync(process.execPath, ["factory/" + file + ".mjs", ...args], {encoding:"utf8", timeout:20000})
  const choose = (...args) => cli("choose", ...args)
  const one = choose("--out",originalFile,"--language","rust","--launch","private","--accent","ember","--reading","large","--slash-search","on")
  assert.equal(one.status, 0, one.stderr)
  const base = loadProduct(originalFile)
  assert.equal(base.language, "rust")
  assert.deepEqual(base.presentation,{accent:"ember",reading:"large",privateOnLaunch:true,slashSearch:true})
  const another = choose("--product",originalFile,"--out",next,"--accent","teal","--inbox","mentions","--launch","visible")
  assert.equal(another.status, 0, another.stderr)
  const changed = loadProduct(next)
  assert.deepEqual(changed.presentation,{...base.presentation,accent:"teal",privateOnLaunch:false})
  assert.equal(changed.features.inbox.policy.prioritizeMentions,true)
  assert.equal(changed.language,"rust")
  const preview = cli("generate","--product",next,"--plan")
  assert.equal(preview.status,0,preview.stderr)
  assert.match(preview.stdout,/author\s+inbox/)
  assert.match(preview.stdout,/pending\s+integration/)
  for (const args of [["--out",originalFile],["--bad-choice"],["--reading","large","--reading","standard"],["--launch","false"],["--language"],["--workflow-triggers","room,rooms"],["--product",next,"--out",next],["--accent","teal\n"]]) {
    assert.notEqual(choose(...args).status,0)
  }
  for (const flag of ["--author","--preview","--build"]) assert.notEqual(cli("generate","--plan",flag).status,0)
  assert.equal(cli("cli","edit","--product",originalFile,"--accent","teal").status,1)
  assert.deepEqual(loadProduct(originalFile),base)
  assert.equal(readdirSync(dir).length,2)
})

const runChoose = (...args) => spawnSync(process.execPath, ["factory/choose.mjs", ...args], {encoding:"utf8", timeout:20000})
async function scriptedSession(answers) {
  const opts = { changes: {} }
  await runInteractive(original, opts, {
    question: async prompt => {
      assert.ok(answers.length, "Unexpected prompt: " + prompt)
      return answers.shift()
    },
    close() {},
  })
  assert.equal(answers.length, 0)
  return opts
}

test("choose runs when invoked directly and refuses to quote control characters", () => {
  const help = runChoose("--help")
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /Choose Your Own Adventure/)
  assert.equal(shellQuote("A_^"), "'A_^'")
  for (const code of [0, 31, 127, 159]) assert.throws(() => shellQuote("a" + String.fromCharCode(code)), /control characters/)
})

test("inbox rules accumulate across guided passes and in the save command", async () => {
  const rules = ["Sort by room title first", "Keep this note"]
  const pass = rule => ["workflow", "", "", "", rule]
  const opts = await scriptedSession([...pass(rules[0]), ...pass(rules[1]), "done", ""])
  const notes = applyChoices(original, opts.changes).features.inbox.policy.notes
  assert.deepEqual(notes, [...original.features.inbox.policy.notes, ...rules])
  const preview = runChoose("--inbox-note", rules[0], "--inbox-note", rules[1])
  assert.equal(preview.status, 0, preview.stderr)
  assert.ok(preview.stdout.includes("--inbox-note 'Sort by room title first' --inbox-note 'Keep this note'"))
})

test("Docs: Pressing Enter or choosing skip keeps the current inbox rules.", async () => {
  for (const answer of ["", "skip"]) {
    const opts = await scriptedSession(["workflow", "", "", "", answer, "done", ""])
    assert.deepEqual(opts.changes, {})
  }
})

test("Docs: Choosing an occupied file preserves the existing brief and lets you save elsewhere.", async t => {
  const dir = mkdtempSync(join(tmpdir(), "apron-session-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const taken = join(dir, "taken.json"), fresh = join(dir, "fresh.json")
  writeFileSync(taken, "keep")
  const opts = await scriptedSession(["core", "rust", "", "done", taken, fresh])
  assert.equal(opts.outPath, fresh)
  assert.equal(loadProduct(fresh).language, "rust")
  assert.equal(applyChoices(original, opts.changes).language, "rust")
  const early = runChoose("--interactive", "--out", taken)
  assert.notEqual(early.status, 0)
  assert.match(early.stderr, /Refusing to overwrite/)
  assert.equal(readFileSync(taken, "utf8"), "keep")
})

test("preview suggests a fresh path without changing an existing product", t => {
  const dir = mkdtempSync(join(tmpdir(), "apron-preview-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, ".vibe"))
  const existing = join(dir, ".vibe/product-rust.json")
  writeFileSync(existing, "keep")
  const result = spawnSync(process.execPath, [
    resolve("factory/choose.mjs"), "--product", resolve("factory/product.json"), "--language", "rust",
  ], {cwd:dir, encoding:"utf8", timeout:20000})
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes("--out .vibe/product-rust-2.json"))
  assert.equal(readFileSync(existing, "utf8"), "keep")
  assert.deepEqual(readdirSync(join(dir, ".vibe")), ["product-rust.json"])
})

test("editing a product leaves the input unchanged and returns an independent copy", () => {
  const product = structuredClone(original)
  const before = structuredClone(product)
  const edited = editProduct(product, { language: "rust", inboxNote: "Keep this note" })

  assert.deepEqual(product, before)
  assert.notEqual(edited, product)
  assert.notEqual(edited.features, product.features)
  assert.equal(edited.language, "rust")
  assert.deepEqual(edited.features.inbox.policy.notes, [...product.features.inbox.policy.notes, "Keep this note"])
})
