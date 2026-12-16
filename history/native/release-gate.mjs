// Called with in-process results only. Never accept a candidate's score file.
import assert from "node:assert/strict"
import { seed } from "../factory/hidden.mjs"

export function requireReviewedChecks(score, properties, binaries) {
  const perfect = (total, suite = "apron-desktop-v11") => ({ suite, passed: total, total, ok: true, failed: [] })
  const paired = "apron-custom-v11"
  assert.deepEqual(score, {
    ...perfect(92, paired),
    assessment: "reviewed-client-integration",
    groups: { baseline: perfect(41), custom: perfect(41), delta: perfect(10, paired) }
  }, "Missing or failed paired checks")
  // The pinned corpus and dependency lock produce exactly this many cases.
  assert.equal(properties.seed, seed)
  assert.equal(properties.cases, 95)
  assert.equal(properties.events, 1127)
  for (const app of ["Harbor", "Relay"]) {
    const row = properties.observations[app]
    assert.match(row.executable, /^[0-9a-f]{64}$/)
    assert.equal(row.executable, binaries[app])
    assert.match(row.projection, /^[0-9a-f]{64}$/)
    assert.ok(Number.isFinite(row.ms) && row.ms > 0 && row.ms < 15000)
  }
  const { Harbor, Relay } = properties.observations
  assert.notEqual(Harbor.executable, Relay.executable)
  assert.equal(Harbor.projection, Relay.projection)
}
