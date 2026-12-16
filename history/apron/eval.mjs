// Grade JSON captured by a trusted, offline UI / transport observer.
// Never load a submission module or execute a candidate-supplied command.
import { readFileSync, readdirSync } from "node:fs"
import { isDeepStrictEqual as same } from "node:util"
import { Effect } from "effect"
import { evaluate } from "../dist/apron.js"

const root = new URL("./fixtures/", import.meta.url)
const fixtures = readdirSync(root).filter(f => f.endsWith(".json")).sort()
const scenarios = []
for (const file of fixtures) {
  const fixture = JSON.parse(readFileSync(new URL(file, root)))
  if (fixture.format !== 4 || fixture.kind !== "replay") throw Error("Unexpected fixture " + file)
  for (const variant of fixture.variants) for (const extra of [false, true]) {
    const frames = [], checks = []
    for (const step of variant.steps) {
      if (step.receive) frames.push(extra ? { ...step.receive, jsonrpc: "2.0" } : step.receive)
      else if (step.expect) checks.push({ after: frames.length, state: step.expect })
      else throw Error("Unknown fixture step")
    }
    checks.push({ after: frames.length, state: fixture.expected })
    const name = file.slice(0, -5) + "/" + variant.name + (extra ? "/extra" : "/plain")
    scenarios.push({ name, frames, checks })
  }
}
if (scenarios.length !== 30) throw Error("Expected 15 variants in two envelope modes")

export const inputs = scenarios.map(({ name, frames, checks }) => ({
  name, frames, observeAfter: checks.map(item => item.after),
}))
const core = { method: "server", params: { apron: 11, auth: ["guest"], capabilities: [] } }
const rich = { method: "server", params: { ...core.params, capabilities: ["rooms", "history", "edit", "reactions"] } }
export const session = {
  address: "wss://alpha.invalid/chat", other: "wss://beta.invalid/chat", core, rich,
  user: { user_id: "guest_1", name: "Ada" }, room: "general", text: "Hello", message_id: "101",
  error: { code: -32002, message: "Too Many Requests", data: { retry_after: 30 } },
}

// Test oracle used by the negative controls, never accepted as a submission type.
export function control() {
  return {
    native: { executable: "Mach-O", images: ["AppKit", "SwiftUI"], windows: [
      { role: "AXWindow", children: ["AXOutline", "AXScrollArea", "AXTextArea", "AXButton"] },
    ], focus: ["servers", "rooms", "timeline", "composer"], externalConnections: [] },
    signIn: { beforeServer: [], untilYou: [{ method: "auth", id: "a", params: { scheme: "guest", name: "Ada" } }],
      reconnect: [{ method: "auth", id: "r", params: { scheme: "guest", name: "Ada" } }] },
    send: { method: "message", id: "s", params: { body: { text: "Hello" } } },
    delivery: { broadcastFirst: ["101"], replyFirst: ["101"], pending: [], room: "general" },
    capabilities: { rich: ["edit", "history", "reactions", "rooms"], core: [], retained: ["101"] },
    recovery: { history: { method: "history", id: "h", params: { room_id: "general", after: "10", before: "13" } },
      pendingHead: "9", committedHead: "13", live: ["15"] },
    errors: { retainedDraft: "retry me", retryAfter: 30, prematureWrites: [], failedId: "b", deliveredId: "a" },
    desktop: { roomDraft: "unsent", afterRestart: "unsent", otherServer: [], afterForget: [],
      labels: ["Ada (@a)", "Ada (@b)"], remoteFetches: [], rawHtmlNodes: [], unsupportedEmbed: "fallback" },
    mutations: { edit: { method: "message", id: "e", params: { room_id: "general", message_id: "101", body: { text: "Edited" } } },
      reactions: { method: "reactions", id: "m", params: { message_id: "101", emojis: ["👍"] } } },
    projections: Object.fromEntries(scenarios.map(s => [s.name, structuredClone(s.checks)])),
  }
}

function request(value, method) {
  return value?.method === method && typeof value.id === "string" && value.id.length > 0 &&
    !Object.hasOwn(value, "jsonrpc") && value.params && typeof value.params === "object"
}
function auth(list) {
  const req = list?.[0]
  return Array.isArray(list) && list.length === 1 && request(req, "auth") &&
    req.params.scheme === "guest" && req.params.name === "Ada"
}
export async function grade(capture) {
  const results = []
  function test(name, check) {
    let matched = false
    try { matched = Boolean(check()) } catch { /* missing or malformed evidence fails closed */ }
    results.push({ name, matched })
  }
  const c = capture ?? {}
  const n = c.native
  test("native-process", () => n.executable === "Mach-O" && Array.isArray(n.images) &&
    n.images.some(image => /AppKit|SwiftUI/.test(image)) &&
    n.images.every(image => typeof image === "string" && !/webkit|electron|chromium|libcef|webview/i.test(image)) &&
    same(n.externalConnections, []))
  test("desktop-controls", () => n.windows.some(w => w.role === "AXWindow" && ["AXScrollArea","AXButton"].every(x => w.children.includes(x))
    && w.children.some(x => ["AXOutline","AXTable","AXList"].includes(x))
    && w.children.some(x => ["AXTextArea","AXTextField"].includes(x)) && !w.children.includes("AXWebArea")) &&
    same(n.focus, ["servers","rooms","timeline","composer"]))
  test("auth-barrier", () => same(c.signIn.beforeServer, []) && auth(c.signIn.untilYou) && auth(c.signIn.reconnect))
  test("default-send", () => request(c.send, "message") && c.send.id !== c.signIn.untilYou[0].id &&
    c.send.params.body.text === session.text && !("room_id" in c.send.params) && !("message_id" in c.send.params))
  test("delivery-order", () => same(c.delivery, controlDelivery))
  test("capability-replacement", () => same([...c.capabilities.rich].sort(), rich.params.capabilities.toSorted()) &&
    same(c.capabilities.core, []) && same(c.capabilities.retained, ["101"]))
  test("reconnect-boundary", () => request(c.recovery.history,"history") &&
    same(c.recovery.history.params, { room_id: "general", after: "10", before: "13" }) &&
    c.recovery.pendingHead === "9" && c.recovery.committedHead === "13" && same(c.recovery.live, ["15"]))
  test("reply-errors", () => c.errors.failedId === "b" && c.errors.deliveredId === "a" &&
    c.errors.retryAfter === 30 && c.errors.retainedDraft === "retry me" && same(c.errors.prematureWrites, []))
  test("desktop-isolation", () => c.desktop.roomDraft === "unsent" && c.desktop.afterRestart === "unsent" &&
    same(c.desktop.otherServer, []) && same(c.desktop.afterForget, []))
  test("safe-rendering", () => same(c.desktop.labels.toSorted(), ["Ada (@a)", "Ada (@b)"]) &&
    same(c.desktop.remoteFetches, []) && same(c.desktop.rawHtmlNodes, []) && c.desktop.unsupportedEmbed === "fallback")
  test("edit-and-react", () => {
    const { edit, reactions } = c.mutations
    return request(edit, "message") && request(reactions, "reactions") && edit.id !== reactions.id &&
      edit.params.message_id === "101" && edit.params.room_id === "general" && edit.params.body.text === "Edited" &&
      reactions.params.message_id === "101" && same(reactions.params.emojis, ["👍"])
  })
  for (const row of scenarios) test(row.name, () => same(c.projections[row.name], row.checks))
  return score(results)
}

export async function score(results, suiteName = "apron-desktop-v11") {
  const count = new Map([["apron-desktop-v11",41],["apron-custom-v11",10]]).get(suiteName)
  const names = results.map(r => r.name).sort()
  if (!count || results.length !== count || new Set(names).size !== count ||
      results.some(r => typeof r.name !== "string" || !r.name.trim() || typeof r.matched !== "boolean")) {
    throw Error("Missing or duplicate Apron checks")
  }
  const run = await Effect.runPromise(evaluate(results, suiteName))
  const failed = run.cases.filter(row => row.error || row.ungraded || row.observations.length !== 1 ||
    row.observations[0].kind !== "score" || row.observations[0].score !== 1).map(row => row.case)
  if (run.suite !== suiteName || !same(run.cases.map(row => row.case).sort(), names)) throw Error("Incomplete Smithers run")
  return { suite: run.suite, passed: results.length - failed.length, total: results.length, failed, ok: !failed.length }
}
const controlDelivery = { broadcastFirst: ["101"], replyFirst: ["101"], pending: [], room: "general" }

if (import.meta.main) {
  const [arg] = process.argv.slice(2)
  if (arg === "--inputs") console.log(JSON.stringify({ session, scenarios: inputs }, null, 2))
  else if (!arg || arg === "--self-test") {
    const { default: assert } = await import("node:assert/strict")
    await assert.rejects(score([]), /Missing or duplicate/)
    await assert.rejects(score(Array(41).fill({ name: "same", matched: true })), /Missing or duplicate/)
    const result = await grade(control())
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal((await grade({})).passed, 0)
    for (const [name, breakIt] of [
      ["native-process", c => c.native.images.push("Electron Framework")],
      ["desktop-controls", c => c.native.windows[0].children.push("AXWebArea")],
      ["auth-barrier", c => c.signIn.beforeServer.push(c.send)],
      ["delivery-order", c => c.delivery.replyFirst.push("101")],
      ["capability-replacement", c => c.capabilities.core.push("edit")],
      ["reconnect-boundary", c => c.recovery.history.params.after = "9"],
      ["desktop-isolation", c => c.desktop.otherServer.push("unsent")],
      ["safe-rendering", c => c.desktop.remoteFetches.push("blocked")],
      [inputs[0].name, c => c.projections[inputs[0].name].pop()],
    ]) {
      const invalid = control()
      breakIt(invalid)
      assert.deepEqual((await grade(invalid)).failed, [name])
    }
    console.log("Synthetic control only", result, "Empty capture and nine mutants rejected")
  } else {
    const result = await grade(JSON.parse(readFileSync(arg,"utf8")))
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.ok ? 0 : 1
  }
}
