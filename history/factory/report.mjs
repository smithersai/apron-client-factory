// Digest-free, prompt-free metrics. Timings are measured inside the host.
import { Effect } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import * as Evidence from "../dist/agent/GenerationEvidence.js"

export function recorder(name, mode, dir = resolve(".vibe/reports")) {
  const start = performance.now(), rows = [], owners = new Map(), outcomes = {}
  function add(id, since, after = [], info = {}) {
    rows.push({
      id,
      after: [...new Set(after)],
      elapsedMs: performance.now() - since,
      model: null,
      tokens: null,
      usd: null,
      cache: "unknown",
      outcome: "unverified",
      repair: false,
      ...info
    })
  }
  function author(job, since, info) {
    const after = job.reads.map((path) => owners.get(path))
    if (after.includes(undefined)) throw Error("Missing measured input to " + job.action.name)
    add(job.action.name, since, after, info)
    for (const path of job.writes) owners.set(path, job.action.name)
  }
  function save(acceptance) {
    const elapsedMs = performance.now() - start
    const report = rows.length ?
      Effect.runSync(Evidence.summarize(rows, elapsedMs, acceptance)) :
      { elapsedMs, accepted: false, usdPerPass: null, usd: null, tokens: null }
    const record = { firstCompile: null, ...outcomes, name, mode, ...report, rows }
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, name + ".report.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 })
    return record
  }
  return { add, author, save, rows, outcomes, verified: (path, id) => owners.set(path, id) }
}
export const local = { tokens: 0, usd: 0, cache: "disabled" }
if (import.meta.main) {
  const { readFileSync, readdirSync } = await import("node:fs")
  for (const dir of process.argv.length > 2 ? process.argv.slice(2) : [".vibe/reports"]) {
    const reports = readdirSync(dir).filter((f) => f.endsWith(".report.json")).map((f) =>
      JSON.parse(readFileSync(join(dir, f)))
    )
    if (!reports.length) throw Error("No measured reports in " + dir)
    console.table(
      reports.map((r) => ({
        name: r.name,
        mode: r.mode,
        ms: Math.round(r.elapsedMs),
        critical: r.criticalMs == null ? null : Math.round(r.criticalMs),
        actions: r.rows.length,
        usd: r.usd,
        tokens: r.tokens,
        hits: r.hits,
        raw: r.firstCompile,
        repairs: r.repairs,
        accepted: r.accepted
      }))
    )
    for (const r of reports) console.log(r.name, "critical work", r.criticalPath?.join(" → "), "failures", r.failures)
    const accepted = reports.filter((r) => r.accepted).length
    console.log(
      "USD per accepted build",
      accepted && reports.every((r) => r.usd !== null)
        ? reports.reduce((s, r) => s + r.usd, 0) / accepted
        : "unmeasured"
    )
  }
}
