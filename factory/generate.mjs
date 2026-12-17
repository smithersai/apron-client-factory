#!/usr/bin/env node
// Main public entry point for the Apron Software Factory.
// Default mode is strict offline replay (zero inference) against the SHA-256-locked seed in factory/records.
// --author explicitly allows bounded selective generation on cache misses using the configured local agy 1.5.32
// subscription via factory/gemini.mjs without mutating factory/records.
// --build is permitted ONLY for verified pinned offline replays, never newly authored code.
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildNativeClient } from "../history/software-factory/build.mjs"
import {
  exportSeedEntry,
  readSeedManifest,
  sha256,
  verifySeedDir,
  verifySeedEntry,
} from "../history/software-factory/cache.mjs"
import { runFactory, previewSteps } from "../history/software-factory/engine.mjs"
import { loadProduct, presentationFor } from "../history/software-factory/prompts.mjs"
import { verifyBuiltClient } from "../history/software-factory/verify.mjs"

export const FIXED_MODEL = "gemini-4-hydrogen-xhigh"
const MAX_STEPS = 7
const MAX_PRODUCT_BYTES = 1024 * 1024

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const DEFAULT_PRODUCT = join(ROOT, "factory/product.json")
const SEED_DIR = join(ROOT, "factory/records")
const SEED_LOCK = join(ROOT, "factory/records.sha256")
const GEMINI_SCRIPT = resolve(ROOT, "factory/gemini.mjs")

function usage() {
  console.log(`Apron Software Factory

Usage:
  node factory/generate.mjs [--product <file>] [--out <NEW_DIR>] [--author] [--build [--preview]]

Options:
  --product <file>  Product intent JSON (default: factory/product.json)
  --out <NEW_DIR>   New output directory (default: fresh .vibe/runs directory)
  --author          Allow bounded selective generation on cache misses via local agy 1.5.32
  --build           Compile and verify in-process (verified pinned offline replays only)
  --plan            Show reuse, missing records and pending dependencies without writing any files
  --preview         With --build, render local AppKit screenshots using fictional messages
  --help            Show this help message
`)
}

export function parseArgs(argv) {
  const opts = {
    product: null,
    out: null,
    author: false,
    build: false,
    preview: false,
    plan: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === "--help" || token === "-h") {
      if (opts.help) throw Error("Duplicate flag: " + token)
      opts.help = true
    } else if (token === "--author") {
      if (opts.author) throw Error("Duplicate flag: --author")
      opts.author = true
    } else if (token === "--plan") {
      if (opts.plan) throw Error("Duplicate flag: --plan")
      opts.plan = true
    } else if (token === "--preview") {
      if (opts.preview) throw Error("Duplicate flag: --preview")
      opts.preview = true
    } else if (token === "--build") {
      if (opts.build) throw Error("Duplicate flag: --build")
      opts.build = true
    } else if (token === "--product") {
      if (opts.product !== null) throw Error("Duplicate flag: --product")
      const value = argv[++i]
      if (value === undefined || value === "" || value.startsWith("-")) {
        throw Error("--product requires a file path")
      }
      opts.product = value
    } else if (token === "--out") {
      if (opts.out !== null) throw Error("Duplicate flag: --out")
      const value = argv[++i]
      if (value === undefined || value === "" || value.startsWith("-")) {
        throw Error("--out requires a new directory path")
      }
      opts.out = value
    } else {
      throw Error("Unsupported argument: " + token)
    }
  }
  return opts
}

function assertSafePathInput(raw, label) {
  if (typeof raw !== "string" || raw.length === 0 || raw.includes("\0")) {
    throw Error(`Invalid ${label} path`)
  }
}

function isWithinOrEqual(parent, child) {
  const rel = relative(parent, child)
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel))
}

function pathsOverlap(a, b) {
  return isWithinOrEqual(a, b) || isWithinOrEqual(b, a)
}

function resolveWithExistingRealpath(targetPath) {
  const parts = []
  let cur = resolve(targetPath)
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) break
    parts.unshift(basename(cur))
    cur = parent
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur
  return join(base, ...parts)
}

function assertNewOutDir(outDir) {
  let exists = true
  try {
    lstatSync(outDir)
  } catch (err) {
    if (err && err.code === "ENOENT") {
      exists = false
    } else {
      throw err
    }
  }
  if (exists) {
    throw Error("--out must be a new directory that does not already exist: " + outDir)
  }
  const realOut = resolveWithExistingRealpath(outDir)
  const protectedPaths = [SEED_DIR, SEED_LOCK, GEMINI_SCRIPT]
  for (const target of protectedPaths) {
    if (pathsOverlap(outDir, target)) {
      throw Error("--out must not overlap factory path: " + target)
    }
    if (existsSync(target) && pathsOverlap(realOut, realpathSync(target))) {
      throw Error("--out must not resolve into factory path: " + target)
    }
  }
}

function loadTrustedProduct(productPath) {
  assert.ok(existsSync(productPath), "Product file does not exist: " + productPath)
  const st = statSync(productPath)
  assert.ok(st.isFile(), "Product path must be a regular file: " + productPath)
  assert.ok(st.size > 0 && st.size <= MAX_PRODUCT_BYTES, "Product file size out of bounds: " + productPath)
  return loadProduct(productPath)
}

export function computeProviderId() {
  assert.ok(existsSync(GEMINI_SCRIPT), "Missing provider script: " + GEMINI_SCRIPT)
  return "agy-xhigh-" + sha256(readFileSync(GEMINI_SCRIPT))
}

function loadSeedLock() {
  assert.ok(existsSync(SEED_LOCK), "Missing SHA-256 seed lock: " + SEED_LOCK)
  const st = statSync(SEED_LOCK)
  assert.ok(st.isFile(), "Seed lock must be a regular file: " + SEED_LOCK)
  const hex = readFileSync(SEED_LOCK, "utf8").trim()
  assert.match(
    hex,
    /^[0-9a-f]{64}$/,
    "Invalid SHA-256 lock in factory/records.sha256: expected 64 lowercase hex characters",
  )
  return hex
}

function preserveVerifiedRecords(sourceSeedDir, expectedSeedDigest, targetSeedDir) {
  const loaded = readSeedManifest(sourceSeedDir)
  assert.ok(loaded, "Missing verified seed manifest at " + sourceSeedDir)
  assert.equal(loaded.digest, expectedSeedDigest, "Verified seed manifest digest mismatch")
  for (const [stepKey, entry] of Object.entries(loaded.manifest.entries)) {
    assert.equal(stepKey, entry.stepKey, "Seed manifest key mismatch: " + stepKey)
    const { blobs } = verifySeedEntry(entry, sourceSeedDir)
    const { entryDigest: _ignored, ...withoutDigest } = entry
    const fileBytes = new Map(
      entry.outputs.map(({ path, sha256: digest }) => {
        const bytes = blobs.get(digest)
        assert.ok(bytes, "Missing verified seed blob " + digest + " for " + path)
        return [path, bytes]
      }),
    )
    exportSeedEntry(targetSeedDir, withoutDigest, fileBytes)
  }
  const verified = verifySeedDir(targetSeedDir)
  const lockPath = join(dirname(targetSeedDir), "records.sha256")
  writeFileSync(lockPath, verified.manifestSha256 + "\n", { mode: 0o600 })
  return {
    recordsDir: targetSeedDir,
    lockPath,
    manifestSha256: verified.manifestSha256,
    totalEntries: verified.totalEntries,
  }
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s (${Math.round(ms)}ms)`
}

function printReport({
  author,
  productPath,
  product,
  providerId,
  expectedSeedDigest,
  outDir,
  report,
  exportedSeed,
  buildManifest,
  verification,
  totalMs,
}) {
  const lines = [
    "",
    "Apron Software Factory Report",
    "-----------------------------",
    `Mode:          ${author ? "author (selective generation)" : "offline replay (zero inference)"}`,
    `Product:       ${product.product} (${product.language}, prioritizeMentions=${product.features.inbox.policy.prioritizeMentions}, workflow="${product.features.workflow.profile.label}")`,
    `Product file:  ${productPath}`,
    `Model:         ${FIXED_MODEL}`,
    `Provider ID:   ${providerId}`,
    `Pinned seed:   ${SEED_DIR} (sha256: ${expectedSeedDigest})`,
    `Cache:         ${report.hits} hit(s), ${report.misses} miss(es) (${report.steps.length} steps)`,
    `Factory time:  ${formatDuration(report.elapsedMs)}`,
    `Workspace:     ${report.workDir}`,
    `Run report:    ${join(outDir, "run-report.json")}`,
    "Steps:",
    ...report.steps.map(
      (step) =>
        `  [${step.cache.toUpperCase().padEnd(4)}] ${step.stepId.padEnd(11)} ${step.path.padEnd(24)} ${Math.round(step.elapsedMs)}ms`,
    ),
  ]

  if (exportedSeed) {
    lines.push(
      `New recording: ${exportedSeed.recordsDir} (${exportedSeed.totalEntries} entries)`,
      `New lockfile:  ${exportedSeed.lockPath} (sha256: ${exportedSeed.manifestSha256})`,
      `Build status:  skipped (review generated source in ${join(report.workDir, "src")} before building explicitly with factory/cli.mjs build --allow-build)`,
    )
  }

  if (buildManifest && verification) {
    lines.push(
      `App bundle:    ${buildManifest.appBundle}`,
      `Executable:    ${buildManifest.executable} (sha256: ${buildManifest.executableSha256})`,
      `Compiler:      ${buildManifest.compilerVersion}`,
      `Signing:       ad hoc signed (local testing only)`,
      `Verification:  PASS (Apron Desktop v11 ${verification.apronDesktopV11.passed}/${verification.apronDesktopV11.total}, triage ${verification.triage.passed}/${verification.triage.total}, workflow pass, inbox policy pass, AppKit choices pass, offline account checks pass, fuzz ${verification.propertyFuzz.cases} cases/${verification.propertyFuzz.events} events, ${verification.negativeControls.checkedMutants} negative controls)`,
      ...(verification.previews.length ? [`Previews:      ${join(buildManifest.buildDir, "previews")} (fictional messages)`] : []),
      `Verify report: ${join(buildManifest.buildDir, "verification-report.json")}`,
    )
  }

  lines.push(`Total time:    ${formatDuration(totalMs)}`)
  console.log(lines.join("\n"))
}

export async function main(argv = process.argv.slice(2)) {
  process.umask(0o077)
  const opts = parseArgs(argv)
  if (opts.help) {
    usage()
    return null
  }
  if (opts.plan && (opts.out || opts.build || opts.preview || opts.author)) {
    throw Error("--plan only accepts --product")
  }
  if (opts.out === null) {
    opts.out = join(ROOT,".vibe","runs",randomUUID())
  }
  if (opts.preview && !opts.build) throw Error("--preview requires --build")
  if (opts.author && opts.build) {
    throw Error(
      "--build is permitted only for verified pinned offline replays, never with --author. Inspect generated code first, then build explicitly via factory/cli.mjs build --allow-build.",
    )
  }

  assertSafePathInput(opts.out, "--out")
  if (opts.product !== null) {
    assertSafePathInput(opts.product, "--product")
  }

  const productPath = opts.product !== null ? resolve(opts.product) : DEFAULT_PRODUCT
  const outDir = resolve(opts.out)

  // Validate all untrusted inputs and pinned seed integrity fail-closed before creating outDir.
  const product = loadTrustedProduct(productPath)
  assertNewOutDir(outDir)

  const providerId = computeProviderId()
  const expectedSeedDigest = loadSeedLock()
  assert.ok(existsSync(SEED_DIR), "Missing verified seed directory: " + SEED_DIR)
  const seedSummary = verifySeedDir(SEED_DIR, expectedSeedDigest)
  assert.ok(seedSummary.totalEntries > 0, "Verified seed contains no records: " + SEED_DIR)
  for (const entry of seedSummary.entries) {
    assert.equal(entry.model, FIXED_MODEL, "Seed record model mismatch for " + entry.stepKey)
    assert.equal(entry.provider, providerId, "Seed record providerId mismatch for " + entry.stepKey)
  }

  if (opts.plan) {
    const steps = await previewSteps({ product, seedDir: SEED_DIR, expectedSeedDigest, model: FIXED_MODEL, providerId })
    const ui = presentationFor(product)
    console.log("Offline plan (no files written, no model calls)")
    console.log(product.language, product.features.inbox.policy.prioritizeMentions ? "mentions" : "chronological")
    for (const step of steps) {
      console.log(step.status.padEnd(9), step.stepId, step.waiting ? "needs " + step.waiting.join(", ") : "")
    }
    console.log("Native build only", ui.accent, ui.reading, ui.privateOnLaunch ? "private preview" : "visible", ui.slashSearch ? "/ search on" : "/ search off")
    console.log(steps.every(s => s.status === "reuse")
      ? "All records available. Use --build --preview for native checks and screenshots."
      : "Some steps need authoring. Review the change and its tests before opting into hosted generation.")
    return { steps, presentation: ui }
  }

  mkdirSync(dirname(outDir), { recursive: true, mode: 0o700 })
  mkdirSync(outDir, { recursive: false, mode: 0o700 })

  const totalStart = performance.now()
  const newRecordsDir = opts.author ? join(outDir, "records") : null
  let observedSteps = 0

  const report = await runFactory({
    product,
    mode: opts.author ? "record" : "replay",
    outDir,
    seedDir: SEED_DIR,
    writeSeedDir: newRecordsDir,
    expectedSeedDigest,
    provider: opts.author ? "cli" : "offline",
    providerId,
    model: FIXED_MODEL,
    timeoutMs: 515000,
    cliCmd: opts.author ? process.execPath : undefined,
    cliArgs: opts.author ? [GEMINI_SCRIPT] : undefined,
    onStep: (step) => {
      observedSteps++
      assert.ok(observedSteps <= MAX_STEPS, "Factory exceeded 7-step bound")
      console.error(
        `[${step.cache.toUpperCase()}] ${step.stepId.padEnd(11)} -> ${step.path} (${Math.round(step.elapsedMs)}ms)`,
      )
    },
  })

  assert.equal(report.steps.length, MAX_STEPS, "Factory must execute exactly 7 steps")
  assert.equal(report.provider.model, FIXED_MODEL, "Model identity mismatch")
  assert.equal(report.provider.provider, providerId, "Provider identity mismatch")
  assert.equal(report.hydratedManifestSha256, expectedSeedDigest, "Seed lock mismatch")

  let exportedSeed = null
  if (opts.author) {
    assert.ok(report.misses <= MAX_STEPS, "Author misses exceeded 7-step bound")
    exportedSeed = preserveVerifiedRecords(SEED_DIR, expectedSeedDigest, newRecordsDir)
  } else {
    assert.equal(report.misses, 0, "Offline replay must have zero misses")
    assert.equal(report.hits, MAX_STEPS, "Offline replay must hit all 7 verified steps")
  }

  // Confirm the pinned verified seed was never mutated.
  assert.equal(readSeedManifest(SEED_DIR)?.digest, expectedSeedDigest, "Verified seed must not mutate")

  let buildManifest = null
  let verification = null
  if (opts.build) {
    assert.ok(
      !opts.author &&
        report.mode === "replay" &&
        report.misses === 0 &&
        report.hits === MAX_STEPS &&
        report.hydratedManifestSha256 === expectedSeedDigest,
      "--build is permitted only for verified pinned offline replays",
    )
    const buildDir = join(outDir, "build")
    buildManifest = buildNativeClient({
      workspaceDir: report.workDir,
      product,
      outDir: buildDir,
      allowBuild: true,
    })
    verification = await verifyBuiltClient({
      buildDir,
      product,
      preview: opts.preview,
    })
    assert.equal(verification.ok, true, "Verification failed")
  }

  const totalMs = performance.now() - totalStart
  printReport({
    author: opts.author,
    productPath,
    product,
    providerId,
    expectedSeedDigest,
    outDir,
    report,
    exportedSeed,
    buildManifest,
    verification,
    totalMs,
  })

  return { report, exportedSeed, buildManifest, verification, totalMs }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("Error: " + (err?.message ?? String(err)))
    if (err?.factoryReport) {
      const r = err.factoryReport
      console.error(`Cache before stop: ${r.hits} hit(s), ${r.misses} miss(es)`)
      if (Array.isArray(r.missedSteps) && r.missedSteps.length > 0) {
        console.error("Missed step(s): " + r.missedSteps.map((s) => `${s.stepId} (${s.path})`).join(", "))
      }
    }
    process.exitCode = 1
  })
}
