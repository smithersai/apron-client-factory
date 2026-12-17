// Common, language-independent verification and grading suite for any built Apron Relay client (Swift or Rust).
// Reuses history/native/observe.m, history/native/verify.mjs, history/apron/eval.mjs,
// and history/factory/hidden.mjs corpus/fuzz cases. Never claims the old unrelated 92/92 Harbor/Relay score.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual as same } from "node:util"
import { control, grade } from "../apron/eval.mjs"
import { cases as fuzzCases, seed as FUZZ_SEED } from "../factory/hidden.mjs"
import { executable, invoke, invokeAsync } from "../native/replay.mjs"
import { verify as verifyWire } from "../native/verify.mjs"
import { canonicalJson, sha256 } from "./cache.mjs"
import { presentationFor, validateProduct, validateWorkflowProfile } from "./prompts.mjs"

function repoRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..")
}

const sandbox = join(repoRoot(), "history/software-factory/offline.sb")

function runObserver(buildManifest, preview) {
  const root = repoRoot()
  const buildDir = buildManifest.buildDir
  const releaseDir = join(buildDir, "release")
  const obsDir = join(buildDir, "observations")
  mkdirSync(obsDir, { recursive: true, mode: 0o700 })

  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: "14.0" }
  const observerO = join(obsDir, "observer.o")
  execFileSync("clang", ["-Wall", "-O2", "-fobjc-arc", "-DAPRON_FACTORY_OBSERVE", "-c", join(root, "history/native/observe.m"), "-o", observerO], {
    env,
    stdio: "inherit",
  })

  const observerBin = join(obsDir, "Relay-observer")
  const windowO = join(releaseDir, "window.o")
  const coreObj = join(releaseDir, buildManifest.coreObject)
  assert.equal(sha256(readFileSync(windowO)), buildManifest.platformLibrary["window.o"], "window.o changed since build")
  assert.equal(sha256(readFileSync(coreObj)), buildManifest.coreObjectSha256, "Core object changed since build")

  if (buildManifest.language === "swift") {
    execFileSync(
      "swiftc",
      [coreObj, windowO, observerO, "-framework", "AppKit", "-framework", "Security", "-o", observerBin],
      { env, stdio: "inherit" },
    )
  } else {
    execFileSync(
      "clang",
      ["-O2", "-Wl,-S", observerO, windowO, coreObj, "-framework", "Foundation", "-framework", "AppKit", "-framework", "Security", "-o", observerBin],
      { env, stdio: "inherit" },
    )
  }

  const profileId = randomUUID()
  const phases = {}
  const home = join(obsDir, profileId)
  mkdirSync(home,{ mode:0o700 })
  const driver=join(home,"observer")
  copyFileSync(observerBin,driver)
  assert.equal(sha256(readFileSync(driver)),sha256(readFileSync(observerBin)))
  const run = (id, phase) => execFileSync(
      "/usr/bin/sandbox-exec",
      ["-D", "WORK=" + home, "-f", sandbox, driver, id, phase],
      { env:{ HOME:home,TMPDIR:home,CFFIXED_USER_HOME:home,PATH:"/usr/bin:/bin" }, cwd:home, encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
    )
  for (const phase of ["first", "restart"]) {
    const stdout = run(profileId, phase)
    writeFileSync(join(obsDir, `Relay-${phase}.json`), stdout, { mode: 0o600 })
    phases[phase] = JSON.parse(stdout)
  }

  const previews = []
  if (preview) {
    run(join(home, "relay"), "preview")
    const destination = join(buildDir, "previews")
    mkdirSync(destination, { mode:0o700 })
    for (const suffix of ["", "-welcome", "-full-light", "-full-dark", "-compact-light", "-compact-dark", "-custom", "-reply"]) {
      const filename = "relay" + suffix + ".png"
      const bytes = readFileSync(join(home, filename))
      assert.equal(bytes.subarray(0,8).toString("hex"), "89504e470d0a1a0a")
      assert.ok(bytes.readUInt32BE(16) >= 770 && bytes.readUInt32BE(20) >= 536)
      writeFileSync(join(destination,filename), bytes, {flag:"wx",mode:0o600})
      previews.push({filename, sha256:sha256(bytes)})
    }
  }
  return {
    previews,
    observerBin,
    observerSha256: sha256(readFileSync(observerBin)),
    first: phases.first,
    restart: phases.restart,
  }
}

export function gradeTriage(triage) {
  const checks = {
    "keyboard-inbox": () =>
      same(triage.initial, ["ops/101", "dev/102"]) &&
      same(triage.keys, ["j", "k", "j"]) &&
      same(triage.selected, ["dev/102", "ops/101", "dev/102"]) &&
      triage.afterArrival === "dev/102" &&
      same(triage.pointerEvents, []),
    "draft-focus": () =>
      same(triage.replyKeys, ["r", "j", "k", "d", "Escape", "r", "Return"]) &&
      triage.afterEscape === "dev/102" &&
      triage.restoredText === "jkd" &&
      same(triage.whileTyping, []),
    "reply-routing": () => {
      const [frame] = triage.sent ?? []
      return (
        triage.sent?.length === 1 &&
        frame.method === "message" &&
        typeof frame.id === "string" &&
        frame.id.length > 0 &&
        same(frame.params, { room_id: "dev", reply_to: { message_id: "102" }, body: { text: "jkd" } })
      )
    },
    "local-resolution": () =>
      triage.resolveKey === "d" &&
      same(triage.resolveWrites, []) &&
      same(triage.remaining, ["ops/101", "ops/103"]) &&
      same(triage.restarted, ["ops/101", "ops/103"]) &&
      same(triage.otherServer, ["dev/102"]),
  }

  const failed = []
  for (const [name, fn] of Object.entries(checks)) {
    let ok = false
    try {
      ok = Boolean(fn())
    } catch {
      ok = false
    }
    if (!ok) failed.push(name)
  }
  return {
    passed: Object.keys(checks).length - failed.length,
    total: Object.keys(checks).length,
    failed,
    ok: failed.length === 0,
  }
}

function verifyWorkflowPolicy(buildDir, product) {
  const expectedProfile = validateWorkflowProfile(product.features.workflow.profile)
  const messages = [
    { message_id: "1", body: { text: "Alert about " + expectedProfile.first.toUpperCase() } },
    // Trigger words are arbitrary lowercase letters. Negative cases must never contain one.
    { message_id: "2", body: { text: "42!" } },
    { message_id: "3", body: { text: "checking the " + expectedProfile.second + " status" } },
    { message_id: "4", body: { text: "☕ 10:30" } },
  ]
  const out = invoke(
    "Relay",
    [{ profile: true }, { focus: messages }, { focus: [] }, { focus: messages.toReversed() }],
    buildDir,
  )
  assert.deepEqual(out, [
    { profile: expectedProfile },
    { ids: ["1", "3"] },
    { ids: [] },
    { ids: ["3", "1"] },
  ])
  return { ok: true, profile: expectedProfile, checkedMessages: messages.length }
}

// Language-independent behavioral check for inbox policy (including @mention prioritization while preserving numeric sorting).
export function verifyInboxPolicy(buildDir, product) {
  const prioritizeMentions = Boolean(product.features.inbox.policy.prioritizeMentions)
  const msg = (room_id, message_id, fromId, text, mentions) => ({
    frame: {
      method: "message",
      params: {
        room_id,
        message_id,
        log_id: message_id,
        from: { user_id: fromId, name: fromId },
        body: mentions ? { text, mentions } : { text },
      },
    },
  })

  const events = [
    { reset: true, user: "self" },
    msg("ops", "2", "alice", "general update"),
    msg("dev", "10", "bob", "hey @selfie lookalike should not match"),
    msg("ops", "12", "carol", "please check this @SELF right now"),
    msg("dev", "20", "dave", "regular message"),
    msg("ops", "100", "erin", "structured mention notice", ["self"]),
    msg("ops", "105", "self", "own message excluded from inbox"),
    { key: "j", index: 0 },
    { resolved: ["12"] },
    { resolved: ["20"] },
    { resolved: [] },
    { frame: { method: "room_update", params: {
      joined: [{ room_id: "dev", title: "Builds", log_id: "500" }],
      updated: [{ room_id: "ops", title: "Alerts", log_id: "502" }],
      memberships: [{ room_id: "dev", log_id: "503", members: [{user: {user_id: "peer", name:"Kim"},joined:true}] }]
    }}},
    { frame: {method: "room_update", params: {updated: [{room_id:"ops",title:"Stale",log_id:"42"}]}}}

  ]
  const out = invoke("Relay", events, buildDir)
  const beforeResolve = out[6].inbox.map((m) => m.message_id)
  const expectedBefore = prioritizeMentions ? ["12", "100", "2", "10", "20"] : ["2", "10", "12", "20", "100"]
  assert.deepEqual(
    beforeResolve,
    expectedBefore,
    `Inbox ordering mismatch for prioritizeMentions=${prioritizeMentions}: got ${JSON.stringify(beforeResolve)}`,
  )
  assert.equal(out[7].index, 1, "J cursor step should move from 0 to 1")
  const afterResolve = out[8].inbox.map((m) => m.message_id)
  const expectedAfter = expectedBefore.filter((id) => id !== "12")
  assert.deepEqual(afterResolve, expectedAfter, "Resolved message must disappear while preserving inbox ordering")

  assert.deepEqual(out[9].inbox.map(m=>m.message_id),expectedBefore.filter(id=>id!=="20"),"Resolved snapshot must replace prior IDs")
  assert.deepEqual(out[10].inbox.map(m=>m.message_id),expectedBefore,"Undo must restore all unread IDs")
  for(const state of out.slice(11)){
    assert.deepEqual(state.rooms.map(r=>[r.room_id,r.title]),[["dev","Builds"],["ops","Alerts"]])
    assert.deepEqual(state.rooms[0].members,[{user_id:"peer",name:"Kim"}])
  }
  return {
    ok: true,
    afterUndoOrder:out[10].inbox.map(m=>m.message_id),
    roomTitles:out.at(-1).rooms.map(r=>r.title),
    prioritizeMentions,
    observedOrder: beforeResolve,
    afterResolveOrder: afterResolve,
  }
}

// Deterministic property/fuzz test using the exact pinned seed and corpus from history/factory/hidden.mjs.
async function verifyPropertyFuzz(buildDir, expectedExecSha) {
  const vectors = await fuzzCases()
  const runs = vectors.map((values) => {
    const ids = values.map((n) => String(n + 1))
    const events = ids.map((id) => ({
      frame: {
        method: "message",
        params: { room_id: "ops", message_id: id, log_id: id, body: { text: id }, from: { user_id: "peer" } },
      },
    }))
    const sorted = [...new Set(ids)].sort((a, b) => Number(a) - Number(b))
    const cursor = String(values[0])
    const draft = "draft " + ids[0]
    return {
      input: [
        { reset: true, user: "self" },
        ...events,
        events[0],
        { resolved: [sorted[0]] },
        { bounds: { room: "ops", cursor, head: "300" } },
        { compose: draft, room: "ops" },
      ],
      expected: {
        sorted,
        remaining: sorted.slice(1),
        bounds: { room_id: "ops", after: String(+cursor + 1), before: "300" },
        request: { room_id: "ops", body: { text: draft } },
      },
    }
  })

  const events = runs.flatMap((r) => r.input)
  assert.equal(sha256(readFileSync(executable("Relay", buildDir))), expectedExecSha)
  const start = performance.now()
  const rows = await invokeAsync("Relay", events, buildDir)
  const ms = performance.now() - start
  assert.ok(ms < 15_000, "15s replay property budget exceeded")
  assert.deepEqual(await invokeAsync("Relay", events, buildDir), rows, "Replay changed across restarts")

  let end = 0
  const transcript = runs.map(({ input, expected }) => {
    end += input.length
    const state = rows[end - 3]
    assert.equal(state.rooms.length, 1)
    const ids = state.rooms[0].messages.map((m) => m.message_id)
    assert.deepEqual(ids, expected.sorted)
    assert.equal(state.rooms[0].room_id, "ops")
    assert.deepEqual(rows[end - 2], expected.bounds)
    assert.deepEqual(rows[end - 1].request, expected.request)
    assert.deepEqual(state.inbox.map((m) => m.message_id), expected.remaining)
    return [ids, rows[end - 2], rows[end - 1].request.body.text]
  })

  return {
    ok: true,
    seed: FUZZ_SEED,
    cases: runs.length,
    events: events.length,
    ms,
    projectionDigest: sha256(
      JSON.stringify(transcript.map(([ids, bounds, text]) => [ids, bounds.after, bounds.before, text])),
    ),
  }
}

// Negative mutation controls proving the verifier fails CLOSED on broken clients.
export async function runNegativeMutationControls() {
  const baseCapture = control()
  const baseResult = await grade(baseCapture)
  assert.equal(baseResult.ok, true)

  const mutations = [
    ["native-process", (c) => c.native.images.push("Electron Framework")],
    ["auth-barrier", (c) => c.signIn.beforeServer.push(c.send)],
    ["delivery-order", (c) => c.delivery.replyFirst.push("101")],
    ["reconnect-boundary", (c) => { c.recovery.history.params.after = "9" }],
    ["desktop-isolation", (c) => c.desktop.otherServer.push("unsent")],
    ["safe-rendering", (c) => c.desktop.remoteFetches.push("blocked")],
  ]
  for (const [expectedFail, mutate] of mutations) {
    const mutated = control()
    mutate(mutated)
    const res = await grade(mutated)
    assert.equal(res.ok, false, "Mutant must fail: " + expectedFail)
    assert.deepEqual(res.failed, [expectedFail])
  }

  const badTriage = gradeTriage({
    initial: ["ops/101", "dev/102"],
    keys: ["j", "k", "j"],
    selected: ["ops/101", "ops/101", "dev/102"],
    afterArrival: "dev/102",
    pointerEvents: [],
    replyKeys: ["r", "j", "k", "d", "Escape", "r", "Return"],
    afterEscape: "dev/102",
    restoredText: "jkd",
    whileTyping: [],
    sent: [],
    resolveKey: "d",
    resolveWrites: [{ method: "message" }],
    remaining: ["ops/101"],
    restarted: ["ops/101"],
    otherServer: [],
  })
  assert.equal(badTriage.ok, false)
  assert.deepEqual(badTriage.failed, ["keyboard-inbox", "reply-routing", "local-resolution"])

  return { ok: true, checkedMutants: mutations.length + 1 }
}

export function verifyPresentation(product, observed) {
  const ui = presentationFor(product)
  const expected = {
    privateOnLaunch: ui.privateOnLaunch,
    slashSearch: ui.slashSearch,
    messageSize: ui.reading === "large" ? 18 : 15,
    accentRGB: {indigo:[270,230,630], teal:[15,370,380], ember:[640,210,100]}[ui.accent],
  }
  for (const phase of ["first", "restart"]) {
    assert.deepEqual(observed[phase]?.presentation, expected, "AppKit choices differ on " + phase)
  }
  return {ok:true, first:observed.first.presentation, restart:observed.restart.presentation}
}

export async function verifyBuiltClient({ buildDir, product, preview = false }) {
  validateProduct(product)
  const dir = resolve(buildDir)
  const manifestPath = join(dir, "build-manifest.json")
  assert.ok(existsSync(manifestPath), "Missing build-manifest.json at " + manifestPath)
  const buildManifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  assert.deepEqual(buildManifest.toolchain.presentation, presentationFor(product))
  assert.equal(buildManifest.language, product.language, "Build language differs from product.json")

  assert.equal(buildManifest.productDigest,sha256(canonicalJson(product)))
  assert.equal(buildManifest.toolchainSha256,sha256(canonicalJson(buildManifest.toolchain)))
  assert.equal(buildManifest.toolchain.builder,sha256(readFileSync(join(repoRoot(),"history/software-factory/build.mjs"))))
  const run=JSON.parse(readFileSync(join(buildManifest.workspaceDir,"..","run-report.json")))
  assert.equal(run.executionId,buildManifest.executionId)
  assert.equal(run.hydratedManifestSha256,buildManifest.seedDigest)
  assert.deepEqual(run.steps.map(({stepKey,originExecutionId,evidenceDigest,sha256,path})=>({stepKey,originExecutionId,evidenceDigest,sha256,path})),buildManifest.records)
  for(const {path,sha256:digest} of buildManifest.records){
    assert.ok(/^(src\/[a-z]+\.(rs|swift)|spec\/architecture\.md)$/.test(path))
    assert.equal(digest,sha256(readFileSync(join(buildManifest.workspaceDir,path))))
    if(path.startsWith("src/"))assert.equal(digest,buildManifest.inputs[path])
  }
  assert.equal(buildManifest.buildDir,dir)
  for (const file of ["main.c","window.h","window.m"]) {
    const path="clients/support/"+file
    assert.equal(sha256(readFileSync(join(repoRoot(),path))),buildManifest.platformLibrary[path],"Platform library changed since compilation")
  }
  assert.equal(buildManifest.coreObject,product.language==="swift"?"core_swift.o":"librelay.a")
  const binaryPath = executable("Relay", dir)
  assert.equal(sha256(readFileSync(binaryPath)), buildManifest.executableSha256, "Release binary modified since build")

  // 1. Existing unmodified history/native/verify.mjs (30 wire variants, endpoint safety, bounds, compose, drop, J/K, inbox).
  const wireObservation = await verifyWire("Relay", dir)
  assert.equal(wireObservation.executableSha256, buildManifest.executableSha256)

  // 2. Independent history/native/observe.m offscreen AppKit integration test (first + restart, outbound IP denied).
  const observed = runObserver(buildManifest, preview)
  const presentation = verifyPresentation(product, observed)
  const { account, rendering, draft, triage, customSession, presentation: _presentation, ...session } = observed.first
  assert.deepEqual(account, {
    guestWrites: 0, rejectedPages: 4, rejectedCallbacks: 6, pkce: true,
    draftTransfer: "explicit", reconnect: "token", deniedDraft: "kept",
  }, "AppKit account sign-in, permissions or draft checks did not pass")
  assert.equal(customSession, true, "observe.m customSession must pass for configured workflow profile")
  assert.ok(triage && observed.restart.triage, "observe.m must execute triage path (apron_triage() == 1)")

  const fullCapture = {
    ...session,
    releaseSha256: buildManifest.executableSha256,
    native: { ...session.native, executableSha256: observed.observerSha256 },
    projections: wireObservation.projections,
    desktop: { ...draft, ...observed.restart.draft, ...rendering },
  }

  // 3. Existing unmodified history/apron/eval.mjs grade() (41/41 desktop + wire checks).
  const evalScore = await grade(fullCapture)
  assert.equal(evalScore.ok, true, "eval.mjs failed checks: " + JSON.stringify(evalScore.failed))
  assert.equal(evalScore.passed, 41)
  assert.equal(evalScore.total, 41)

  // 4. Common triage inbox suite (4/4).
  const mergedTriage = { ...triage, ...observed.restart.triage }
  const triageScore = gradeTriage(mergedTriage)
  assert.equal(triageScore.ok, true, "Triage checks failed: " + JSON.stringify(triageScore.failed))

  // 5. Common workflow policy suite.
  const workflowScore = verifyWorkflowPolicy(dir, product)

  // 6. Common inbox policy / mention prioritization behavior verification.
  const inboxPolicyScore = verifyInboxPolicy(dir, product)

  // 7. Common property/fuzz suite (95 cases, 1127 events).
  const propertyScore = await verifyPropertyFuzz(dir, buildManifest.executableSha256)

  // 8. Negative mutation controls.
  const negativeControls = await runNegativeMutationControls()

  const report = {
    schema: "apron-factory/verification-report/v1",
    language: buildManifest.language,
    executionId:buildManifest.executionId,
    toolchainSha256:buildManifest.toolchainSha256,
    manifestSha256:sha256(readFileSync(manifestPath)),
    compiler: buildManifest.compiler,
    compilerVersion: buildManifest.compilerVersion,
    executableSha256: buildManifest.executableSha256,
    observerSha256: observed.observerSha256,
    apronDesktopV11: evalScore,
    triage: triageScore,
    presentation,
    account,
    previews: observed.previews,
    workflow: workflowScore,
    inboxPolicy: inboxPolicyScore,
    propertyFuzz: propertyScore,
    negativeControls,
    ok: true,
  }
  writeFileSync(join(dir, "verification-report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 })
  return report
}
