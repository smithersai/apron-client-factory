// Trusted observer code. Never mount the oracle, corpus or expected states inside a lane.
import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema } from "effect"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { executable, invokeAsync } from "../native/replay.mjs"

const byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))
const inputs = Arbitrary.schema(Schema.Array(byte))
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
export const corpus = JSON.parse(readFileSync(new URL("./corpus.json", import.meta.url)))
export const seed = 314159
export function fuzz(property, options = { seed, executions: 128 }) {
  return Effect.runPromise(Fuzz.run(inputs, property, options))
}
export async function cases() {
  const vectors = corpus.slice()
  const run = await fuzz((values) => {
    if (values.length) vectors.push(values.slice(0, 12))
    return true
  })
  assert.equal(run._tag, "Passed")
  assert.ok(vectors.length >= 40)
  return vectors
}

// Public protocol events with independently computed outcomes.
function sequence(values) {
  const ids = values.map((n) => String(n + 1))
  const events = ids.map((id) => ({
    frame: {
      method: "message",
      params: { room_id: "ops", message_id: id, log_id: id, body: { text: id }, from: { user_id: "peer" } }
    }
  }))
  const sorted = [...new Set(ids)].sort((a, b) => Number(a) - Number(b))
  const cursor = String(values[0])
  const draft = "draft " + ids[0]
  return {
    input: [{ reset: true, user: "self" }, ...events, events[0], { resolved: [sorted[0]] }, {
      bounds: { room: "ops", cursor, head: "300" }
    }, { compose: draft, room: "ops" }],
    expected: {
      sorted,
      remaining: sorted.slice(1),
      bounds: { room_id: "ops", after: String(+cursor + 1), before: "300" },
      request: { room_id: "ops", body: { text: draft } }
    }
  }
}
export async function nativeProperties(root, expected) {
  const runs = (await cases()).map(sequence), events = runs.flatMap((r) => r.input)
  const observations = {}
  await Promise.all(["Harbor", "Relay"].map(async app=>{
    const hash = () => digest(readFileSync(executable(app, root)))
    assert.equal(hash(), expected[app])
    const start = performance.now()
    const rows = await invokeAsync(app, events, root)
    const ms = performance.now() - start
    assert.ok(ms < 15000, "15s replay budget exceeded")
    assert.deepEqual(await invokeAsync(app, events, root), rows, "replay changed after restart")
    assert.equal(hash(), expected[app])
    let end = 0
    const transcript = runs.map(({ input, expected }) => {
      end += input.length
      const state = rows[end - 3]
      assert.equal(state.rooms.length, 1)
      const ids = state.rooms[0].messages.map((m) => m.message_id)
      assert.deepEqual(ids, expected.sorted)
      assert.equal(state.rooms[0].room_id, "ops")
      assert.deepEqual(rows[end - 2], expected.bounds)
      assert.deepEqual(rows[end - 1].request, expected.request)
      if (app === "Relay") assert.deepEqual(state.inbox.map((m) => m.message_id), expected.remaining)
      return [ids, rows[end - 2], rows[end - 1].request.body.text]
    })
    observations[app] = {
      ms,
      executable: hash(),
      projection: digest(
        JSON.stringify(transcript.map(([ids, bounds, text]) => [ids, bounds.after, bounds.before, text]))
      )
    }
  }))
  assert.equal(observations.Harbor.projection, observations.Relay.projection)
  return { seed, cases: runs.length, events: events.length, observations }
}
