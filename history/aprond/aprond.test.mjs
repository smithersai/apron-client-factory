// The generated Rust core against a real apron-server-go, over loopback WebSockets. See README.md for setup.
// APROND       aprond built from the commit in pin.json (required)
// APROND_NEXT  aprond built from another commit that should still behave the same (optional)
// APROND_OLD   aprond built from a commit before Apron v11 (optional)
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test, { before } from "node:test"
import { sha256 } from "../software-factory/cache.mjs"
import { startLoopbackApronServer } from "../software-factory/loopback-server.mjs"
import { audit, buildRustCore, canonical, PROTOCOL, Relay, root, startAprond } from "./relay.mjs"

const aprond = process.env.APROND
if (!aprond || !existsSync(aprond)) throw Error("Set APROND to an aprond binary. See history/aprond/README.md")
const RUNS = 5
const pin = JSON.parse(readFileSync(new URL("pin.json", import.meta.url)))
const golden = JSON.parse(readFileSync(new URL("exchange.json", import.meta.url)))
const base = join(root, ".vibe/aprond")
let scratch, driver

before(async () => {
  mkdirSync(base, { recursive: true })
  scratch = mkdtempSync(join(base, "run-"))
  const core = await buildRustCore(scratch)
  driver = core.driver
  console.log(JSON.stringify({ scratch, aprondSha256: sha256(readFileSync(aprond)), coreModules: core.modules }))
})

async function withServer(server, body) {
  const clients = []
  const enter = (name, options = {}) => {
    const client = new Relay({ driver, url: server.url, name, ...options })
    clients.push(client)
    return client.connect()
  }
  try {
    return await body({ enter, server })
  } finally {
    for (const client of clients) await client.close()
    await (server.stop ?? server.close).call(server)
  }
}
const withAprond = async (body, binary = aprond) => withServer(await startAprond(binary, scratch), body)

// Ada and Bo talk while both are online. Cy joins afterwards and sees only history.
function exchange({ bo: tamperBo, cy: tamperCy, binary } = {}) {
  return withAprond(async ({ enter, server }) => {
    const ada = await enter("Ada")
    const bo = await enter("Bo", { tamper: tamperBo })
    const first = await ada.send("Is this thread live?")
    await bo.send("Yes, reading you in Relay.", { mode: "Reply", target: first })
    await bo.request("reactions", { message_id: first, emojis: ["👍"] })
    await ada.send("Is this thread still live?", { mode: "Edit", target: first })
    const mistake = await ada.send("Remove me")
    await ada.request("message", { room_id: "general", message_id: mistake, deleted: true })
    for (const client of [ada, bo]) await client.sync()
    const cy = await enter("Cy", { tamper: tamperCy })
    const clients = { ada, bo, cy }
    const records = server.records()
    const each = (pick) => Object.fromEntries(Object.entries(clients).map(([name, client]) => [name, pick(client)]))
    return {
      problems: each((client) => audit(client.messages(), records)),
      raw: { sent: each((client) => client.sent), records, messages: each((client) => client.messages()),
        inbox: each((client) => client.state.inbox.map(({ message_id }) => ({ message_id }))) },
    }
  }, binary)
}

const digest = (value) => sha256(JSON.stringify(value))
const clean = { ada: [], bo: [], cy: [] }

test("the brief, the native host and the server agree on one protocol version", async () => {
  assert.equal(JSON.parse(readFileSync(join(root, "factory/product.json"))).protocol, "apron-v" + pin.protocol)
  assert.equal(PROTOCOL, pin.protocol)
  const source = readFileSync(join(root, pin.host.file), "utf8")
  const methods = source.slice(source.indexOf(pin.host.from), source.indexOf(pin.host.to))
  assert.equal(/params\[@"apron"\] isEqual:@(\d+)\]/.exec(methods)?.[1], String(pin.protocol))
  assert.equal(sha256(methods), pin.host.sha256,
    `${pin.host.file} changed. Bring Relay in relay.mjs in line with it, then update host.sha256 in pin.json`)
  await withAprond(async ({ enter }) => {
    let greeting
    await enter("Ada", { tamper: (frame) => (frame.method === "server" && (greeting = frame.params), [frame]) })
    assert.equal(greeting.apron, pin.protocol)
    for (const capability of ["rooms", "history", "edit", "reactions"]) assert.ok(greeting.capabilities.includes(capability))
  })
})

test("live and cold clients agree with the server's own log and the recorded exchange", async () => {
  const { problems, raw } = await exchange()
  assert.deepEqual(problems, clean)
  assert.deepEqual(raw.messages.bo, raw.messages.ada)
  assert.deepEqual(raw.messages.cy, raw.messages.ada)
  const observed = canonical(raw)
  if (process.env.UPDATE_EXCHANGE) writeFileSync(new URL("exchange.json", import.meta.url), JSON.stringify(observed, null, 2) + "\n")
  else assert.deepEqual(observed, golden)
})

test("requests the server refuses change neither the clients nor the log", async () => {
  await withAprond(async ({ enter, server }) => {
    const ada = await enter("Ada")
    const bo = await enter("Bo")
    const first = await ada.send("Mine")
    await bo.sync()
    const snapshot = () => JSON.stringify([server.records(), ada.state, bo.state])
    const initial = snapshot()
    // window.m looks for error.name "denied", which v11 does not define and aprond does not send.
    await assert.rejects(bo.send("Forged", { mode: "Edit", target: first }), { code: -32001, named: false })
    await assert.rejects(bo.request("message", { room_id: "general", message_id: first, deleted: true }), { code: -32001 })
    await assert.rejects(bo.send(""), { code: -32602 })
    await assert.rejects(bo.send("Lost", { room: "nowhere" }), { code: -32602 })
    await assert.rejects(bo.request("history", { room_id: "general", before: "9".repeat(18) }), { code: -32602 })
    for (const client of [ada, bo]) await client.sync()
    assert.equal(snapshot(), initial)
    assert.deepEqual(audit(bo.messages(), server.records()), [])
  })
})

test("wrong data between the server and the core is reported by message and field", async (t) => {
  const isMessage = (frame, check) => frame.method === "message" && check(frame.params)
  const edited = (params) => params.body?.text.includes("still")
  const change = (check, edit) => (frame) => {
    if (!isMessage(frame, check)) return [frame]
    const copy = structuredClone(frame)
    edit(copy.params)
    return [copy]
  }
  const drop = (check) => (frame) => (isMessage(frame, check) ? [] : [frame])
  const cases = {
    "altered text": [change(edited, (p) => { p.body.text = "Is this thread dead?" }), ["message 1 text"]],
    "another author": [change(edited, (p) => { p.from = { user_id: "guest_9", name: "Ada" } }), ["message 1 author"]],
    "another room": [change(edited, (p) => { p.room_id = "ops" }), ["message 1 missing"]],
    "stale edit": [change(edited, (p) => { p.log_id = p.message_id }), ["message 1 log_id", "message 1 text"]],
    "lost edit": [drop(edited), ["message 1 log_id", "message 1 text"]],
    "lost reply link": [change((p) => p.reply_to, (p) => { delete p.reply_to }), ["message 2 reply_to"]],
    "lost deletion": [drop((p) => p.deleted), ["message 3 log_id", "message 3 text", "message 3 deleted"]],
    "other reaction": [(frame) => {
      if (frame.method !== "reactions") return [frame]
      const copy = structuredClone(frame)
      copy.params.reactions[0].emojis = ["👎"]
      return [copy]
    }, ["message 1 reactions"]],
    "invented message": [(frame) => (isMessage(frame, (p) => p.reply_to)
      ? [frame, { method: "message", params: { ...frame.params, message_id: "1", log_id: "1" } }] : [frame]), ["message not in the server log"]],
  }
  for (const [name, [bo, expected]] of Object.entries(cases)) {
    await t.test(name, async () => assert.deepEqual((await exchange({ bo })).problems, { ...clean, bo: expected }))
  }
  await t.test("lost edit in a history page", async () => {
    const cy = (frame) => {
      if (!frame.result?.messages) return [frame]
      return [{ ...frame, result: { ...frame.result, messages: frame.result.messages.filter((item) => !edited(item)) } }]
    }
    assert.deepEqual((await exchange({ cy })).problems, { ...clean, cy: ["message 1 log_id", "message 1 text"] })
  })
  // The protocol allows these, so none of them may be reported.
  let held
  const harmless = {
    "duplicate frames": (frame) => (frame.id || frame.method === "server" ? [frame] : [frame, frame]),
    "unknown fields": (frame) => [{ ...frame, jsonrpc: "2.0", ...(frame.params && { params: { ...frame.params, later: { a: 1 } } }) }],
    "an edit that overtakes its original": (frame) => {
      if (isMessage(frame, (p) => p.from.user_id === "guest_1" && !p.prev_log_id && !held)) return (held = frame, [])
      return isMessage(frame, edited) ? [frame, held] : [frame]
    },
  }
  for (const [name, bo] of Object.entries(harmless)) {
    await t.test("harmless: " + name, async () => assert.deepEqual((await exchange({ bo })).problems, clean))
  }
})

test("another protocol version is refused before anything is sent", async (t) => {
  const refused = async (binary, tamper) => withAprond(async ({ enter, server }) => {
    const initial = server.records()
    const ada = await enter("Ada", { tamper })
    assert.equal(ada.status, "Requires Apron v11")
    assert.deepEqual(ada.sent, [])
    assert.deepEqual(ada.state, { rooms: [], inbox: [] })
    assert.deepEqual(server.records(), initial)
  }, binary)
  for (const apron of [10, 12, "11", undefined]) {
    await t.test(`a greeting with apron ${JSON.stringify(apron)}`, () => refused(aprond, (frame) =>
      [frame.method === "server" ? { ...frame, params: { ...frame.params, apron } } : frame]))
  }
  await t.test("a real server from before v11", { skip: !process.env.APROND_OLD && "APROND_OLD is not set" }, () =>
    refused(process.env.APROND_OLD))
})

test("another server revision produces the recorded exchange", { skip: !process.env.APROND_NEXT && "APROND_NEXT is not set" }, async () => {
  assert.notEqual(sha256(readFileSync(process.env.APROND_NEXT)), sha256(readFileSync(aprond)), "APROND_NEXT is the pinned binary")
  const { problems, raw } = await exchange({ binary: process.env.APROND_NEXT })
  assert.deepEqual(problems, clean)
  assert.deepEqual(canonical(raw), golden)
})

test(`${RUNS} runs on fresh servers and cores give one digest`, async () => {
  const runs = []
  const start = performance.now()
  for (let i = 0; i < RUNS; i++) runs.push((await exchange()).raw)
  const digests = new Set(runs.map((raw) => digest(canonical(raw))))
  console.log(JSON.stringify({ runs: RUNS, canonical: [...digests], msPerRun: Math.round((performance.now() - start) / RUNS) }))
  assert.deepEqual([...digests], [digest(golden)])
  // Log IDs are timestamps, so equal raw digests would mean the runs were not independent.
  assert.equal(new Set(runs.map(digest)).size, RUNS)
})

// These two describe today's behavior. When one fails because the client or the stand-in improved, delete it.
test("known gap: the pinned core shows outdated member names unless current profiles are restated", async () => {
  const names = (keepProfiles) => withAprond(async ({ enter }) => {
    const ada = await enter("Ada", { keepProfiles })
    const bo = await enter("Bo", { keepProfiles })
    await ada.request("me", { name: "Ada L" })
    await bo.sync()
    const soon = await enter("Cy", { keepProfiles })
    // The host asks for 200 records, so after 200 more the join records are out of its reach.
    for (let i = 0; i < 200; i++) await ada.request("message", { room_id: "general", body: { text: "Note " + i } })
    const late = await enter("Di", { keepProfiles })
    return { renamed: ada.members(), online: bo.members().slice(0, 1), soon: soon.members().slice(0, 1), late: late.members() }
  })
  assert.deepEqual(await names(false), {
    renamed: ["Ada", "Bo", "Cy", "Di"], online: ["Ada"], soon: ["Ada"], late: ["guest_1", "guest_2", "guest_3", "Di"],
  })
  assert.deepEqual(await names(true), {
    renamed: ["Ada L", "Bo", "Cy", "Di"], online: ["Ada L"], soon: ["Ada L"], late: ["Ada L", "Bo", "Cy", "Di"],
  })
})

test("known gap: the loopback server used in CI accepts what aprond refuses", async () => {
  await withServer(await startLoopbackApronServer(), async ({ enter }) => {
    const ada = await enter("Ada")
    const bo = await enter("Bo")
    const first = await ada.send("Mine")
    assert.ok(await bo.send("Forged", { mode: "Edit", target: first }))
    assert.ok(await bo.send(""))
    assert.ok(await bo.send("Lost", { room: "nowhere" }))
    assert.ok(bo.caps.includes("reactions"))
    await assert.rejects(bo.request("reactions", { message_id: first, emojis: ["👍"] }), { code: -32601 })
  })
})
