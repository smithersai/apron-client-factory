import assert from "node:assert/strict"
import test from "node:test"
import { checkReplay, prepareReplay } from "../history/software-factory/property-replay.mjs"

test("empty and fabricated property suites fail before Relay starts", () => {
  assert.throws(() => prepareReplay([]), /Empty replay suite/)
  for (const values of [[], [256], [-1], [0.1], { passed: 95 }])
    assert.throws(() => prepareReplay([[1], values]), /case 1/)
})

test("Relay must return a real observation for every event", () => {
  const runs = prepareReplay([[2, 0, 2]])
  const messages = [{ message_id: "1" }, { message_id: "3" }]
  const rows = [
    {}, {}, {}, {}, {},
    { rooms: [{ room_id: "ops", messages }], inbox: [messages[1]] },
    { room_id: "ops", after: "3", before: "300" },
    { request: { room_id: "ops", body: { text: "draft 3" } } },
  ]
  assert.deepEqual(checkReplay(runs, rows), [[["1", "3"], rows[6], "draft 3"]])
  assert.throws(() => checkReplay(runs, { passed: 1 }), /Missing replay evidence/)
  assert.throws(() => checkReplay(runs, rows.slice(1)), /Wrong replay event count/)
  assert.throws(() => checkReplay(runs, [...rows, {}]), /Wrong replay event count/)
  rows[5].inbox = messages
  assert.throws(() => checkReplay(runs, rows), /deep-equal/)
})
