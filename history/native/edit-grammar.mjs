import assert from "node:assert/strict"
// The model edits four feature briefs. Preserve the other six and all references
// byte for byte. The paired grader still checks both sources of possible copying.
export const sections = ["rooms", "integration", "composer", "contracts"]
export const fields = ["tests", "implement", "docs"]
export function editInput(task) {
  const [assignment, body] = task.split("\n")
  const original = JSON.parse(body)
  const active = original.filter((r) => sections.includes(r.name))
  assert.equal(active.length, sections.length)
  return assignment + "\nOriginal product requirements to change:\n" +
    active.map((r) => r.name + "\n" + r.docs + "\n" + r.tests + "\n" + r.implement).join("\n\n")
}
export const editFormat =
  "Write a compact JSON object of prompt replacements, in this order: rooms, integration, composer, contracts. This app has NO sidebar. It is a cross-room unread inbox with local D resolution, not a conventional chat window. For each, write tests first, implement next, docs last. Write specific, new engineering tasks in the imperative for Rust. Each field must name the feature being built and cover its new keyboard workflow. Mention Cargo.toml and AppKit in integration, reply and Escape in composer, inbox in rooms and Rust in contracts. The host expands these edits into the full JSON array. Never copy old sentences. Begin with tests for the unified unread inbox across three rooms. Each rooms field must mention inbox. Include keyboard targets J and K. Every integration field must mention Rust, AppKit, Cargo.toml. Write each field as an imperative to a Rust engineer building this keyboard-focused triage client. Require offline test cases beyond the original client."
export function editGrammar() {
  const object = (keys) =>
    keys.map((key, i) =>
      JSON.stringify((i ? "," : "{") + JSON.stringify(key) + ":") +
      (keys === sections ? " brief" : " sentence")
    ).join(" ") + " \"}\""
  return "root ::= " + object(sections) + "\nbrief ::= " + object(fields) + "\n" +
    String.raw`sentence ::= "\"" [^"\\\x00-\x1F]{90,420} "\""` + "\n"
}
export function expandEdit(features, text) {
  const changes = JSON.parse(text)
  assert.deepEqual(Object.keys(changes).sort(), sections.toSorted())
  for (const row of Object.values(changes)) {
    assert.deepEqual(Object.keys(row).sort(), fields.toSorted())
    for (const field of fields) assert.equal(typeof row[field], "string")
  }
  return JSON.stringify(features.map((row) => ({ ...row, ...changes[row.name] })))
}
