// Start from a clean root and source templates. No binary or client cache is imported.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { sha } from "../provenance.mjs"
import { design } from "./design.mjs"
import { scaffold } from "./scaffold.mjs"
import { challenge, checkJournal } from "./verify.mjs"
process.umask(0o077)
const start = performance.now(), budget = 253000
const briefs = JSON.parse(readFileSync(process.argv[2] ?? new URL("./briefs.json", import.meta.url)))
mkdirSync(".vibe/native", { recursive: true })
const root = mkdtempSync(resolve(".vibe/native/custom-"))
console.log(root)
const file = (path) => JSON.parse(readFileSync(join(root, path)))
const save = (path, obj) => writeFileSync(join(root, path), JSON.stringify(obj, null, 2) + "\n", { flag: "wx" })
const report = {
  kind: "prompt-customized-source-scaffold",
  fromEmptyGeneration: false,
  providerUSD: 0,
  accepted: false
}
try {
  save("briefs.json", briefs)
  const designs = await design(root, briefs)
  report.designMs = performance.now() - start
  const spec = {}
  for (const app of ["Harbor", "Relay"]) {
    spec[app] = designs[app].profile
    challenge(spec[app], briefs[app])
  }
  const base = join(root, "workspace")
  mkdirSync(base)
  const scaffoldHashes = scaffold(base, spec)
  const manifest = { kind: report.kind, designs, briefs, scaffoldHashes }
  await checkJournal(root, manifest)
  save("workspace/clients/variant.json", manifest)
  const home = resolve(".vibe/native")
  const env = { ...process.env }
  if (existsSync(join(home, "cargo/bin/cargo"))) {
    env.RUSTUP_HOME = join(home, "rustup")
    env.CARGO_HOME = join(home, "cargo")
    env.PATH = join(home, "cargo/bin") + ":" + env.PATH
  }
  const timeout = Math.floor(budget - (performance.now() - start))
  assert.ok(timeout > 0)
  const log = execFileSync(process.execPath, [resolve("history/native/release.mjs")], {
    cwd: base,
    env,
    timeout,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"]
  })
  const path = /^Release run (.+)$/m.exec(log)?.[1]
  assert.ok(path)
  const release = JSON.parse(readFileSync(join(path, "observations/provenance.json")))
  assert.equal(release.source, report.kind)
  assert.equal(release.files["clients/variant.json"], sha(readFileSync(join(base, "clients/variant.json"))))
  assert.equal(release.total, 92)
  assert.equal(release.passed, 92)
  assert.equal(release.result, "pass")
  for (const app of ["Harbor", "Relay"]) {
    const zip = "packages/" + app + ".zip"
    assert.equal(release.files[zip], sha(readFileSync(join(path, zip))))
  }
  report.elapsedMs = performance.now() - start
  report.release = path
  report.usage = { Harbor: file("requests/Harbor.json"), Relay: file("requests/Relay.json") }
  report.manifest = release.files["clients/variant.json"]
  report.verified = release.customChecks
  report.accepted = report.elapsedMs <= budget
  assert.ok(report.accepted)
  console.log("Verified", path, report.elapsedMs)
} finally {
  report.elapsedMs ??= performance.now() - start
  save("result.json", report)
}
