// Resealed, redirected and misfiled seed records. Offline. Changes happen in disposable copies.
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { ArtifactStore } from "@smthrs/artifacts"
import { Effect } from "effect"
import { buildFactory } from "../dist/ApronFactory.js"
import { entryDigestOf, exportSeedEntry, hydrateSeed, openStoreLayer, readSeedManifest, sha256, verifyCacheHit, verifySeedDir, verifySeedEntry } from "./cache.mjs"
import { buildStepPrompt, loadProduct } from "./prompts.mjs"

const SEED = resolve("factory/records"), zero = "0".repeat(64)
const { digest: pin, manifest } = readSeedManifest(SEED)
const record = (id, lang) => structuredClone(Object.values(manifest.entries).find(e => e.stepId === id && e.language === lang))
const spec = () => record("spec", "language-independent")
const contracts = (lang = "swift") => record("contracts", lang)
const blob = digest => readFileSync(join(SEED, "blobs", digest))
// Anyone can recompute this public digest. It must never be what makes a record trustworthy.
const reseal = entry => ({ ...entry, entryDigest: entryDigestOf(entry) })
const refile = (entry, stepKey) => ({ ...entry, stepKey, meta: { ...entry.meta, stepKey } })
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "apron-cache-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("resealing a record cannot detach its metadata from the signed receipt", () => {
  assert.equal(verifySeedEntry(reseal(contracts()), SEED).blobs.size, 1)
  const forgeries = [
    [e => e.action = e.meta.action = "Other", /action mismatch/],
    [e => e.model = e.meta.model = "other", /model mismatch/],
    [e => e.stepKey += "x", /stepKey mismatch/],
    [e => e.stepKey = e.meta.stepKey = "../x", /stepKey format/],
    [e => e.outputs[0].path = "src/integration.swift", /outputs differ/],
    [e => e.outputs[0].sha256 = spec().outputs[0].sha256, /outputs differ/],
    [e => e.recordedRunId += "-other", /evidence stream/],
    [e => e.tools = [...e.tools, "network"], /metadata: tools/],
    [e => e.meta.inputs = [], /receipt: inputs/],
    ...["provider", "language", "stepId"].map(key => [e => e[key] = "other", new RegExp("metadata: " + key)]),
    ...["promptSha256", "systemSha256", "taskSha256", "evidenceDigest", "receiptDigest", "recipeDigest", "outputsDigest"]
      .map(key => [e => e.meta[key] = zero, new RegExp(key)]),
    ...["recordedEventSeq", "createdAtMs"].flatMap(key => [-1, 0.5, "0", null].map(value => [e => e[key] = value, assert.AssertionError])),
  ]
  for (const [forge, reason] of forgeries) {
    const entry = contracts()
    forge(entry)
    assert.throws(() => verifySeedEntry(entry, SEED), /Tampered seed entry digest|stepKey format/)
    assert.throws(() => verifySeedEntry(reseal(entry), SEED), reason, String(forge))
  }
})

test("a seed directory rejects missing, redirected or misfiled records", t => {
  const root = scratch(t), name = contracts().outputs[0].sha256
  let copies = 0
  const damaged = change => {
    const dir = join(root, String(copies++))
    cpSync(SEED, dir, { recursive: true })
    change(dir)
    return dir
  }
  const rewrite = edit => dir => {
    const next = structuredClone(manifest)
    edit(next)
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(next))
  }
  // The link target holds the exact expected bytes. Only following the link is wrong.
  const redirect = file => dir => {
    renameSync(join(dir, file), join(dir, "elsewhere"))
    symlinkSync(join(dir, "elsewhere"), join(dir, file))
  }
  verifySeedDir(damaged(() => {}), pin)
  for (const [change, reason] of [
    [dir => unlinkSync(join(dir, "blobs", name)), /Missing seed blob/],
    [redirect("blobs/" + name), /regular output blob/],
    [redirect("manifest.json"), /regular seed manifest/],
    [dir => unlinkSync(join(dir, "manifest.json")), /Missing seed manifest/],
    [rewrite(m => m.entries[spec().stepKey] = contracts()), /key does not match/],
    [rewrite(m => m.factoryVersion += "-next"), assert.AssertionError],
  ]) assert.throws(() => verifySeedDir(damaged(change)), reason)
})

test("exports are order independent and a refused export changes nothing", t => {
  const root = scratch(t), a = spec(), b = contracts()
  const add = (dir, { entryDigest, ...entry }, bytes = blob(entry.outputs[0].sha256)) =>
    exportSeedEntry(join(root, dir), entry, new Map([[entry.outputs[0].path, bytes]]))
  const state = dir => readdirSync(join(root, dir), { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => f.name + " " + sha256(readFileSync(join(f.parentPath, f.name)))).sort()
  add("ab", a); add("ab", b)
  add("ba", b); add("ba", a)
  // records.sha256 pins the manifest bytes, so recording order must not change them.
  assert.deepEqual(state("ab"), state("ba"))
  const before = state("ab")
  assert.equal(before.length, 3, "One manifest, two blobs, no temporary files")
  add("ab", a)
  assert.throws(() => add("ab", contracts("rust"), Buffer.from("other")), /digest mismatch/)
  // This receipt verifies on its own. It still cannot replace different output under a used key.
  const usurper = refile(b, a.stepKey)
  verifySeedEntry(reseal(usurper), SEED)
  assert.throws(() => add("ab", usurper), /Conflicting seed record/)
  assert.deepEqual(state("ab"), before)

  add("partial", a)
  writeFileSync(join(root, "partial/blobs", b.outputs[0].sha256), "damaged")
  const damaged = state("partial")
  assert.throws(() => add("partial", b), /Existing seed blob corrupted/)
  assert.deepEqual(state("partial"), damaged)
})

test("a pinned seed that is absent fails instead of becoming an empty cache", async t => {
  const root = scratch(t), absent = join(root, "absent")
  const hydrate = (...args) => Effect.runPromise(hydrateSeed(...args).pipe(Effect.provide(openStoreLayer(join(root, "store")))))
  await assert.rejects(hydrate(null, pin), /No seed supplied/)
  await assert.rejects(hydrate(absent, pin), /manifest missing/)
  await assert.rejects(hydrate(SEED, zero), /digest mismatch/)
  for (const dir of [null, absent]) assert.equal((await hydrate(dir)).loaded, 0)
  const { recordedRunId: runId, recordedEventSeq: eventSeq, stepKey } = spec()
  assert.deepEqual((await hydrate(SEED, pin)).provenanceByKey.get(stepKey), { runId, eventSeq })
})

test("a cache hit is bound to this exact request, not just to a valid receipt", async () => {
  const step = buildFactory("swift").steps.find(s => s.id === "contracts"), swift = contracts()
  const upstreamFiles = spec().outputs.map(o => ({ ...o, content: blob(o.sha256).toString("utf8") }))
  const cached = ({ stepKey: keyDigest, outputs, evidence, meta }) => ({ keyDigest, meta, result: { outputs, evidence } })
  const request = {
    ...buildStepPrompt(loadProduct("factory/product.json"), step, upstreamFiles),
    stepKey: swift.stepKey, entry: cached(swift), step, upstreamFiles, providerIdentity: { model: swift.model },
  }
  const check = (changes = {}, get = blob) => Effect.runPromise(verifyCacheHit({ ...request, ...changes }).pipe(
    Effect.provideService(ArtifactStore.ArtifactStore, { get: digest => Effect.sync(() => get(digest)) })))
  assert.ok((await check()).files.get(step.path).equals(blob(swift.outputs[0].sha256)))
  const altered = edit => { const entry = cached(contracts()); edit(entry); return { entry } }
  for (const [changes, reason] of [
    // Genuine receipts, filed under the wrong key.
    [{ entry: cached(refile(spec(), swift.stepKey)) }, /action mismatch/],
    [{ entry: cached(refile(contracts("rust"), swift.stepKey)) }, /mismatch/],
    [{ entry: cached(spec()) }, /keyDigest mismatch/],
    [{ providerIdentity: { model: "other" } }, /model mismatch/],
    ...["prompt", "system", "task"].map(key => [{ [key]: request[key] + " " }, new RegExp(key + "Sha256 mismatch")]),
    [{ upstreamFiles: [{ ...upstreamFiles[0], sha256: zero }] }, /upstream inputs mismatch/],
    [{ upstreamFiles: [] }, /upstream inputs mismatch/],
    [{ step: { ...step, writes: [...step.writes, "src/extra.swift"] } }, /path boundary mismatch/],
    [altered(e => e.meta.outputsDigest = zero), /metadata seal mismatch/],
    [altered(e => e.result.outputs[0].sha256 = zero), /output list mismatch/],
    [altered(e => e.result = null), /Malformed cached entry/],
  ]) await assert.rejects(check(changes), reason)
  await assert.rejects(check({}, digest => Buffer.concat([blob(digest), Buffer.from("\n")])), /Tampered artifact blob/)
})
