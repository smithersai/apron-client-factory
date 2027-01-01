// Explain which inputs of each step key change for one product edit.
// Calls the project's own prompt and key code. Read only, no model calls.
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
const [repoArg, editedPath] = process.argv.slice(2)
const repo = resolve(repoArg)
const load = path => import(pathToFileURL(join(repo, path)))
const { loadProduct, specSliceFor } = await load("history/software-factory/prompts.mjs")
const { previewSteps } = await load("history/software-factory/engine.mjs")
const { readSeedManifest } = await load("history/software-factory/cache.mjs")
const { computeProviderId, FIXED_MODEL } = await load("factory/generate.mjs")
const { buildFactory } = await load("history/dist/ApronFactory.js")

const seedDir = join(repo, "factory/records")
const expectedSeedDigest = readFileSync(seedDir + ".sha256", "utf8").trim()
const { manifest } = readSeedManifest(seedDir)
const before = loadProduct(join(repo, "factory/product.json"))
const after = loadProduct(resolve(editedPath))
const plan = product => previewSteps({ product, seedDir, expectedSeedDigest, model: FIXED_MODEL, providerId: computeProviderId() })
const [a, b] = [await plan(before), await plan(after)]
const inputs = key => Object.fromEntries(manifest.entries[key].meta.inputs.map(i => [i.path, i.sha256]))
const rows = buildFactory(after.language).steps.map((step, i) => {
  const [was, now] = [inputs(a[i].stepKey), inputs(b[i].stepKey)]
  return {
    stepId: step.id,
    sameKey: a[i].stepKey === b[i].stepKey,
    before: a[i].stepKey, after: b[i].stepKey,
    briefSliceChanged: JSON.stringify(specSliceFor(before, step.id)) !== JSON.stringify(specSliceFor(after, step.id)),
    changedUpstream: Object.keys(now).filter(path => was[path] !== now[path]),
  }
})
console.log(JSON.stringify(rows))
