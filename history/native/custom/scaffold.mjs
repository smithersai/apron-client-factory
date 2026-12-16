// Source-only scaffold. Build inputs are enumerated, data is validated before
// encoding, and the local model has no compiler access or file-writing tools.
import assert from "node:assert/strict"
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { sha } from "../provenance.mjs"
import { validate } from "./design.mjs"
const names = "accounts composer contracts integration mutations presentation recovery rooms timeline transport".split(
  " "
)
const files = [
  "clients/build.sh",
  "clients/generation.json",
  "clients/support/main.c",
  "clients/support/window.m",
  "clients/support/window.h",
  "clients/rust/Cargo.toml",
  "clients/rust/Cargo.lock",
  "history/native/observe.m",
  "history/native/observe.sh",
  ...names.flatMap((n) => ["clients/swift/src/" + n + ".swift", "clients/rust/src/" + n + ".rs"])
]
const replaceOnce = (raw, pattern, replacement) => {
  assert.equal(raw.split(pattern).length, 2, "Scaffold changed at " + pattern)
  return raw.replace(pattern, () => replacement)
}
export function generateNative(profile, lang) {
  const { label, first, second, draft } = validate(profile)
  const data = JSON.stringify(profile)
  if (lang === "swift") {
    return `import Foundation
// Generated from a validated, restricted workflow definition.
func focusEvent(_ event: Object) -> Object? {
    if event["profile"] as? Bool == true {
        return ["profile":["label":"${label}","first":"${first}","second":"${second}","draft":"${draft}"]]
    }
    guard let items=event["focus"] as? [Object] else { return nil }
    let ids=items.compactMap { item -> String? in
        guard let body=item["body"] as? Object, let text=body["text"] as? String else { return nil }
        let lower=text.lowercased()
        return lower.contains("${first}") || lower.contains("${second}") ? item["message_id"] as? String : nil
    }
    return ["ids":ids]
}
`
  }
  assert.equal(lang, "rust")
  return `use serde_json::{json,Value};
// Generated from a validated, restricted workflow definition.
pub fn focus_event(input:&Value)->Option<Value> {
    if input["profile"].as_bool()==Some(true) {
        return Some(json!({"profile":${data}}));
    }
    let ids:Vec<&str>=input["focus"].as_array()?.iter().filter_map(|item|{
        let lower=item["body"]["text"].as_str()?.to_lowercase();
        if lower.contains("${first}") || lower.contains("${second}") {
            item["message_id"].as_str()
        } else {None}
    }).collect();
    Some(json!({"ids":ids}))
}
`
}
export function scaffold(root, spec) {
  for (const app of ["Harbor", "Relay"]) validate(spec[app])
  assert.deepEqual(readdirSync(root), [])
  const base = {}, generated = {}
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text, { mode: file.endsWith(".sh") ? 0o700 : 0o600, flag: "wx" })
    generated[file] = sha(text)
  }
  const namespace = "variant" + sha(JSON.stringify(spec)).slice(0, 14)
  for (const file of files) {
    assert.ok(lstatSync(file).isFile())
    let text = readFileSync(file, "utf8")
    base[file] = sha(text)
    if (file.endsWith("integration.swift")) {
      text = replaceOnce(
        text,
        "    if input[\"reset\"]",
        `    if let custom=focusEvent(input), let data=try? JSONSerialization.data(withJSONObject: custom),
        let output=String(data:data,encoding:.utf8) { return strdup(output) }
    if input["reset"]`
      )
    }
    if (file.endsWith("integration.rs")) {
      text = "mod focus;\n" +
        replaceOnce(
          text,
          "    SESSION.with_borrow_mut(|s| {",
          `    if let Some(custom)=focus::focus_event(&event) {
        return CString::new(custom.to_string()).unwrap().into_raw();
    }
    SESSION.with_borrow_mut(|s| {`
        )
    }
    if (file === "clients/build.sh") {
      text = replaceOnce(text, "local.smithers.apron.$app", "local.smithers.apron." + namespace + ".$app")
    }
    write(file, text)
  }
  write("clients/swift/src/focus.swift", generateNative(spec.Harbor, "swift"))
  write("clients/rust/src/focus.rs", generateNative(spec.Relay, "rust"))
  return { namespace, base, generated }
}
