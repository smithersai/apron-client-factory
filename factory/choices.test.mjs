import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DEFAULT_PRESENTATION, editProduct, loadProduct, validateProduct } from "../history/software-factory/prompts.mjs"
import { previewSteps } from "../history/software-factory/engine.mjs"
import { verifyPresentation } from "../history/software-factory/verify.mjs"
import { computeProviderId, FIXED_MODEL } from "./generate.mjs"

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
