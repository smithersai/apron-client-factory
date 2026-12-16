// Scripted CLI, real local compilers, no candidate execution and no network.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { generate } from "../dist/apron-custom.js"
import { Apron } from "../dist/apron.js"
import { cheap, strong } from "../factory/admit.mjs"
import { collect, collectEdit } from "./provenance.mjs"

test("real compiler rejects a raw proposal, checks both repairs and independent tests", {
  skip: process.platform !== "darwin",
  timeout: 150000
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "scripted-compiler-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, "root")
  const json = (p) => JSON.parse(readFileSync(join(root, p), "utf8"))
  const recipe = JSON.parse(readFileSync("clients/generation.json"))
  writeFileSync(join(dir, "briefs.json"), JSON.stringify(recipe.edit.revised))
  writeFileSync(
    join(dir, "factory-fixture.cjs"),
    `#!${process.execPath}
const fs=require("node:fs")
const task=fs.readFileSync(0,"utf8")
const model=process.argv[process.argv.indexOf("--model")+1]
const file=task.split("\\n")[0].slice(8)
const [dir,base=""]=file.split("/")
const [name,lang]=base.split(".")
let result="offline design"
if(dir==="src") {
  if(lang==="swift") {
    result=name==="integration"?"@main struct Main { static func main() {} }":"struct Module_"+name+" {}"
    if(name==="rooms") result="let wrong: UnknownRoom = 0"
  } else result=name==="integration"?'fn main() { let _ = serde_json::json!({"ok":true}); let _ = tungstenite::Message::Text("hi".into()); }':"pub fn demo() {}"
}
if(dir==="test") result=lang==="swift"?"@MainActor func check_"+name+"() async throws { precondition(MemoryLayout<Module_contracts>.size == 0) }":"#[test] fn it_works(){ assert_eq!(serde_json::json!([1])[0],1); }"
if(task.startsWith("{")&&task.includes('"errors":[')) result=model==="claude-haiku-5-5"?"let wrong: AnotherUnknown = 0":"struct Module_rooms {}"
else if(!task.startsWith("Output: ")) result=fs.readFileSync(process.env.HOME+"/briefs.json","utf8")
console.log(JSON.stringify({result,modelUsage:{[model]:{inputTokens:10,outputTokens:10}},total_cost_usd:0,duration_ms:1}))
`,
    { mode: 0o700 }
  )
  const run = (stage) => {
    const result = spawnSync(process.execPath, ["history/native/generate.mjs", root, stage], {
      env: { PATH: dir, HOME: dir, TMPDIR: dir, FACTORY_FIXTURE: "compile" },
      timeout: 105000,
      encoding: "utf8"
    })
    assert.equal(result.status, 0, result.stderr.slice(-1300))
    const report = json(stage + ".report.json")
    assert.equal(report.accepted, false)
    assert.equal(report.mode, "scripted")
    return report
  }
  const swift = run("swift")
  assert.equal(swift.policy, "economy-first")
  assert.equal(swift.firstCompile, "fail")
  assert.equal(swift.compilations.final.result, "pass")
  assert.equal(swift.compilations.tests.result, "pass")
  assert.deepEqual(swift.rows.filter((r) => r.repair).map((r) => r.model), [cheap, strong])
  const candidate = await collect(root, "swift", Apron)
  assert.equal(candidate.records["Apron/src/rooms.swift"].repairs.length, 2)
  if (existsSync(".vibe/native/cargo/bin/cargo")) {
    run("edit")
    const edit = await collectEdit(root)
    const rust = run("rust")
    assert.equal(rust.firstCompile, "pass")
    assert.equal(rust.compilations.tests.result, "pass")
    await collect(root, "rust", generate(edit.revised))
  }
})
