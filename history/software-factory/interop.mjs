// Real loopback interop verifier between Swift Relay and Rust Relay (both with apron_triage() == 1).
// Links factory/exchange-relay.m against the exact release window.o + generated Swift/Rust core objects.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { sha256 } from "./cache.mjs"
import { startLoopbackApronServer } from "./loopback-server.mjs"

function repoRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..")
}

function linkExchangeBinary(exchangeO, buildDir, outBin, env) {
  const manifest = JSON.parse(readFileSync(join(buildDir, "build-manifest.json"), "utf8"))
  assert.equal(manifest.buildDir,buildDir)
  assert.equal(manifest.executable, join(buildDir,"release/Relay.app/Contents/MacOS/Relay"))
  assert.equal(manifest.coreObject,manifest.language==="swift"?"core_swift.o":"librelay.a")
  const accepted=JSON.parse(readFileSync(join(buildDir,"verification-report.json")))
  assert.equal(accepted.ok,true)
  assert.equal(accepted.manifestSha256,sha256(readFileSync(join(buildDir,"build-manifest.json"))))
  assert.equal(accepted.executableSha256,manifest.executableSha256)
  const releaseDir = join(buildDir, "release")
  const windowO = join(releaseDir, "window.o")
  const coreObj = join(releaseDir, manifest.coreObject)
  assert.equal(sha256(readFileSync(windowO)), manifest.platformLibrary["window.o"], "window.o modified")
  assert.equal(sha256(readFileSync(coreObj)), manifest.coreObjectSha256, "Core object modified")
  assert.equal(sha256(readFileSync(manifest.executable)), manifest.executableSha256, "Release binary modified")

  const cc = manifest.language === "swift" ? "swiftc" : "clang"
  execFileSync(
    cc,
    [
      exchangeO,
      windowO,
      coreObj,
      "-framework",
      "Foundation",
      "-framework",
      "AppKit",
      "-framework",
      "Security",
      "-o",
      outBin,
    ],
    { env, stdio: "inherit" },
  )
  return manifest
}

async function runDirection({ workDir, runtimeSb, senderBin, senderName, replierBin, replierName, serverPath }) {
  const dir = mkdtempSync(join(workDir, `${senderName}-to-${replierName}-`))
  const baseEnv = (home) => ({
    HOME: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: home,
    PATH: "/usr/bin:/bin",
    MACOSX_DEPLOYMENT_TARGET: "14.0",
  })

  let wsUrl
  let loopback = null
  let daemon = null
  let daemonExit = null

  if (serverPath) {
    assert.ok(existsSync(serverPath), "Specified aprond server missing: " + serverPath)
    const probe = createServer().listen(0, "127.0.0.1")
    await once(probe, "listening")
    const port = probe.address().port
    await new Promise((done) => probe.close(done))
    wsUrl = `ws://127.0.0.1:${port}/ws`
    daemon = spawn(
      serverPath,
      [`--addr=127.0.0.1:${port}`, "--store=sqlite:interop.db", "--upload.dir=uploads", "--client-url="],
      { cwd: dir, env: baseEnv(dir), stdio: "ignore" },
    )
    daemonExit = once(daemon, "exit")
    await delay(450)
    assert.equal(daemon.exitCode, null, "aprond exited prematurely")
  } else {
    loopback = await startLoopbackApronServer()
    wsUrl = loopback.url
  }

  const runtimeProfile=readFileSync(runtimeSb,"utf8").replace("localhost:PORT","localhost:"+new URL(wsUrl).port)
  const children = []
  function launch(bin, role, name) {
    const home = join(dir, role)
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // AppKit inspects its own executable for bundle metadata. Keep the linked test
    // driver in the isolated home so /Users and Keychain remain inaccessible.
    const driver=join(home,"exchange")
    copyFileSync(bin,driver)
    assert.equal(sha256(readFileSync(driver)),sha256(readFileSync(bin)))
    const child = spawn(
      "/usr/bin/sandbox-exec",
      ["-D", "WORK=" + home, "-p", runtimeProfile, driver, role, wsUrl, name],
      { cwd: home, env: baseEnv(home), stdio: ["ignore", "pipe", "inherit"], timeout: 30_000 },
    )
    children.push(child)
    let stdout = ""
    child.stdout.on("data", (d) => { stdout += d })
    const done = once(child, "close")
    return {
      async ready() {
        for (let i = 0; i < 140 && child.exitCode === null && !stdout.startsWith("ready"); i++) await delay(100)
        assert.ok(stdout.startsWith("ready"), `${name} (${role}) did not connect, exit=${child.exitCode}`)
      },
      async finish() {
        const [status, signal] = await done
        assert.equal(status, 0, `${name} (${role}) failed with ${status ?? signal}`)
        const lines = stdout.trim().split("\n")
        return JSON.parse(lines[lines.length - 1])
      },
    }
  }

  let senderObs
  let replierObs
  let records
  try {
    const replier = launch(replierBin, "replier", replierName)
    await replier.ready()
    const sender = launch(senderBin, "sender", senderName)
    await sender.ready()
    ;[replierObs, senderObs] = await Promise.all([replier.finish(), sender.finish()])
  } finally {
    for (const c of children) if (c.exitCode === null) c.kill()
    if (loopback) {
      records = loopback.records
      await loopback.close()
    }
    if (daemon) {
      daemon.kill()
      const timer = setTimeout(() => daemon.kill("SIGKILL"), 3000)
      await daemonExit
      clearTimeout(timer)
      const db = new DatabaseSync(join(dir, "interop.db"), { readOnly: true })
      records = db
        .prepare("SELECT value FROM entries WHERE kind='record' ORDER BY id")
        .all()
        .map((r) => JSON.parse(Buffer.from(r.value)).raw)
        .filter((m) => m?.body?.text)
      db.close()
    }
  }

  assert.equal(senderObs.triage, 1)
  assert.equal(replierObs.triage, 1)
  assert.notEqual(senderObs.user, replierObs.user)
  assert.equal(records.length, 2)
  assert.deepEqual(records.map((m) => m.from.user_id), [senderObs.user, replierObs.user])
  assert.deepEqual(records.map((m) => m.body.text), [senderObs.sent, replierObs.sent])
  assert.deepEqual(records.map((m) => m.message_id), senderObs.messages)
  assert.deepEqual(replierObs.messages, [senderObs.messages[0]])
  assert.equal(records[1].reply_to.message_id, senderObs.messages[0])

  return {
    direction: `${senderName} -> ${replierName}`,
    server: serverPath ? resolve(serverPath) : "loopback-apron-v11",
    sender: senderObs,
    replier: replierObs,
    records,
  }
}

export async function runInterop({ swiftBuildDir, rustBuildDir, outDir, serverPath = null }) {
  const root = repoRoot()
  const workDir = resolve(outDir)
  mkdirSync(workDir, { recursive: true, mode: 0o700 })

  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: "14.0" }
  const exchangeO = join(workDir, "exchange-relay.o")
  execFileSync(
    "clang",
    ["-fobjc-arc", "-Wall", "-O2", "-c", join(root, "factory/exchange-relay.m"), "-o", exchangeO],
    { env, stdio: "inherit" },
  )

  const swiftBin = join(workDir, "SwiftRelay-exchange")
  const rustBin = join(workDir, "RustRelay-exchange")
  const swiftManifest = linkExchangeBinary(exchangeO, resolve(swiftBuildDir), swiftBin, env)
  const rustManifest = linkExchangeBinary(exchangeO, resolve(rustBuildDir), rustBin, env)
  assert.equal(swiftManifest.language, "swift")
  assert.equal(rustManifest.language, "rust")

  const runtimeSb = join(root, "history/software-factory/loopback.sb")
  const swiftToRust = await runDirection({
    workDir,
    runtimeSb,
    senderBin: swiftBin,
    senderName: "SwiftRelay",
    replierBin: rustBin,
    replierName: "RustRelay",
    serverPath,
  })
  const rustToSwift = await runDirection({
    workDir,
    runtimeSb,
    senderBin: rustBin,
    senderName: "RustRelay",
    replierBin: swiftBin,
    replierName: "SwiftRelay",
    serverPath,
  })

  const report = {
    schema: "apron-factory/interop-report/v1",
    swiftExecutableSha256: swiftManifest.executableSha256,
    rustExecutableSha256: rustManifest.executableSha256,
    directions: [swiftToRust, rustToSwift],
    ok: true,
  }
  writeFileSync(join(workDir, "interop-report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 })
  return report
}
