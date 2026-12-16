import { testSources } from "./test-contract.mjs"
// Compile private copies only. Never run a candidate, macro package or build script.
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs"
import { dirname, join, resolve } from "node:path"

export const cargoManifest =
  "[package]\nname = \"apron_inbox\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[[bin]]\nname = \"apron_inbox\"\npath = \"src/integration.rs\"\n[dependencies]\nserde_json = \"1\"\ntungstenite = { version = \"0.26\", default-features = false, features = [\"handshake\", \"native-tls\"] }\n"
const sha = (data) => createHash("sha256").update(data).digest("hex")
const tool = (file, args, env) =>
  execFileSync(file, args, { env, encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] }).trim()
const profile = `(version 1)(allow default)
(deny network*)
(deny file-read-data (subpath "/Users") (subpath "/private/var/folders") (subpath "/private/tmp") (subpath "/Volumes"))
(allow file-read-data (subpath (param "SOURCE")) (subpath (param "SDK")) (subpath (param "SCRATCH")) (subpath (param "LIBS")))
(deny file-write*)
(allow file-write* (subpath (param "SCRATCH")) (literal "/dev/null"))`
export function compiler(root, stage, { pilotObserver = false } = {}) {
  const swift = stage === "swift", base = resolve(".vibe/native")
  const dir = realpathSync(mkdtempSync(join(root, stage + "-compiler-")))
  const tmp = join(dir, "scratch"), libs = join(base, "factory-target")
  mkdirSync(tmp)
  const env = { PATH: "/usr/bin:/bin", HOME: tmp, TMPDIR: tmp }
  const rust = existsSync(join(base, "cargo/bin/cargo")) ?
    {
      ...env,
      CARGO_HOME: join(base, "cargo"),
      RUSTUP_HOME: join(base, "rustup"),
      PATH: join(base, "cargo/bin") + ":" + env.PATH
    } :
    {
      ...env,
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.env.CARGO_HOME ? { CARGO_HOME: process.env.CARGO_HOME } : {}),
      ...(process.env.RUSTUP_HOME ? { RUSTUP_HOME: process.env.RUSTUP_HOME } : {})
    }
  const sdk = swift ? tool("/usr/bin/xcrun", ["--show-sdk-path"], env) : tool("rustc", ["--print", "sysroot"], rust)
  const file = swift ? tool("/usr/bin/xcrun", ["--find", "swiftc"], env) : join(sdk, "bin/rustc")
  const flags = swift
    ? [
      "-parse-as-library",
      "-swift-version",
      "5",
      "-sdk",
      sdk,
      "-module-name",
      "Fresh",
      "-module-cache-path",
      join(tmp, "cache")
    ]
    : ["--edition", "2021", "--crate-name", "fresh"]
  if (pilotObserver && swift) flags.push("-Xlinker", "-e", "-Xlinker", "_pilot_observe")
  if (!swift) {
    const deps = tool("cargo", [
      "build",
      "--message-format=json",
      "--locked",
      "--offline",
      "--target-dir",
      libs,
      "--manifest-path",
      "history/native/deps/Cargo.toml"
    ], rust)
    const paths = new Set(), external = new Set()
    for (const row of deps.split("\n").map((s) => JSON.parse(s))) {
      if (row.reason !== "compiler-artifact") continue
      // Some Cargo layouts isolate each transitive artifact in its own directory.
      for (const file of row.filenames) if (/\.(rlib|dylib)$/.test(file)) paths.add(dirname(file))
      if (["serde_json", "tungstenite"].includes(row.target.name)) {
        const path = row.filenames.find((f) => f.endsWith(".rlib"))
        external.add(row.target.name)
        flags.push("--extern", row.target.name + "=" + path)
      }
    }
    if (external.size !== 2) throw Error("Incomplete locked Rust toolchain")
    for (const dir of paths) flags.push("-L", "dependency=" + dir)
  }
  return function check(sources, label, link = false, tests = false) {
    const src = mkdtempSync(join(dir, "source-"))
    const names = Object.keys(sources).sort()
    if (!names.length) throw Error("No candidate inputs")
    for (const name of names) {
      if (!/^[a-z]+\.(swift|rs)$/.test(name)) throw Error("Invalid source name")
      writeFileSync(join(src, name), sources[name], { flag: "wx" })
    }
    if (!swift && !link) {
      const body = names.map((n) => "pub mod " + n.slice(0, -3) + ";").join("\n")
      writeFileSync(join(src, "lib.rs"), body, { flag: "wx" })
    }
    const output = join(tmp, "out-" + label)
    const args = swift ?
      [...(tests ? ["-enable-testing"] : []), ...(link ? ["-o", output] : ["-typecheck"]), ...names] :
      [
        ...(link
          ? ["integration.rs"]
          : tests
          ? ["--test", "--emit", "metadata", "lib.rs"]
          : ["--crate-type", "lib", "--emit", "metadata", "lib.rs"]),
        "-o",
        output
      ]
    const options = flags.map((flag) => tests && flag === "Fresh" ? "HVChat" : flag)
    const child = spawnSync("/usr/bin/sandbox-exec", [
      "-D",
      "SOURCE=" + src,
      "-D",
      "SCRATCH=" + tmp,
      "-D",
      "SDK=" + sdk,
      "-D",
      "LIBS=" + (swift ? tmp : libs),
      "-p",
      profile,
      file,
      ...options,
      ...args
    ], { cwd: src, env, timeout: pilotObserver ? 180000 : 60000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
    if (child.error || child.signal) throw child.error ?? Error(child.signal)
    const log = child.stderr + child.stdout
    writeFileSync(join(dir, label + ".log"), log, { flag: "wx", mode: 0o600 })
    if (link && child.status === 0) chmodSync(output, 0o600)
    const diagnostic = log.split("\n").filter((s) => /error[:[]/.test(s)).map((s) => s.replaceAll(dir, "<private>"))
      .slice(0, 6)
    return {
      result: child.status === 0 ? "pass" : "fail",
      inputs: Object.fromEntries(names.map((n) => [n, sha(sources[n])])),
      binary: link && child.status === 0 ? sha(readFileSync(output)) : null,
      log: sha(log),
      diagnostic
    }
  }
}
export function candidate(work) {
  const src = join(work, "src")
  return Object.fromEntries(
    readdirSync(src, { withFileTypes: true }).map((entry) => {
      if (!entry.isFile()) throw Error("Unexpected source")
      return [entry.name, readFileSync(join(src, entry.name), "utf8")]
    })
  )
}

// A compile gate only. Never execute candidate test cases without review.
export function generatedTests(compile, work, review, lanes) {
  const tests = Object.fromEntries(lanes.map(({ tests }) => [tests.path, readFileSync(join(work, tests.path), "utf8")]))
  const sources = testSources(candidate(review), tests)
  const result = compile(sources, "generatedtests", false, true)
  const missing = Object.entries(tests).filter(([path, text]) => !hasAssertion(path, text))
  if (missing.length) return { ...result, result: "fail", missingAssertions: missing.map(([path]) => path) }
  return result
}
export function hasAssertion(path, text) {
  const actual = text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "")
  return (
    path.endsWith(".swift") ?
      /\bprecondition\s*\(\s*(?!\s*(?:true\b|\d+\s*==\s*\d+\b))[^\s)]/.test(actual) :
      /#\[test\]/.test(actual) &&
      /\bassert(?:_eq|_ne)?!\s*\(\s*(?!\s*(?:true\b|\d+\s*(?:,|==)\s*\d+\b))[^\s)]/.test(actual)
  )
}
