#!/usr/bin/env node
// Guided choose-your-own-adventure CLI for Apron Relay product intent.
// Never runs model inference, builds, or external shell commands.
import { lstatSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { parseArgs } from "node:util"
import { editProduct, loadProduct, validateProduct, presentationFor } from "../history/software-factory/prompts.mjs"

const DEFAULT_PRODUCT_PATH = "factory/product.json"
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f-\u009f]/g

const CHOICES = Object.freeze({
  language: ["swift", "rust"],
  inbox: ["chronological", "mentions"],
  accent: ["indigo", "teal", "ember"],
  reading: ["standard", "large"],
  launch: ["visible", "private"],
  slashSearch: ["off", "on"],
})

export function shellQuote(arg) {
  const text = String(arg)
  if (CONTROL_CHARS.test(text)) {
    throw new Error("Refusing to format a shell argument containing control characters")
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text
  return "'" + text.replace(/'/g, "'\"'\"'") + "'"
}

function sanitizeDisplay(text) {
  return String(text).replace(CONTROL_CHARS_GLOBAL, "")
}

function assertNoControls(value, label) {
  if (typeof value !== "string" || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must not contain control characters`)
  }
}

function validatePathOption(value, label) {
  assertNoControls(value, label)
  if (value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty file path`)
  }
  if (value.startsWith("-")) {
    throw new Error(`${label} must not start with '-' (prefix with ./ if needed)`)
  }
  if (value.endsWith("/") || value.endsWith("\\")) {
    throw new Error(`${label} must name a file, not a directory`)
  }
  return value
}

function validateEnum(value, allowed, flag) {
  assertNoControls(value, flag)
  if (!allowed.includes(value)) {
    throw new Error(`Invalid value for ${flag}: ${value} (expected ${allowed.join("|")})`)
  }
  return value
}

// Use the same parsers for individual flags and guided branches.
const questions = {
  language: ["Core language", CHOICES.language],
  inbox: ["Inbox order", CHOICES.inbox, "prioritizeMentions", value => value === "mentions"],
  accent: ["Accent color", CHOICES.accent],
  reading: ["Message size", CHOICES.reading],
  launch: ["Launch preview", CHOICES.launch, "privateOnLaunch", value => value === "private"],
  "slash-search": ["Press / to search", CHOICES.slashSearch, "slashSearch", value => value === "on"],
  "workflow-label": ["Focus filter label", null, "workflowLabel"],
  "workflow-triggers": ["Two lowercase trigger words, comma separated", null, "workflowTriggers", value => value.split(",").map(s => s.trim())],
  "workflow-draft": ["Editable reply suggestion", null, "workflowDraft"],
  "inbox-note": ["New inbox rule", null, "inboxNote"],
}

function changeFor(flag, raw) {
  assertNoControls(raw, flag)
  if (!raw.trim() || raw.startsWith("--")) throw Error("Missing value for --" + flag)
  const [, choices, key = flag, parse = value => value] = questions[flag]
  if (choices) validateEnum(raw, choices, "--" + flag)
  return { [key]: parse(raw) }
}

function options(argv) {
  const options = {help:{type:"boolean",short:"h"},interactive:{type:"boolean"}}
  for (const key of ["product","out",...Object.keys(questions)]) options[key] = {type:"string"}
  const {values,tokens} = parseArgs({args:argv, options, tokens:true, strict:true})
  if (new Set(tokens.map(t => t.name)).size !== tokens.length) throw Error("Duplicate option")
  const {help,interactive,product,out,...fields} = values
  const changes = {}
  for (const [flag,value] of Object.entries(fields)) Object.assign(changes,changeFor(flag,value))
  return {
    help, interactive, changes, productSpecified:product !== undefined,
    productPath:validatePathOption(product ?? DEFAULT_PRODUCT_PATH, "--product"),
    outPath:out === undefined ? undefined : validatePathOption(out, "--out"),
  }
}

export function applyChoices(baseProduct, changes) {
  const coreEdits = {}
  if (changes.language !== undefined) coreEdits.language = changes.language
  if (changes.prioritizeMentions !== undefined) coreEdits.prioritizeMentions = changes.prioritizeMentions
  if (changes.workflowLabel !== undefined) coreEdits.workflowLabel = changes.workflowLabel
  if (changes.workflowTriggers !== undefined) coreEdits.workflowTriggers = changes.workflowTriggers
  if (changes.workflowDraft !== undefined) coreEdits.workflowDraft = changes.workflowDraft
  if (changes.inboxNote !== undefined) coreEdits.inboxNote = changes.inboxNote

  let next = editProduct(baseProduct, coreEdits)

  const hasPresentationEdit =
    changes.accent !== undefined ||
    changes.reading !== undefined ||
    changes.privateOnLaunch !== undefined ||
    changes.slashSearch !== undefined

  if (hasPresentationEdit) {
    const basePres = presentationFor(next)
    next = {
      ...next,
      presentation: {
        accent: changes.accent ?? basePres.accent,
        reading: changes.reading ?? basePres.reading,
        privateOnLaunch: changes.privateOnLaunch ?? basePres.privateOnLaunch,
        slashSearch: changes.slashSearch ?? basePres.slashSearch,
      },
    }
  }

  return validateProduct(next)
}

function pathExistsOrSymlink(absPath) {
  try {
    lstatSync(absPath)
    return true
  } catch (err) {
    if (err && err.code === "ENOENT") return false
    throw err
  }
}

function writeExclusiveJson(outPath, product) {
  const absPath = resolve(outPath)
  if (pathExistsOrSymlink(absPath)) {
    throw new Error(`Refusing to overwrite existing path: ${outPath}`)
  }
  mkdirSync(dirname(absPath), { recursive: true })
  const json = JSON.stringify(product, null, 2) + "\n"
  try {
    writeFileSync(absPath, json, { encoding: "utf8", flag: "wx", mode: 0o600 })
  } catch (err) {
    if (err && err.code === "EEXIST") {
      throw new Error(`Refusing to overwrite existing path: ${outPath}`)
    }
    throw err
  }
}

function renderMenu() {
  return [
    "Apron Relay Factory — Choose Your Own Adventure",
    "",
    "Core & behavior choices (may require authoring outside pinned records):",
    "  --language swift|rust              Core implementation language (default: swift)",
    "  --inbox chronological|mentions     Unread inbox ordering (default: chronological)",
    "  --workflow-label <label>           Focus filter label (default: On Call)",
    "  --workflow-triggers <a,b>          Two lowercase trigger words (default: incident,outage)",
    "  --workflow-draft <sentence>        Editable quick-reply draft sentence",
    "  --inbox-note <text>                Append a custom inbox policy note",
    "",
    "Native presentation controls (deterministic build options, zero model calls):",
    "  --accent indigo|teal|ember         Window accent color (default: indigo)",
    "  --reading standard|large           Message typography scale (default: standard)",
    "  --launch visible|private           Startup privacy mode (default: visible)",
    "  --slash-search on|off              '/' key focuses inbox search (default: off)",
    "",
    "Known pinned offline combinations (each accepts any presentation controls):",
    "  1. Baseline Swift chronological",
    "  2. Baseline Rust chronological",
    "  3. Swift mention-first",
    "",
    "Start now:",
    "  node factory/choose.mjs --interactive",
    "  node factory/choose.mjs --language rust --accent teal --reading large --out .vibe/product-rust-teal.json",
    "  node factory/choose.mjs --inbox mentions --launch private --slash-search on --out .vibe/product-mentions.json",
    "  --product FILE resumes a saved brief. --out FILE saves a new one.",
    "  node --test factory/choices.test.mjs",
    "",
    "Without --out this prints a preview. Use --plan on generate.mjs to check the records.",
  ].join("\n")
}

function formatSaveRerunCommand(opts, changes, suggestedOut) {
  const parts = ["node", "factory/choose.mjs"]
  if (opts.productSpecified) {
    parts.push("--product", shellQuote(opts.productPath))
  }
  if (changes.language !== undefined) parts.push("--language", changes.language)
  if (changes.prioritizeMentions !== undefined) {
    parts.push("--inbox", changes.prioritizeMentions ? "mentions" : "chronological")
  }
  if (changes.accent !== undefined) parts.push("--accent", changes.accent)
  if (changes.reading !== undefined) parts.push("--reading", changes.reading)
  if (changes.privateOnLaunch !== undefined) {
    parts.push("--launch", changes.privateOnLaunch ? "private" : "visible")
  }
  if (changes.slashSearch !== undefined) {
    parts.push("--slash-search", changes.slashSearch ? "on" : "off")
  }
  if (changes.workflowLabel !== undefined) parts.push("--workflow-label", shellQuote(changes.workflowLabel))
  if (changes.workflowTriggers !== undefined) {
    parts.push("--workflow-triggers", shellQuote(changes.workflowTriggers.join(",")))
  }
  if (changes.workflowDraft !== undefined) parts.push("--workflow-draft", shellQuote(changes.workflowDraft))
  if (changes.inboxNote !== undefined) parts.push("--inbox-note", shellQuote(changes.inboxNote))
  parts.push("--out", shellQuote(suggestedOut))
  return parts.join(" ")
}

function renderSummary({ opts, appliedChanges, product, savedPath }) {
  const suggestedOut = `.vibe/product-${product.language}.json`
  const hasAnyEdits = Object.keys(appliedChanges).length > 0
  const pres = presentationFor(product)
  const wf = product.features.workflow.profile
  const notes = product.features.inbox.policy.notes

  const lines = []
  if (savedPath) {
    lines.push(`Saved reusable product intent: ${sanitizeDisplay(savedPath)} (from ${sanitizeDisplay(opts.productPath)})`)
  } else if (hasAnyEdits) {
    lines.push(`Preview only — nothing written (from ${sanitizeDisplay(opts.productPath)})`)
  } else {
    lines.push(`Inspecting product intent: ${sanitizeDisplay(opts.productPath)} (nothing written)`)
  }

  lines.push(
    "",
    "Selected choices:",
    `  language:      ${product.language}`,
    `  inbox:         ${product.features.inbox.policy.prioritizeMentions ? "mentions (prioritizeMentions: true)" : "chronological (prioritizeMentions: false)"}`,
    `  presentation:  accent=${pres.accent}, reading=${pres.reading}, launch=${pres.privateOnLaunch ? "private" : "visible"}, slash-search=${pres.slashSearch ? "on" : "off"}${product.presentation ? "" : " (defaults, omitted in JSON)"}`,
    `  workflow:      ${sanitizeDisplay(wf.label)} | triggers=${wf.triggers.join(",")} | draft="${sanitizeDisplay(wf.draft)}"`,
    `  inbox notes:   ${notes.length ? notes.map(sanitizeDisplay).join(" | ") : "(none)"}`,
  )

  if (!savedPath && hasAnyEdits) {
    lines.push("", "Save this branch", formatSaveRerunCommand(opts, appliedChanges, suggestedOut))
  }
  const file = shellQuote(savedPath ?? (hasAnyEdits ? suggestedOut : opts.productPath))
  lines.push("", "Inspect real step keys offline. A pending step needs upstream output.",
    "node factory/generate.mjs --product " + file + " --plan",
    "", "Build and test if all steps are available",
    "node factory/generate.mjs --product " + file + " --build --preview",
    "", "Try / in the inbox and while typing a reply. Check the light and dark screenshots.",
    "For a new behavior, add an independent failing case before authoring. See the testing branch.")
  return lines.join("\n")
}

async function askValidated(rl, promptText, validateFn, defaultValue) {
  while (true) {
    const raw = await rl.question(promptText)
    if (raw.length === 0 && defaultValue !== undefined) {
      return defaultValue
    }
    try {
      return validateFn(raw)
    } catch (err) {
      process.stdout.write(`  ${err.message}\n`)
    }
  }
}

async function runInteractive(baseProduct, opts) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("--interactive requires a terminal. Use --help for flags.")
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const branches = {
    core: ["language", "inbox"],
    design: ["accent", "reading", "launch", "slash-search"],
    workflow: ["workflow-label", "workflow-triggers", "workflow-draft", "inbox-note"],
  }
  try {
    console.log("Choose one area at a time. Enter keeps your current choice.")
    let current = applyChoices(baseProduct, opts.changes)
    while (true) {
      const routes = [...Object.keys(branches),"tests","done"]
      const branch = await askValidated(rl, "Where next? [" + routes.join(" / ") + "] (done) ",
        v => validateEnum(v.trim().toLowerCase(),routes,"branch"), "done")
      if (branch === "done") break
      if (branch === "tests") {
        console.log("Branch tests     node --test factory/choices.test.mjs")
        console.log("Full comparison  node factory/check.mjs")
        console.log("Finish to see the plan and screenshot commands for your own client.")
        continue
      }
      if (branch === "workflow") console.log("A new filter or inbox rule needs authoring. Planning is offline.")
      const ui = presentationFor(current)
      const wf = current.features.workflow.profile
      const defaults = {
        language:current.language, inbox:current.features.inbox.policy.prioritizeMentions ? "mentions" : "chronological",
        accent:ui.accent, reading:ui.reading, launch:ui.privateOnLaunch ? "private" : "visible", "slash-search":ui.slashSearch ? "on" : "off",
        "workflow-label":wf.label, "workflow-triggers":wf.triggers.join(","), "workflow-draft":wf.draft, "inbox-note":"skip",
      }
      for (const flag of branches[branch]) {
        const [label,choices] = questions[flag]
        const hint = choices ? " [" + choices.join(" / ") + "]" : ""
        await askValidated(rl, label + hint + " (" + defaults[flag] + ") ", raw => {
          const next = {...opts.changes,...changeFor(flag,raw)}
          current = applyChoices(baseProduct, next)
          opts.changes = next
        }, null)
      }
    }
    if (!opts.outPath) opts.outPath = await askValidated(rl, "New file under .vibe/ or Enter for preview only ",
      path => validatePathOption(path,"--out"), "")
  } finally {
    rl.close()
  }
}

async function main(argv = process.argv.slice(2)) {
  const opts = options(argv)
  if (!argv.length || opts.help) return console.log(renderMenu())
  const base = loadProduct(opts.productPath)
  if (opts.interactive) await runInteractive(base,opts)
  const product = applyChoices(base,opts.changes)
  if (opts.outPath) writeExclusiveJson(opts.outPath,product)
  console.log(renderSummary({opts, product, appliedChanges:opts.changes, savedPath:opts.outPath || undefined}))
}

if (import.meta.main) main().catch(error => {
  console.error(sanitizeDisplay(error.message))
  process.exitCode = 1
})
