import assert from "node:assert/strict"
import fs, { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { previewSteps } from "../history/software-factory/engine.mjs"
import { editProduct, loadProduct } from "../history/software-factory/prompts.mjs"
import { computeProviderId, FIXED_MODEL, main } from "./generate.mjs"

const seedDir = resolve("factory/records")
const product = loadProduct("factory/product.json")
const options = {
  product, seedDir, expectedSeedDigest: readFileSync(seedDir + ".sha256", "utf8").trim(),
  providerId: computeProviderId(), model: FIXED_MODEL, verifyAll: true,
}
const manifest = join(seedDir, "manifest.json")
const entries = Object.values(JSON.parse(readFileSync(manifest, "utf8")).entries)

test("the CLI plan checks the manifest once and one output per record", async t => {
  const read = t.mock.method(fs, "readFileSync")
  const mask = process.umask()
  syncBuiltinESMExports()
  try {
    const { steps } = await main(["--plan"])
    assert.equal(steps.length, 7)
    assert(steps.every(step => step.status === "reuse"))
    const files = read.mock.calls.map(call => call.arguments[0])
    assert.equal(files.filter(path => path === manifest).length, 1)
    const expected = entries.map(entry => join(seedDir, "blobs", entry.outputs[0].sha256))
    assert.deepEqual(files.filter(path => expected.includes(path)).sort(), expected.sort())
  } finally {
    process.umask(mask)
    read.mock.restore()
    syncBuiltinESMExports()
  }
})

test("verification preserves reusable, missing and pending steps", async () => {
  for (const changes of [{}, { language: "rust" }, { workflowLabel: "Dispatch" }]) {
    const args = { ...options, product: editProduct(product, changes) }
    assert.deepEqual(await previewSteps(args), await previewSteps({ ...args, verifyAll: false }))
  }
})

test("the Swift plan rejects a missing Rust record and mismatched pins", async t => {
  const copy = mkdtempSync(join(tmpdir(), "apron-records-"))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  cpSync(seedDir, copy, { recursive: true })
  const unused = entries.find(entry => entry.language === "rust")
  rmSync(join(copy, "blobs", unused.outputs[0].sha256))
  await assert.rejects(previewSteps({ ...options, seedDir: copy }), /Missing seed blob/)
  await assert.rejects(previewSteps({ ...options, model: "other" }), /model mismatch/)
  await assert.rejects(previewSteps({ ...options, providerId: "other" }), /providerId mismatch/)
  await assert.rejects(previewSteps({ ...options, expectedSeedDigest: "0".repeat(64) }), /Untrusted records/)
})
