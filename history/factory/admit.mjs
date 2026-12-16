import { modelID } from "./local.mjs"
// Limit actual CLI calls, including repairs. A private run directory is a single
// spend ledger. A crashed process leaves a reservation and requires reconciliation.
import { Budget } from "@smthrs/agent"
import { Effect } from "effect"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { route } from "../dist/agent/AgentFiles.js"

export const cheap = "claude-haiku-5-5"
export const strong = "claude-sonnet-4-6"
export function nativePolicy(
  value = process.env.FACTORY_POLICY ?? (process.env.FACTORY_FIXTURE ? "economy-first" : "local")
) {
  if (!["mixed", "cheap", "economy-first", "local"].includes(value)) throw Error("Unknown native policy")
  return value
}
export function select(role, failures = 0, policy = nativePolicy()) {
  if (policy === "local") return route({ economy: modelID, expert: modelID }, role, failures)
  const expert = nativePolicy(policy) === "mixed" || (policy === "economy-first" && failures === 2)
  return route({ economy: cheap, expert: expert ? strong : cheap }, role, failures)
}
function limit(value, max) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0 || n > max) throw Error("Invalid factory limit")
  return n
}
export function admission(dir, env = process.env) {
  const max = env.FACTORY_USD === "0" ? 0 : limit(env.FACTORY_USD ?? 0.4, 1)
  const concurrency = limit(env.FACTORY_WORKERS ?? 4, 8)
  const bound = limit(env.FACTORY_CALLS ?? 64, 90)
  if (!Number.isInteger(concurrency) || !Number.isInteger(bound)) throw Error("Expected integer limits")
  const queue = [], active = new Map()
  let stopped = false
  function ledger() {
    const names = readdirSync(dir).filter((n) => n.endsWith(".started"))
    let spent = 0
    for (const n of names) {
      const label = n.slice(0, -8)
      const charge = active.get(label) ?? JSON.parse(readFileSync(join(dir, label + ".json"))).costUSD
      if (!Number.isFinite(charge) || charge < 0) throw Error("Unknown spend")
      spent += charge
    }
    return { spent, calls: names.length }
  }
  // One host at a time per execution root. Never forget a prior stage's spend.
  ledger()
  function drain() {
    queue.sort((a, b) => b.priority - a.priority)
    while (queue.length && active.size < concurrency) {
      const next = queue[0]
      try {
        const { spent, calls } = ledger()
        if (stopped || calls >= bound) throw Error("Run budget closed")
        if (spent + next.cap > max + 1e-12) {
          if (active.size) return
          throw Error("Run budget exhausted")
        }
        writeFileSync(join(dir, next.label + ".started"), JSON.stringify({ at: Date.now(), cap: next.cap }), {
          flag: "wx"
        })
        active.set(next.label, next.cap)
      } catch (e) {
        stopped = true
        for (const job of queue.splice(0)) job.reject(e)
        return
      }
      queue.shift().resolve()
    }
  }
  function close() {
    stopped = true
    for (const job of queue.splice(0)) job.reject(Error("Run budget closed"))
  }
  async function call(label, priority, cap, work) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(label)) throw Error("Invalid reservation label")
    await new Promise((resolve, reject) => {
      queue.push({ resolve, reject, label, priority, cap: cap === 0 && max === 0 ? 0 : limit(cap, 0.3) })
      drain()
    })
    try {
      if (max === 0) {
        const result = await work()
        if (result.usage.costUSD !== 0) throw Error("Expected offline execution")
        return result
      }
      return await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        const budget = yield* Budget.make({ usd: { max: cap } })
        const verdict = yield* budget.reserve(label)
        if (verdict._tag === "refuse") return yield* Effect.fail(verdict.failure)
        const result = yield* Effect.tryPromise({ try: work, catch: (e) => e })
        const { costUSD, tokens } = result.usage
        if (!Number.isFinite(costUSD) || costUSD < 0 || costUSD > cap) {
          return yield* Effect.fail(Error("Unknown or excess spend"))
        }
        yield* budget.record(label, { costUsd: costUSD, ...(tokens == null ? {} : { totalTokens: tokens }) })
        return result
      })))
    } catch (e) {
      stopped = true
      throw e
    } finally {
      active.delete(label)
      drain()
    }
  }
  return { call, close, ledger, max, concurrency }
}

// The CLI can settle a whole provider turn before applying its dollar limit.
// Reserve a conservative full-turn allowance for the exact task and system
// bytes, extra CLI context and bounded output. Reject unfamiliar model IDs.
export function forecast(model, task, system, kind) {
  if (model === modelID) {
    const maxTokens = { docs: 384, test: 1024, src: 2048, integration: 3584, repair: 2048, edit: 6144 }[kind]
    if (!maxTokens) throw Error("Missing token bound")
    return { cap: 0, maxTokens }
  }
  if (![cheap, strong].includes(model)) throw Error("Unknown model rate")
  const [input, output] = model === cheap ? [1.5, 6] : [6, 18]
  const maxTokens = { docs: 768, test: 2048, src: 4096, integration: 6144, repair: 4096, edit: 8192 }[kind]
  if (!maxTokens) throw Error("Missing token bound")
  const bytes = Buffer.byteLength(task) + Buffer.byteLength(system)
  const cap = Math.ceil(((bytes + 8192) * input + maxTokens * output) / 1000) / 1000
  return { cap: limit(cap, .3), maxTokens }
}

export function oncePerAction(author) {
  const running = new Map()
  return (job) => {
    const key = job.action.name
    const existing = running.get(key)
    if (existing) {
      if (existing.job !== job) throw Error("Duplicate author identity")
      return existing.promise
    }
    const promise = Promise.resolve().then(() => author(job))
    running.set(key, { job, promise })
    return promise
  }
}
