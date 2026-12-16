// Trusted observer boundary. No submission code, model calls or network access here.
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual as same } from "node:util"
import { Graph } from "@smthrs/flow"
import { features as original, Apron } from "../dist/apron.js"
import { editPrompt, editor, rewrite, generate, features as example } from "../dist/apron-custom.js"
import { grade, inputs, score, session } from "./eval.mjs"

const hash = text => createHash("sha256").update(text).digest("hex")
const digest = data => hash(JSON.stringify(data))
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const fields = ["docs", "tests", "implement"]
const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
const edit = editPrompt(JSON.stringify(original))
export const challenge = {
  edit, editSha256: hash(edit), session, scenarios: inputs,
  triage: {
    arrival: ["ops/101", "dev/102"], keys: ["j", "k", "j"], nextArrival: "ops/103",
    reply: ["r", "j", "k", "d", "Escape", "r", "Return"], resolve: ["d"], restart: true,
  },
}

// Compare word pairs to ignore case, formatting and isolated token substitutions.
function differs(row, reference) {
  const phrases = item => {
    const words = fields.map(key => item[key]).join(" ").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    return new Set(words.slice(1).map((word, i) => words[i] + " " + word))
  }
  const prior = phrases(reference)
  const next = phrases(row)
  const shared = [...prior].filter(pair => next.has(pair)).length
  return next.size >= 20 && shared < prior.size * 0.8
}

// Normalize object key order, retain exact prompt text and immutable source references.
export function validate(value) {
  if (!Array.isArray(value) || value.length !== original.length) throw Error("Expected all ten briefs")
  const revised = original.map(({ name, sources }, i) => {
    const row = value[i]
    if (row?.name !== name || !same(row.sources, sources) ||
        !same(Object.keys(row).sort(), ["docs", "implement", "name", "sources", "tests"])) throw Error("Invalid brief " + name)
    for (const key of fields) {
      if (typeof row[key] !== "string" || row[key].trim().length < 30 || /\bswift(?:ui)?\b/i.test(row[key]))
        throw Error("Invalid Rust prompt " + name + "/" + key)
      if (["contracts","rooms","composer","integration"].includes(name) &&
          normalize(row[key]) === normalize(original[i][key])) throw Error("Unchanged prompt " + name + "/" + key)
    }
    return { name, sources, docs: row.docs, tests: row.tests, implement: row.implement }
  })
  const body = name => fields.map(k => revised.find(r => r.name === name)[k]).join(" ")
  if (!/\brust\b/i.test(body("contracts")) || !/cargo\.toml/i.test(body("integration")) ||
      !/appkit/i.test(body("integration")) || !/inbox/i.test(body("rooms")) ||
      !/reply/i.test(body("composer")) || !/escape/i.test(body("composer"))) throw Error("Missing target behavior")
  for (const [i, row] of revised.entries()) {
    if (!["contracts", "rooms", "composer", "integration"].includes(row.name)) continue
    if (!differs(row, original[i]) || !differs(row, example[i]))
      throw Error("Rewrite the " + row.name + " brief independently of the baseline and example")
  }
  return revised
}

export function manifest(build) {
  const graph = Graph.build(build.flow, {})
  if (graph.diagnostics.length) throw Error("Invalid Smithers plan")
  return Object.fromEntries(graph.nodes.filter(n => n.kind === "ActionCall" && n.ast.payload.prompt)
    .map(n => [n.ast.action, hash(n.ast.payload.prompt)]))
}

// For manual offline runners, emit the exact generation payloads, never reference answers.
export function prepare(value) {
  const revised = validate(value)
  const build = generate(revised)
  const jobs = build.lanes.flatMap(lane => [lane.docs, lane.tests, lane.implementation])
    .map(({ path, action, prompt, reads, writes }) => ({ action: action.name, path, prompt, reads, writes }))
  return { editSha256: challenge.editSha256, revisedSha256: digest(revised), jobs, outputs: build.outputs }
}

// Two isolated invocations. The host owns Smithers layers, sandboxing, app builds and observation.
// The baseline is an existing trusted Swift capture. Do not give it to either agent.
export async function runPair(baseline, parent, host) {
  const raw = await host.edit({ flow: rewrite, editor })
  const revised = validate(JSON.parse(raw))
  const completedAt = Date.now()
  const build = generate(revised)
  const workspace = realpathSync(mkdtempSync(join(parent, "rust-")))
  if (workspace === baseline.workspace || readdirSync(workspace).length) throw Error("Expected a new workspace")
  const custom = await host.generate({ workspace, build, revisedSha256: digest(revised) })
  if (custom.workspace !== workspace) throw Error("Unexpected workspace")
  return { baseline, edit: { editSha256: challenge.editSha256, revised, completedAt }, custom }
}

export const treeDigest = inputs => digest(Object.keys(inputs).sort().map(path => [path,inputs[path]]))
function language(record, compiler, paths, reviewed) {
  const b = record.build
  const observer = record.capture.native.executableSha256
  if (b.compiler !== compiler || b.exit !== 0 || b.testExit !== 0 || !sha(b.executable) ||
      !sha(observer) || b.tree !== treeDigest(b.inputs) || !paths.every(path => sha(b.inputs[path])) ||
      !Object.values(b.inputs).every(sha) ||
      Object.keys(b.inputs).some(path => path.endsWith(compiler === "rustc" ? ".swift" : ".rs"))) return false
  if (!reviewed) {
    // Never award an end-to-end generation pass for repaired or substituted sources.
    return observer === b.executable && record.capture.releaseSha256 === b.executable &&
      Object.entries(b.inputs).every(([path,hash]) => record.generated[path] === hash)
  }
  const e = record.evidence
  const changed = Object.keys(b.inputs).filter(path => b.inputs[path] !== record.generated[path]).sort()
  return e.kind === "reviewed" && same(changed, e.changedSinceGeneration) &&
    paths.every(path => sha(record.generated[path])) &&
    observer === e.observerSha256 && observer !== b.executable &&
    record.capture.releaseSha256 === b.executable &&
    sha(e.linkedObjects.core) && sha(e.linkedObjects.window) &&
    same(e.linkedObjects, e.observerObjects) && e.observerExit === b.testExit &&
    e.compilerExit === b.exit && e.events === "AppKit" && e.network === "deny-outbound-ip"
}
function clean(record) {
  return typeof record.workspace === "string" && record.workspace.trim().length > 0 &&
    same(record.initialFiles, []) && sha(record.build.tree)
}

export async function gradePair(pair, { reviewed = false } = {}) {
  const a = pair?.baseline, b = pair?.custom, t = b?.triage
  const rows = []
  function check(name, fn) {
    let matched = false
    try { matched = !!fn() } catch { /* incomplete observer data fails closed */ }
    rows.push({ name, matched })
  }
  let revised
  check("edited-prompts", () => {
    revised = validate(pair.edit.revised)
    return pair.edit.editSha256 === challenge.editSha256
  })
  check("prompt-lineage", () => revised && Number.isSafeInteger(pair.edit.completedAt) && pair.edit.completedAt > 0 &&
    Number.isSafeInteger(b.startedAt) && b.startedAt >= pair.edit.completedAt && b.revisedSha256 === digest(revised) &&
    same(b.actions, manifest(generate(revised))) && same(a.actions, manifest(Apron)))
  check("clean-workspaces", () => clean(a) && clean(b) && a.workspace !== b.workspace)
  check("distinct-clients", () => sha(a.build.tree) && sha(b.build.tree) && a.build.tree !== b.build.tree &&
    sha(a.build.executable) && sha(b.build.executable) && a.build.executable !== b.build.executable)
  check("swift-baseline", () => language(a, "swiftc", original.map(f => "src/" + f.name + ".swift"), reviewed))
  check("rust-build", () => language(b, "rustc", ["Cargo.toml", ...original.map(f => "src/" + f.name + ".rs")], reviewed))
  check("keyboard-inbox", () => same(t.initial, challenge.triage.arrival) && same(t.keys, challenge.triage.keys) &&
    same(t.selected, ["dev/102", "ops/101", "dev/102"]) && t.afterArrival === "dev/102" && same(t.pointerEvents, []))
  check("draft-focus", () => same(t.replyKeys, challenge.triage.reply) && t.afterEscape === "dev/102" &&
    t.restoredText === "jkd" && same(t.whileTyping, []))
  check("reply-routing", () => {
    const [frame] = t.sent
    return t.sent.length === 1 && frame.method === "message" && typeof frame.id === "string" && frame.id.length &&
      same(frame.params, { room_id: "dev", reply_to: { message_id: "102" }, body: { text: "jkd" } })
  })
  check("local-resolution", () => t.resolveKey === "d" && same(t.resolveWrites, []) &&
    same(t.remaining, ["ops/101", "ops/103"]) && same(t.restarted, t.remaining) && same(t.otherServer, ["dev/102"]))
  const [baseline, custom, delta] = await Promise.all([grade(a?.capture), grade(b?.capture), score(rows, "apron-custom-v11")])
  const groups = { baseline, custom, delta }
  const failed = Object.entries(groups).flatMap(([name, g]) => g.failed.map(id => name + "/" + id))
  const total = baseline.total + custom.total + delta.total
  return { assessment: reviewed ? "reviewed-client-integration" : "generated-client", suite: delta.suite, passed: total - failed.length, total, ok: !failed.length, failed, groups }
}
