import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { verifySeedDir } from "../history/software-factory/cache.mjs"
import { assertSeedIdentity, previewSteps } from "../history/software-factory/engine.mjs"
import { editProduct, loadProduct } from "../history/software-factory/prompts.mjs"
import { computeProviderId, FIXED_MODEL } from "./generate.mjs"

const product = loadProduct("factory/product.json")
const seedDir = resolve("factory/records")
const expectedSeedDigest = readFileSync(seedDir + ".sha256", "utf8").trim()
const seed = { seedDir, expectedSeedDigest, model: FIXED_MODEL, providerId: computeProviderId() }

for (const [workload, changes] of [["recorded", {}], ["edited", { workflowLabel: "Dispatch" }]]) {
  const options = { product: editProduct(product, changes), ...seed }
  function separate() {
    const summary = verifySeedDir(seedDir, expectedSeedDigest)
    assertSeedIdentity(summary.entries, seed)
    return previewSteps(options)
  }
  const combined = () => previewSteps({ ...options, verifyAll: true })
  const expected = await separate()
  assert.equal(expected.length, 7)
  const misses = expected.filter(step => step.status !== "reuse").map(step => [step.stepId, step.status])
  assert.deepEqual(misses, workload === "recorded" ? [] : [["workflow", "author"], ["integration", "pending"]])
  assert.deepEqual(await combined(), expected)

  const iterations = 3
  const samples = { separate: [], combined: [] }
  for (let round = -2; round < 9; round++) {
    for (const plan of round % 2 ? [separate, combined] : [combined, separate]) {
      const cpu = process.cpuUsage()
      const start = performance.now()
      const plans = []
      for (let i = 0; i < iterations; i++) plans.push(await plan())
      const wallMs = (performance.now() - start) / iterations
      const { user, system } = process.cpuUsage(cpu)
      for (const rows of plans) assert.deepEqual(rows, expected)
      if (round >= 0) samples[plan.name].push({ wallMs, cpuMs: (user + system) / 1000 / iterations })
    }
  }
  for (const [plan, results] of Object.entries(samples)) {
    const median = key => results.map(row => row[key]).sort((a, b) => a - b)[4]
    console.log(JSON.stringify({
      node: process.version, workload, plan, iterations, expectedSeedDigest,
      medianWallMs: median("wallMs"), medianCpuMs: median("cpuMs"), samples: results,
    }))
  }
}
