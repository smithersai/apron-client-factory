import assert from "node:assert/strict"

export function prepareReplay(vectors) {
  assert(Array.isArray(vectors) && vectors.length, "Empty replay suite")
  return vectors.map((values, index) => {
    assert(Array.isArray(values) && values.length && values.every((n) => Number.isInteger(n) && n >= 0 && n <= 255),
      "Expected a nonempty byte sequence for replay case " + index)
    const ids = values.map((n) => String(n + 1))
    const events = ids.map((id) => ({
      frame: {
        method: "message",
        params: { room_id: "ops", message_id: id, log_id: id, body: { text: id }, from: { user_id: "peer" } },
      },
    }))
    const sorted = [...new Set(ids)].sort((a, b) => Number(a) - Number(b))
    const cursor = String(values[0])
    const draft = "draft " + ids[0]
    return {
      input: [
        { reset: true, user: "self" },
        ...events,
        events[0],
        { resolved: [sorted[0]] },
        { bounds: { room: "ops", cursor, head: "300" } },
        { compose: draft, room: "ops" },
      ],
      expected: {
        sorted,
        remaining: sorted.slice(1),
        bounds: { room_id: "ops", after: String(+cursor + 1), before: "300" },
        request: { room_id: "ops", body: { text: draft } },
      },
    }
  })
}

export function checkReplay(runs, rows) {
  let end = 0
  assert(runs.length > 0 && Array.isArray(rows), "Missing replay evidence")
  assert.equal(rows.length, runs.reduce((total, run) => total + run.input.length, 0), "Wrong replay event count")
  return runs.map(({ input, expected }) => {
    end += input.length
    const state = rows[end - 3]
    assert.equal(state.rooms.length, 1)
    const ids = state.rooms[0].messages.map((m) => m.message_id)
    assert.deepEqual(ids, expected.sorted)
    assert.equal(state.rooms[0].room_id, "ops")
    assert.deepEqual(rows[end - 2], expected.bounds)
    assert.deepEqual(rows[end - 1].request, expected.request)
    assert.deepEqual(state.inbox.map((m) => m.message_id), expected.remaining)
    return [ids, rows[end - 2], rows[end - 1].request.body.text]
  })
}
