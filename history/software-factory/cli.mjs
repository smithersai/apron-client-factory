// CLI for the Apron Software Factory.
// Commands: inspect, record, replay, edit, prove-cold-miss, verify-seed, build, verify, interop.
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { buildNativeClient } from "./build.mjs"
import { verifySeedDir } from "./cache.mjs"
import { inspectFactory, proveColdRustMiss, runFactory } from "./engine.mjs"
import { runInterop } from "./interop.mjs"
import { editProduct, loadProduct } from "./prompts.mjs"
import { verifyBuiltClient } from "./verify.mjs"

function parseArgs(argv) {
  const [command, ...rest] = argv
  const opts = Object.create(null)
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (!token.startsWith("--")) {
      throw Error("Unexpected positional argument: " + token)
    }
    const key = token.slice(2)
    if (Object.hasOwn(opts,key)) throw Error("Duplicate argument: " + token)
    const next = rest[i + 1]
    if (next === undefined || next.startsWith("--")) {
      opts[key] = true
    } else {
      opts[key] = next
      i++
    }
  }
  return { command, opts }
}

function parseBoolFlag(value, name) {
  if (value === true || value === "true" || value === "1") return true
  if (value === false || value === "false" || value === "0") return false
  throw Error(`Expected boolean for --${name}, got ${String(value)}`)
}

function usage() {
  console.log(`Apron Software Factory CLI

Usage: node factory/cli.mjs <command> [options]

Commands:
  inspect           Show Smithers VibeLang DAG, language, policies, and optional seed info
                    --product <path> [--seed <dir>]

  record            Explicit recording mode (starts EMPTY; reuses cache hits, generates misses)
                    --product <path> --out <dir> [--seed <dir>] [--write-seed <dir>]
                    --provider <cli|local> [--cli-cmd <cmd>] [--model <id>]
                    [--provider-id <id>] [--local-dir <dir>]

  replay            Strict offline cold clean replay (ZERO inference, ZERO network/git)
                    --product <path> --seed <dir> --out <dir>
                    [--model <id>] [--provider-id <id>] [--expect-seed-digest <sha256>]

  edit              Edit high-level product intent (language or feature behavior)
                    --product <path> [--out <path>] [--language <swift|rust>]
                    [--prioritize-mentions <true|false>] [--inbox-note <text>] [--clear-inbox-notes]
                    [--workflow-label <str>] [--workflow-triggers <a,b>] [--workflow-draft <str>]

  prove-cold-miss   Prove Swift offline replay (7 hits) + selective cold Rust miss with Swift seed only
                    --product <path> --swift-seed <dir> --out <dir>
                    [--record-rust --write-seed <dir> --provider <cli|local> --cli-cmd <cmd> --model <id>]

  verify-seed       Fail-closed cryptographic audit of a portable seed directory
                    --seed <dir> [--expect-seed-digest <sha256>]

  build             Compile reviewed generated Swift/Rust core against shared clients/support library
                    --workspace <dir> --product <path> --out <dir> --allow-build

  verify            Run common language-independent verification + observe.m + eval.mjs + fuzz + policy checks
                    --build <dir> --product <path>

  interop           Run bidirectional loopback WebSocket interop between Swift Relay and Rust Relay
                    --swift-build <dir> --rust-build <dir> --out <dir> [--server <aprond-path>]
`)
}

export async function main(argv = process.argv.slice(2)) {
  process.umask(0o077)
  const { command, opts } = parseArgs(argv)
  if (!command || command === "help" || opts.help) {
    usage()
    return
  }

  const productPath = resolve(opts.product ?? "factory/product.json")

  if (command === "inspect") {
    const product = loadProduct(productPath)
    const info = await inspectFactory({ product, seedDir: opts.seed ? resolve(opts.seed) : null })
    console.log(JSON.stringify(info, null, 2))
    return
  }

  if (command === "verify-seed") {
    if (!opts.seed) throw Error("verify-seed requires --seed <dir>")
    const summary = verifySeedDir(resolve(opts.seed), opts["expect-seed-digest"] ?? null)
    console.log(JSON.stringify(summary, null, 2))
    return
  }

  if (command === "edit") {
    for (const key of Object.keys(opts)) {
      if (!["product","out","language","prioritize-mentions","inbox-note","clear-inbox-notes","workflow-label","workflow-triggers","workflow-draft"].includes(key))
        throw Error("Unsupported edit --" + key + ". For native design options use factory/choose.mjs")
    }
    const product = loadProduct(productPath)
    const edits = {}
    if (opts.language !== undefined) edits.language = opts.language
    if (opts["prioritize-mentions"] !== undefined) {
      edits.prioritizeMentions = parseBoolFlag(opts["prioritize-mentions"], "prioritize-mentions")
    }
    if (opts["inbox-note"] !== undefined) edits.inboxNote = opts["inbox-note"]
    if (opts["clear-inbox-notes"]) edits.clearInboxNotes = true
    if (opts["workflow-label"] !== undefined) edits.workflowLabel = opts["workflow-label"]
    if (opts["workflow-triggers"] !== undefined) {
      edits.workflowTriggers = String(opts["workflow-triggers"]).split(",").map((s) => s.trim())
    }
    if (opts["workflow-draft"] !== undefined) edits.workflowDraft = opts["workflow-draft"]
    const updated = editProduct(product, edits)
    const targetPath = resolve(opts.out ?? productPath)
    writeFileSync(targetPath, JSON.stringify(updated, null, 2) + "\n", { mode: 0o644 })
    console.log(JSON.stringify({ updated: targetPath, language: updated.language, inboxPolicy: updated.features.inbox.policy, workflowProfile: updated.features.workflow.profile }, null, 2))
    return
  }

  if (command === "record") {
    if (!opts.out) throw Error("record requires --out <dir>")
    const product = loadProduct(productPath)
    const report = await runFactory({
      product,
      mode: "record",
      outDir: resolve(opts.out),
      seedDir: opts.seed ? resolve(opts.seed) : null,
      writeSeedDir: opts["write-seed"] ? resolve(opts["write-seed"]) : opts.seed ? resolve(opts.seed) : null,
      provider: opts.provider ?? "cli",
      providerId: opts["provider-id"],
      model: opts.model,
      cliCmd: opts["cli-cmd"],
      localDir: opts["local-dir"],
      onStep: (s) => console.error(`[${s.cache.toUpperCase()}] ${s.action} -> ${s.path} (${Math.round(s.elapsedMs)}ms, key=${s.stepKey.slice(0, 18)}...)`),
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  if (command === "replay") {
    if (!opts.seed || !opts.out) throw Error("replay requires --seed <dir> and --out <dir>")
    const product = loadProduct(productPath)
    const report = await runFactory({
      product,
      mode: "replay",
      outDir: resolve(opts.out),
      seedDir: resolve(opts.seed),
      expectedSeedDigest: opts["expect-seed-digest"] ?? null,
      provider: "offline",
      providerId: opts["provider-id"],
      model: opts.model,
      onStep: (s) => console.error(`[${s.cache.toUpperCase()}] ${s.action} -> ${s.path} (${Math.round(s.elapsedMs)}ms, origin=${s.originExecutionId})`),
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  if (command === "prove-cold-miss") {
    if (!opts["swift-seed"] || !opts.out) throw Error("prove-cold-miss requires --swift-seed <dir> and --out <dir>")
    const product = loadProduct(productPath)
    const proof = await proveColdRustMiss({
      product,
      swiftSeedDir: resolve(opts["swift-seed"]),
      outDir: resolve(opts.out),
      recordRust: Boolean(opts["record-rust"]),
      writeSeedDir: opts["write-seed"] ? resolve(opts["write-seed"]) : null,
      provider: opts.provider ?? "cli",
      providerId: opts["provider-id"],
      model: opts.model,
      cliCmd: opts["cli-cmd"],
      localDir: opts["local-dir"],
    })
    console.log(JSON.stringify(proof, null, 2))
    return
  }

  if (command === "build") {
    if (!opts.workspace || !opts.out) throw Error("build requires --workspace <dir> and --out <dir>")
    const product = loadProduct(productPath)
    const manifest = buildNativeClient({
      workspaceDir: resolve(opts.workspace),
      product,
      outDir: resolve(opts.out),
      allowBuild: opts["allow-build"] === true,
    })
    console.log(JSON.stringify(manifest, null, 2))
    return
  }

  if (command === "verify") {
    if (!opts.build) throw Error("verify requires --build <dir>")
    const product = loadProduct(productPath)
    const report = await verifyBuiltClient({
      buildDir: resolve(opts.build),
      product,
      preview: opts.preview === true,
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  if (command === "interop") {
    if (!opts["swift-build"] || !opts["rust-build"] || !opts.out) {
      throw Error("interop requires --swift-build <dir>, --rust-build <dir>, and --out <dir>")
    }
    const report = await runInterop({
      swiftBuildDir: resolve(opts["swift-build"]),
      rustBuildDir: resolve(opts["rust-build"]),
      outDir: resolve(opts.out),
      serverPath: opts.server ? resolve(opts.server) : null,
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  throw Error("Unknown command: " + command)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err?.message ?? String(err))
    process.exitCode = 1
  })
}
