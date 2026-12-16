// Clean native builder for generated Apron Relay cores (Swift or Rust).
// Exposes clients/support/{window.m, window.h, main.c} as ONE explicit platform static library
// linked directly — NEVER copied into the generated workspace.
// Requires explicit allowBuild=true so unreviewed generated code is never compiled or executed.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { lstatSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { extensionFor } from "../dist/ApronFactory.js"
import { canonicalJson, sha256 } from "./cache.mjs"
import { validateProduct, presentationFor } from "./prompts.mjs"

const MODULE_NAMES = ["contracts", "reducer", "inbox", "composer", "workflow", "integration"]

function repoRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..")
}

function buildPlatformLibrary(supportDir, releaseDir, env, ui) {
  const flags = [
    "-DAPRON_PALETTE=" + ["indigo", "teal", "ember"].indexOf(ui.accent),
    "-DAPRON_TEXT_SIZE=" + (ui.reading === "large" ? 18 : 15),
    "-DAPRON_PRIVATE_START=" + Number(ui.privateOnLaunch),
    "-DAPRON_SLASH_SEARCH=" + Number(ui.slashSearch),
  ]
  const windowM = join(supportDir, "window.m")
  const windowH = join(supportDir, "window.h")
  const mainC = join(supportDir, "main.c")
  for (const p of [windowM, windowH, mainC]) {
    assert.ok(existsSync(p), "Missing shared Objective-C platform file: " + p)
  }

  const windowO = join(releaseDir, "window.o")
  const mainO = join(releaseDir, "main.o")
  const platformLib = join(releaseDir, "libapron_platform.a")

  execFileSync("clang", ["-Wall", "-O2", "-fobjc-arc", ...flags, "-c", windowM, "-o", windowO], { env, stdio: "inherit" })
  execFileSync("clang", ["-O2", "-c", mainC, "-o", mainO], { env, stdio: "inherit" })
  execFileSync("ar", ["rcs", platformLib, windowO, mainO], { env, stdio: "inherit" })

  return {
    windowO,
    mainO,
    platformLib,
    hashes: {
      "clients/support/window.h": sha256(readFileSync(windowH)),
      "clients/support/window.m": sha256(readFileSync(windowM)),
      "clients/support/main.c": sha256(readFileSync(mainC)),
      "window.o": sha256(readFileSync(windowO)),
      "main.o": sha256(readFileSync(mainO)),
      "libapron_platform.a": sha256(readFileSync(platformLib)),
    },
  }
}

function writeAppBundlePlist(bundleContents) {
  const plistPath = join(bundleContents, "Info.plist")
  writeFileSync(
    plistPath,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Relay</string>
<key>CFBundleName</key><string>Relay</string>
<key>CFBundleDisplayName</key><string>Relay</string>
<key>CFBundleIdentifier</key><string>local.smithers.apron.Relay</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
`,
    { mode: 0o600 },
  )
  execFileSync("plutil", ["-lint", plistPath], { stdio: "inherit" })
  return plistPath
}

export function buildNativeClient({
  workspaceDir,
  product,
  outDir,
  allowBuild = false,
}) {
  if (!allowBuild) {
    throw Error("Refusing to compile unreviewed generated code without explicit --allow-build / allowBuild: true")
  }
  validateProduct(product)

  const root = repoRoot()
  const workDir = resolve(workspaceDir)
  const srcDir = join(workDir, "src")
  assert.ok(existsSync(srcDir), "Missing generated src directory: " + srcDir)

  const lang = product.language
  const ext = extensionFor(lang)
  const expectedFiles = MODULE_NAMES.map((m) => `${m}.${ext}`).sort()
  const actualFiles = readdirSync(srcDir).sort()
  assert.deepEqual(actualFiles, expectedFiles, `Generated src/ files mismatch for ${lang}`)

  // Verify host support files were NEVER copied into the generated workspace.
  for (const forbidden of ["window.m", "window.h", "main.c", "Cargo.toml", "Cargo.lock", "build.rs"]) {
    assert.ok(!existsSync(join(workDir, forbidden)) && !existsSync(join(srcDir, forbidden)),
      "Generated workspace must not contain host/build file: " + forbidden)
  }

  const inputHashes = Object.fromEntries(
    expectedFiles.map((name) => ["src/" + name, sha256(readFileSync(join(srcDir, name)))]),
  )

  // Reject missing receipts, stale products and edits between review and compilation.
  const runDir=dirname(workDir)
  assert.equal(workDir,join(runDir,"workspace"))
  const run=JSON.parse(readFileSync(join(runDir,"run-report.json")))
  assert.equal(run.workDir,workDir)
  assert.equal(run.language,lang)
  assert.equal(run.failed,undefined)
  assert.equal(run.journaledEvidenceCount,7)
  assert.equal(run.steps.length,7)
  assert.equal(canonicalJson(JSON.parse(readFileSync(join(runDir,"product.snapshot.json")))),canonicalJson(product))
  assert.ok(lstatSync(srcDir).isDirectory())
  for(const [path,digest] of Object.entries(inputHashes)){
    assert.ok(lstatSync(join(workDir,path)).isFile())
    assert.equal(run.files[path],digest,"Unrecorded source change: "+path)
    assert.ok(run.steps.some(s=>s.path===path && s.sha256===digest && /^[a-f0-9]{64}$/.test(s.evidenceDigest)))
  }
  const buildRoot = resolve(outDir)
  if(existsSync(buildRoot)) assert.deepEqual(readdirSync(buildRoot),[],"Build output must be empty")
  const releaseDir = join(buildRoot, "release")
  mkdirSync(releaseDir, { recursive: true, mode: 0o700 })

  const env = {
    ...process.env,
    MACOSX_DEPLOYMENT_TARGET: "14.0",
  }
  const localCargo = join(root, ".vibe/native/cargo/bin")
  if (existsSync(localCargo)) {
    env.CARGO_HOME = join(root, ".vibe/native/cargo")
    env.RUSTUP_HOME = join(root, ".vibe/native/rustup")
    env.PATH = localCargo + ":" + (env.PATH ?? "/usr/bin:/bin")
  }

  // Build ONE explicit shared platform library directly from clients/support/.
  const presentation = presentationFor(product)
  const platform = buildPlatformLibrary(join(root, "clients/support"), releaseDir, env, presentation)

  const bundleDir = join(releaseDir, "Relay.app")
  const bundleContents = join(bundleDir, "Contents")
  const macosDir = join(bundleContents, "MacOS")
  mkdirSync(macosDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(bundleContents, "Resources"), { recursive: true, mode: 0o700 })
  const binaryPath = join(macosDir, "Relay")

  let compilerName
  let compilerVersion
  let coreObjectPath
  let coreObjectName

  if (lang === "swift") {
    compilerName = "swiftc"
    compilerVersion = execFileSync("swiftc", ["--version"], { env, encoding: "utf8" }).split("\n")[0].trim()
    coreObjectName = "core_swift.o"
    coreObjectPath = join(releaseDir, coreObjectName)
    const swiftSources = expectedFiles.map((f) => join(srcDir, f))
    execFileSync(
      "swiftc",
      [
        "-whole-module-optimization",
        "-parse-as-library",
        "-O",
        "-swift-version",
        "5",
        "-emit-object",
        ...swiftSources,
        "-o",
        coreObjectPath,
      ],
      { env, stdio: "inherit" },
    )
    execFileSync(
      "swiftc",
      [
        coreObjectPath,
        "-Xlinker",
        "-force_load",
        "-Xlinker",
        platform.platformLib,
        "-framework",
        "AppKit",
        "-framework",
        "Security",
        "-o",
        binaryPath,
      ],
      { env, stdio: "inherit" },
    )
  } else {
    compilerName = "rustc"
    compilerVersion = execFileSync("rustc", ["--version"], { env, encoding: "utf8" }).split("\n")[0].trim()
    coreObjectName = "librelay.a"
    coreObjectPath = join(releaseDir, coreObjectName)

    // Trusted Cargo bridge outside the generated workspace: only serde_json locked via clients/rust/Cargo.lock.
    // Untrusted generated code can never inject arbitrary crates or build.rs scripts.
    const cargoLockSource = join(root, "clients/rust/Cargo.lock")
    assert.ok(existsSync(cargoLockSource), "Missing locked serde_json Cargo.lock at " + cargoLockSource)
    const bridgeDir = join(buildRoot, "cargo-bridge")
    mkdirSync(bridgeDir, { recursive: true, mode: 0o700 })
    const integrationPath = join(srcDir, "integration.rs")
    writeFileSync(
      join(bridgeDir, "Cargo.toml"),
      `[package]
name = "relay"
version = "0.1.0"
edition = "2021"
[lib]
crate-type = ["staticlib"]
path = ${JSON.stringify(integrationPath)}
[dependencies]
serde_json = "1"
[profile.release]
panic = "abort"
strip = "debuginfo"
opt-level = "s"
`,
      { mode: 0o600 },
    )
    copyFileSync(cargoLockSource, join(bridgeDir, "Cargo.lock"))
    const targetDir = join(buildRoot, "target")
    const rustEnv = {
      ...env,
      CARGO_TARGET_DIR: targetDir,
      RUSTFLAGS: `--remap-path-prefix=${process.env.HOME ?? "/Users"}=/build --remap-path-prefix=${workDir}=/generated --remap-path-prefix=${buildRoot}=/build`,
    }
    execFileSync(
      "cargo",
      ["build", "--release", "--locked", "--offline", "--manifest-path", join(bridgeDir, "Cargo.toml")],
      { env: rustEnv, stdio: "inherit" },
    )
    copyFileSync(join(targetDir, "release/librelay.a"), coreObjectPath)
    execFileSync(
      "clang",
      [
        "-O2",
        "-Wl,-S",
        `-Wl,-force_load,${platform.platformLib}`,
        coreObjectPath,
        "-framework",
        "Foundation",
        "-framework",
        "AppKit",
        "-framework",
        "Security",
        "-o",
        binaryPath,
      ],
      { env, stdio: "inherit" },
    )
  }

  // Verify no local home directory path leaked into the linked binary.
  if (process.env.HOME) {
    const binaryBytes = readFileSync(binaryPath)
    if (binaryBytes.includes(Buffer.from(process.env.HOME + "/"))) {
      throw Error("Linked Relay binary contains local HOME path")
    }
  }

  writeAppBundlePlist(bundleContents)
  execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", bundleDir], { env, stdio: "inherit" })
  execFileSync("codesign", ["--verify", "--strict", "--verbose", bundleDir], { env, stdio: "inherit" })

  const version=(cmd,...args)=>execFileSync(cmd,args,{env,encoding:"utf8"}).trim()
  const toolchain={
    presentation,
    platform:process.platform,architecture:process.arch, deploymentTarget:env.MACOSX_DEPLOYMENT_TARGET,
    sdk:version("xcrun","--sdk","macosx","--show-sdk-version"),
    clang:version("clang","--version").split("\n")[0],compiler:compilerName,compilerVersion,
    cargo:lang==="rust"?version("cargo","--version"):null,
    builder:sha256(readFileSync(fileURLToPath(import.meta.url))),
    platformSources:Object.fromEntries(Object.entries(platform.hashes).filter(([key])=>key.startsWith("clients/"))),
    cargoLock:lang==="rust"?sha256(readFileSync(join(root,"clients/rust/Cargo.lock"))):null
  }
  const manifest = {
    schema: "apron-factory/build-manifest/v1",
    language: lang,
    executionId:run.executionId,
    productDigest:sha256(canonicalJson(product)),
    seedDigest:run.hydratedManifestSha256,
    records:run.steps.map(({stepKey,originExecutionId,evidenceDigest,sha256,path})=>({stepKey,originExecutionId,evidenceDigest,sha256,path})),
    toolchain,
    toolchainSha256:sha256(canonicalJson(toolchain)),
    compiler: compilerName,
    compilerVersion,
    workspaceDir: workDir,
    buildDir: buildRoot,
    appBundle: bundleDir,
    executable: binaryPath,
    executableSha256: sha256(readFileSync(binaryPath)),
    coreObject: coreObjectName,
    coreObjectSha256: sha256(readFileSync(coreObjectPath)),
    platformLibrary: {
      source: "clients/support",
      copiedIntoGeneratedSource: false,
      ...platform.hashes,
    },
    inputs: inputHashes,
  }
  writeFileSync(join(buildRoot, "build-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 })
  return manifest
}
