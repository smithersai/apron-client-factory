// Headless Relay host for checking the generated Rust core against a real Apron server without AppKit.
// The core is replayed from factory/records and driven over its C ABI. The server is any `aprond` binary.
// Only the host is a stand-in: Relay below follows consume:, request:, flush: and send: in clients/support/window.m.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { connect as dial, createServer } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { sha256 } from "../software-factory/cache.mjs"
import { runFactory } from "../software-factory/engine.mjs"
import { editProduct, loadProduct } from "../software-factory/prompts.mjs"

export const root = fileURLToPath(new URL("../..", import.meta.url))
export const PROTOCOL = 11
const WAIT_MS = 10_000

// Replay the seven pinned records, then compile exactly those bytes with the locked serde_json.
export async function buildRustCore(outDir) {
  const run = await runFactory({
    product: editProduct(loadProduct(join(root, "factory/product.json")), { language: "rust" }),
    mode: "replay",
    seedDir: join(root, "factory/records"),
    expectedSeedDigest: readFileSync(join(root, "factory/records.sha256"), "utf8").trim(),
    outDir: join(outDir, "replay"),
  })
  assert.deepEqual([run.hits, run.misses, run.tokens], [7, 0, 0])
  const crate = join(outDir, "crate")
  mkdirSync(join(crate, "src"), { recursive: true })
  for (const name of ["Cargo.toml", "Cargo.lock"]) copyFileSync(join(root, "clients/rust", name), join(crate, name))
  const sources = run.steps.filter((step) => step.path.startsWith("src/"))
  for (const step of sources) {
    const bytes = readFileSync(join(run.workDir, step.path))
    assert.equal(sha256(bytes), step.sha256, "Replayed module changed: " + step.path)
    writeFileSync(join(crate, step.path), bytes)
  }
  const target = join(outDir, "target")
  execFileSync("cargo", ["build", "-j2", "--release", "--locked", "--offline", "--quiet", "--manifest-path", join(crate, "Cargo.toml")], {
    env: { ...process.env, CARGO_TARGET_DIR: target, RUSTFLAGS: `-Adead_code --remap-path-prefix=${outDir}=/build` },
    stdio: "inherit",
  })
  const driver = join(outDir, "relay-replay")
  execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", join(root, "history/aprond/replay.c"),
    join(target, "release/librelay.a"), "-lpthread", "-ldl", "-lm", "-o", driver], { stdio: "inherit" })
  return { driver, modules: Object.fromEntries(sources.map((step) => [step.path, step.sha256])) }
}

// The flags the --server option of software-factory/interop.mjs uses: loopback only, fresh database. It also
// passes --client-url, which older servers reject. That only affects browsers, so it is left out here.
export async function startAprond(binary, parent) {
  const dir = mkdtempSync(join(parent, "aprond-"))
  const probe = createServer().listen(0, "127.0.0.1")
  await once(probe, "listening")
  const { port } = probe.address()
  await new Promise((done) => probe.close(done))
  const child = spawn(binary, [`--addr=127.0.0.1:${port}`, "--store=sqlite:interop.db", "--upload.dir=uploads"], {
    cwd: dir,
    env: { HOME: dir, PATH: "/usr/bin:/bin" },
    stdio: ["ignore", "ignore", "pipe"],
  })
  let log = ""
  child.stderr.on("data", (chunk) => { log += chunk })
  const exited = once(child, "exit")
  const listening = () => new Promise((done) => {
    const socket = dial(port, "127.0.0.1")
    socket.once("connect", () => { socket.destroy(); done(true) })
    socket.once("error", () => done(false))
  })
  const deadline = Date.now() + WAIT_MS
  while (!(await listening())) {
    if (child.exitCode !== null || Date.now() > deadline) throw Error("aprond did not start: " + log)
    await delay(20)
  }
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    // What the server durably logged, read independently of anything it sent.
    records() {
      const db = new DatabaseSync(join(dir, "interop.db"), { readOnly: true })
      try {
        return db.prepare("SELECT value FROM entries WHERE kind='record' ORDER BY id").all()
          .map((row) => JSON.parse(Buffer.from(row.value)).raw)
      } finally {
        db.close()
      }
    },
    async stop() {
      child.kill()
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000)
      await exited
      clearTimeout(timer)
    },
  }
}

export class RequestError extends Error {
  constructor(method, error) {
    super(`${method}: ${error.message}`)
    this.code = error.code
    this.named = "name" in error
  }
}

export class Relay {
  // tamper maps one received frame to the frames the client sees. keepProfiles turns on currentProfiles.
  constructor({ driver, url, name, tamper = (frame) => [frame], keepProfiles = false }) {
    Object.assign(this, { url, name, tamper, keepProfiles, status: "Disconnected", identity: "", caps: [], state: { rooms: [], inbox: [] }, sent: [] })
    this.profiles = new Map()
    this.core = spawn(driver, [], { stdio: ["pipe", "pipe", "inherit"] })
    this.replies = createInterface({ input: this.core.stdout })[Symbol.asyncIterator]()
    this.pending = new Map()
    this.recovering = new Map()
    this.buffered = new Map()
    this.resolved = []
    this.waiters = new Set()
    this.work = Promise.resolve()
  }

  async event(value) {
    this.core.stdin.write(JSON.stringify(value) + "\n")
    const { value: line, done } = await this.replies.next()
    if (done) throw Error("Generated core exited")
    const reply = JSON.parse(line)
    if (reply.rooms) this.state = reply
    return reply
  }

  // Everything that touches the core or the session runs in arrival order, like the host's main queue.
  serial(task) {
    const run = this.work.then(task)
    this.work = run.then(() => {}, (error) => this.fail(error))
    return run
  }

  fail(error) {
    this.failure ??= error
    this.notify()
  }

  notify() {
    for (const check of this.waiters) check()
  }

  async until(label, ready) {
    let timer, check
    try {
      await new Promise((done, reject) => {
        timer = setTimeout(() => reject(Error(`${this.name} timed out waiting for ${label}. Status: ${this.status}`)), WAIT_MS)
        check = () => {
          if (this.failure) reject(this.failure)
          else if (ready(this)) done()
        }
        this.waiters.add(check)
        check()
      })
    } finally {
      clearTimeout(timer)
      this.waiters.delete(check)
    }
  }

  async connect() {
    this.status = "Connecting"
    this.socket = new WebSocket(this.url)
    this.socket.onmessage = ({ data }) => {
      for (const frame of this.tamper(JSON.parse(data))) this.serial(() => this.consume(frame)).catch(() => {})
    }
    this.socket.onclose = () => this.fail(Error(`${this.name} lost its connection`))
    await this.until("sign-in and history", () =>
      this.refused || (this.identity && !this.awaitingRooms && !this.recovering.size))
    return this
  }

  request(method, params) {
    const id = `${this.name}-${this.sent.length + 1}`
    const frame = { id, method, params }
    this.sent.push(frame)
    const answer = new Promise((resolve, reject) => this.pending.set(id, { method, params, resolve, reject }))
    answer.catch(() => {})
    this.socket.send(JSON.stringify(frame))
    return answer
  }

  refuse(status) {
    this.status = status
    this.refused = true
    this.socket.onmessage = this.socket.onclose = null
    this.socket.close()
  }

  async consume(frame) {
    if (this.refused) return
    const { method, params = {}, result = {} } = frame
    if (method === "server") {
      this.caps = params.capabilities ?? []
      if (params.apron !== PROTOCOL) this.refuse("Requires Apron v" + PROTOCOL)
      else if (!params.auth?.includes("guest")) this.refuse("Requested sign-in method is unavailable.")
      else if (!this.identity) this.request("auth", { scheme: "guest", name: this.name })
      return this.notify()
    }
    const asked = this.pending.get(frame.id)
    if (frame.id && !asked) return
    this.pending.delete(frame.id)
    if (frame.error) {
      this.status = `${asked?.method} failed`
      asked?.reject(new RequestError(asked.method, frame.error))
      return this.notify()
    }
    if (asked?.method === "auth") {
      if (!result.you?.user_id) {
        this.refuse("Authentication failed.")
        return this.notify()
      }
      this.identity = result.you.user_id
      this.status = "Connected"
      this.awaitingRooms = true
      await this.event({ user: this.identity, resolved: this.resolved })
      this.request("room_list", { members: true })
    }
    if (!this.identity) return
    if (asked?.method === "room_list") {
      this.awaitingRooms = false
      for (const { room_id, latest_log_id } of result.joined ?? []) {
        this.recovering.set(room_id, latest_log_id)
        this.request("history", { room_id, before: latest_log_id, limit: 200 })
      }
    }
    // Live records wait until the history of their room is in.
    if ((this.awaitingRooms || this.recovering.has(params.room_id)) && (method === "message" || method === "reactions")) {
      this.buffered.set(params.room_id, [...(this.buffered.get(params.room_id) ?? []), frame])
      return
    }
    await this.event({ frame })
    if (this.keepProfiles) for (const item of currentProfiles(this.profiles, frame)) await this.event({ frame: item })
    if (asked?.method === "history") {
      const { room_id } = asked.params
      const head = BigInt(this.recovering.get(room_id))
      for (const live of this.buffered.get(room_id) ?? []) {
        if (BigInt(live.params.log_id) > head) await this.event({ frame: live })
      }
      this.buffered.delete(room_id)
      this.recovering.delete(room_id)
    }
    asked?.resolve(result)
    this.notify()
  }

  // The generated composer builds the request, so its shape is checked by the server, not by this file.
  async send(text, { mode = "", target = "", room = "general" } = {}) {
    const { request } = await this.serial(() => this.event({ compose: text, mode, target, room }))
    const { message_id } = await this.request("message", request)
    this.resolved = [...new Set([...this.resolved, message_id])]
    await this.serial(() => this.event({ resolved: this.resolved }))
    return message_id
  }

  // The server answers on the same connection it broadcasts on, so every earlier record has been applied.
  async sync() {
    await this.request("me", {})
    await this.work
  }

  room(id = "general") {
    return this.state.rooms.find((item) => item.room_id === id)
  }

  messages() {
    return this.room()?.messages ?? []
  }

  // The names the Members label shows, chosen as draw: does in clients/support/window.m.
  members() {
    return (this.room()?.members ?? []).map((user) => user.name || user.user_id)
  }

  async close() {
    if (this.socket) this.socket.onclose = this.socket.onmessage = null
    this.socket?.close()
    await this.work
    const exited = once(this.core, "exit")
    this.core.stdin.end()
    await exited
  }
}

// Apron v11 sends current profiles in users, user.new, user.you and me results, all of which the pinned core
// ignores. It does merge the recorded names in memberships, which v11 forbids. This keeps one current profile
// per user and restates them in the flat user frame the core accepts, after anything that may have changed them.
export function currentProfiles(profiles, { method, params, result }) {
  const set = params ?? result ?? {}
  const current = [...(set.users ?? []), set.you, method === "user" ? set.new : undefined].filter((user) => user?.user_id)
  for (const user of current) profiles.set(user.user_id, { ...profiles.get(user.user_id), ...user })
  if (!current.length && !set.memberships) return []
  return [...profiles.values()].map((user) => ({ method: "user", params: user }))
}

const newer = (a, b) => !b || BigInt(a.log_id) > BigInt(b.log_id)

// Compare a client projection with the server's own log. Every returned string names one wrong field.
export function audit(messages, records) {
  const expected = new Map()
  const reactions = new Map()
  for (const raw of records) {
    if (!raw.message_id) continue
    if (raw.reactions) {
      for (const { from, emojis } of raw.reactions) {
        const key = JSON.stringify([raw.message_id, from.user_id])
        if (newer(raw, reactions.get(key))) reactions.set(key, { ...raw, user: from.user_id, emojis })
      }
    } else if (newer(raw, expected.get(raw.message_id))) expected.set(raw.message_id, raw)
  }
  const view = (message, reacted) => ({
    log_id: message.log_id,
    room_id: message.room_id,
    author: message.from?.user_id,
    text: message.body?.text,
    reply_to: message.reply_to?.message_id,
    deleted: message.deleted === true,
    reactions: message.deleted ? [] : reacted,
  })
  const shown = new Map(messages.map((message) => [message.message_id,
    view(message, (message.reactions ?? []).flatMap(({ emoji, user_ids }) => user_ids.map((id) => id + emoji)).sort())]))
  const problems = []
  const order = [...expected.keys()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
  order.forEach((id, index) => {
    const reacted = [...reactions.values()].filter((item) => item.message_id === id)
    const want = view(expected.get(id), reacted.flatMap((item) => item.emojis.map((emoji) => item.user + emoji)).sort())
    const got = shown.get(id)
    if (!got) return problems.push(`message ${index + 1} missing`)
    for (const key of Object.keys(want)) {
      if (JSON.stringify(got[key]) !== JSON.stringify(want[key])) problems.push(`message ${index + 1} ${key}`)
    }
  })
  for (const id of shown.keys()) if (!expected.has(id)) problems.push("message not in the server log")
  return problems
}

// Log IDs are server timestamps. Replace each with its rank so two runs can be compared byte for byte.
export function canonical(value) {
  const isId = (key) => key === "log_id" || key === "message_id" || key.endsWith("_log_id") || key === "before"
  const ids = new Set()
  JSON.stringify(value, (key, item) => {
    if (isId(key) && typeof item === "string") ids.add(item)
    return item
  })
  const rank = new Map([...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).map((id, index) => [id, "log-" + (index + 1)]))
  return JSON.parse(JSON.stringify(value, (key, item) => (isId(key) && typeof item === "string" ? rank.get(item) : item)))
}
