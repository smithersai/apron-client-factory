// The CLI provider boundary with a scripted local executable. No model, credentials or network.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { sha256 } from "./cache.mjs"
import { createProvider, validateGeneratedArtifact } from "./providers.mjs"

const step = { id: "reducer", path: "src/reducer.swift", actionName: "Reducer", languageDependent: true }
const upstream = (path, content) => ({ path, content, sha256: sha256(content) })
const request = {
  step, language: "swift", system: "system", prompt: "prompt", task: "task", specSlice: {},
  upstreamFiles: [upstream("src/contracts.swift", "struct ClientState {}\n")],
}

// Workspaces are created under TMPDIR, so a private one makes any leftover visible.
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "apron-provider-")), previous = process.env.TMPDIR
  const scratch = join(root, "tmp")
  mkdirSync(scratch)
  process.env.TMPDIR = scratch
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    rmSync(root, { recursive: true, force: true })
  })
  const cli = (body, options) => {
    const script = join(root, "cli.cjs")
    writeFileSync(script, `const fs = require("node:fs"), input = fs.readFileSync(0, "utf8")\n` + body)
    return createProvider({ provider: "cli", cliCmd: process.execPath, cliArgs: [script], model: "scripted", ...options })
  }
  return { root, scratch, cli }
}
const reply = value => `;process.stdout.write(${JSON.stringify(typeof value === "string" ? value : JSON.stringify(value))})`

test("the CLI sees only its declared request, read-only inputs and a minimal environment", async t => {
  const { root, scratch, cli } = sandbox(t), observed = join(root, "observed.json")
  process.env.APRON_TEST_AMBIENT = "do not forward"
  t.after(() => { delete process.env.APRON_TEST_AMBIENT })
  const provider = await cli(`fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({
      request: JSON.parse(input), saved: JSON.parse(fs.readFileSync("request.json", "utf8")),
      files: fs.readdirSync(".", { recursive: true }).sort(), source: fs.readFileSync("inputs/src/contracts.swift", "utf8"),
      mode: fs.statSync("inputs/src/contracts.swift").mode & 0o777, env: process.env, cwd: process.cwd(),
    }))` + reply({ content: "```swift\nfunc reduce() {}\n```", tokens: 7 }))
  assert.deepEqual(await provider.generate(request), { content: "func reduce() {}\n", tokens: 7, costUSD: null })

  const seen = JSON.parse(readFileSync(observed, "utf8")), [{ content, ...reference }] = request.upstreamFiles
  assert.deepEqual(seen.saved, seen.request)
  assert.deepEqual(seen.request.upstreamFiles, [reference])
  assert.deepEqual([seen.request.outputPath, seen.request.model], [step.path, "scripted"])
  assert.deepEqual([seen.source, seen.mode], [content, 0o400])
  assert.deepEqual(seen.files, ["inputs", "inputs/src", "inputs/src/contracts.swift", "request.json"])
  assert.equal(seen.env.APRON_TEST_AMBIENT, undefined)
  assert.equal(seen.env.APRON_STEP_ID, step.id)
  assert.equal(existsSync(seen.cwd), false)
  assert.deepEqual(readdirSync(scratch), [])
})

test("provider failures name the step, return no source and remove the workspace", async t => {
  const { scratch, cli } = sandbox(t)
  for (const [body, reason, options] of [
    [`process.stderr.write("quota exhausted"); process.exitCode = 3`, /src\/reducer\.swift[\s\S]*quota exhausted/],
    [reply("import Foundation\n") + "; process.exitCode = 1", /CLI provider failed/],
    ["setInterval(() => {}, 1000)", /CLI provider failed/, { timeoutMs: 500 }],
    ["", /CLI provider failed for src\/reducer\.swift/, { cliCmd: join(scratch, "absent") }],
    [reply(" \n\t"), /empty stdout/],
    [reply({ content: "", tokens: 1 }), /empty for src\/reducer\.swift/],
    [reply("```swift\n\n```"), /empty for src\/reducer\.swift/],
    [reply({ content: "// todo: finish" }), /placeholder/],
    [reply("```swift\nlet s = URLSession.shared\n```"), /disallowed process\/network/],
    [reply({ content: "use serde_json::Value;" }), /Rust syntax leaked/],
  ]) {
    await assert.rejects((await cli(body, options)).generate(request), reason)
    assert.deepEqual(readdirSync(scratch), [], "Workspace left behind after " + reason)
  }
})

test("token counts are reported only when the provider supplies a valid count", async t => {
  const { cli } = sandbox(t)
  for (const [tokens, expected] of [[0, 0], [12, 12], [-1, null], [1.5, null], ["12", null], [undefined, null]]) {
    const result = await (await cli(reply({ content: "import Foundation", tokens }))).generate(request)
    assert.equal(result.tokens, expected)
  }
  // Source that begins with a brace is not a JSON envelope.
  const plain = await (await cli(reply("{ /* scoped */ }"))).generate(request)
  assert.deepEqual(plain, { content: "{ /* scoped */ }\n", tokens: null, costUSD: null })
})

test("upstream paths cannot escape the input directory", async t => {
  const { root, cli } = sandbox(t)
  const provider = await cli(`fs.writeFileSync(${JSON.stringify(join(root, "started"))}, "")` + reply("import Foundation"))
  for (const path of ["../escape.swift", "src/../../escape.swift", join(root, "escape.swift")])
    await assert.rejects(provider.generate({ ...request, upstreamFiles: [upstream(path, "x")] }), /Unsafe upstream path/)
  const files = readdirSync(root, { recursive: true })
  assert.equal(files.includes("started"), false, "The CLI must not start with rejected inputs")
  assert.equal(files.some(file => file.endsWith("escape.swift")), false)
})

test("provider selection fails closed without an explicit, permitted author", async t => {
  const { root, scratch } = sandbox(t), saved = process.env.APRON_FACTORY_CLI_CMD
  const offline = await createProvider({ model: "pinned" })
  await assert.rejects(offline.generate({ step, stepKey: "key-1", language: "swift" }),
    { code: "OFFLINE_CACHE_MISS", stepId: step.id, stepKey: "key-1", language: "swift", model: "pinned" })
  delete process.env.APRON_FACTORY_CLI_CMD
  t.after(() => { if (saved !== undefined) process.env.APRON_FACTORY_CLI_CMD = saved })
  for (const cliCmd of [undefined, "  "]) await assert.rejects(createProvider({ provider: "cli", cliCmd }), /requires --cli-cmd/)
  await assert.rejects(createProvider({ provider: "hosted" }), /Unsupported provider kind/)

  // The fixture author must live in a private test directory. A link does not count.
  const allowed = join(scratch, "apron-factory-test-link"), fixture = name => createProvider({ provider: "fixture", fixtureScript: join(allowed, name) })
  mkdirSync(allowed)
  writeFileSync(join(root, "outside.mjs"), "")
  writeFileSync(join(allowed, "real.mjs"), "")
  symlinkSync(join(root, "outside.mjs"), join(allowed, "link.mjs"))
  assert.equal((await fixture("real.mjs")).kind, "fixture")
  await assert.rejects(fixture("link.mjs"), assert.AssertionError)
})

test("the artifact size limit counts encoded bytes, not characters", () => {
  const limit = 256 * 1024, validate = text => validateGeneratedArtifact(step, "swift", text)
  assert.equal(Buffer.byteLength(validate("//" + "é".repeat(limit / 2 - 1))), limit + 1)
  assert.throws(() => validate("//" + "é".repeat(limit / 2)), /256 KiB/)
  assert.throws(() => validate("let a = 1\0"), /NUL/)
})
