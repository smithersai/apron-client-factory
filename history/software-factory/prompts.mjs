// Pure product intent validation, editing, and exact per-step prompt/slice construction.
// Contains no prewritten client source implementations or code templates.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const FEATURE_NAMES = ["contracts", "reducer", "inbox", "composer", "workflow", "integration"]
const LANGUAGES = ["swift", "rust"]
const REQUIRED_EXPORTS = ["apron_event", "apron_free", "apron_triage"]

// These choices only affect the compiled host. They never change core author prompts.
export const DEFAULT_PRESENTATION = Object.freeze({
  accent: "indigo", reading: "standard", privateOnLaunch: false, slashSearch: false,
})

function onlyKeys(value, names, at) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), at + " must be an object")
  for (const name of Object.keys(value)) {
    assert.ok(names.includes(name), "Unsupported choice " + at + "." + name)
  }
}

export function presentationFor(product) {
  const ui = product.presentation === undefined ? DEFAULT_PRESENTATION : product.presentation
  onlyKeys(ui, Object.keys(DEFAULT_PRESENTATION), "presentation")
  assert.ok(["indigo", "teal", "ember"].includes(ui.accent), "Use indigo, teal or ember for accent")
  assert.ok(["standard", "large"].includes(ui.reading), "Use standard or large for reading")
  assert.equal(typeof ui.privateOnLaunch, "boolean", "privateOnLaunch must be boolean")
  assert.equal(typeof ui.slashSearch, "boolean", "slashSearch must be boolean")
  return ui
}

export function validateWorkflowProfile(profile) {
  onlyKeys(profile, ["label", "triggers", "draft"], "workflow.profile")
  assert.ok(profile && typeof profile === "object", "workflow.profile must be an object")
  assert.equal(typeof profile.label, "string", "workflow.profile.label must be a string")
  assert.equal(profile.label.trim(), profile.label)
  assert.match(profile.label, /^[A-Z][a-zA-Z ]{2,12}$/, "workflow.profile.label must match ^[A-Z][a-zA-Z ]{2,12}$")
  assert.ok(Array.isArray(profile.triggers) && profile.triggers.length === 2, "workflow.profile.triggers must have 2 triggers")
  const [first, second] = profile.triggers
  for (const word of [first, second]) {
    assert.equal(typeof word, "string")
    assert.equal(word.trim(), word)
    assert.match(word, /^[a-z]{3,18}$/, "workflow trigger must match ^[a-z]{3,18}$")
  }
  assert.ok(!first.includes(second) && !second.includes(first), "workflow triggers must be independent")
  assert.equal(typeof profile.draft, "string", "workflow.profile.draft must be a string")
  assert.equal(profile.draft.trim(), profile.draft)
  assert.match(profile.draft, /^[A-Z][a-zA-Z ,'-]{15,90}[.!?]$/, "workflow.profile.draft must be one safe English sentence")
  return {
    label: profile.label,
    first,
    second,
    draft: profile.draft,
  }
}

export function validateProduct(raw) {
  assert.ok(raw && typeof raw === "object" && !Array.isArray(raw), "Product intent must be a JSON object")
  onlyKeys(raw, ["version", "product", "protocol", "language", "hostAbi", "features", "presentation"], "product")
  presentationFor(raw)
  onlyKeys(raw.hostAbi, ["triage", "exports", "platformLibrary"], "hostAbi")
  onlyKeys(raw.features, FEATURE_NAMES, "features")
  assert.equal(raw.version, 1, "Product intent version must be 1")
  assert.equal(typeof raw.product, "string")
  assert.ok(raw.product.trim().length > 0, "Product name is required")
  assert.equal(raw.protocol, "apron-v11", "Protocol must be apron-v11")
  assert.ok(LANGUAGES.includes(raw.language), "language must be 'swift' or 'rust'")
  assert.ok(raw.hostAbi && typeof raw.hostAbi === "object", "hostAbi is required")
  assert.equal(raw.hostAbi.triage, 1, "hostAbi.triage must be 1 for both Swift and Rust")
  assert.deepEqual([...raw.hostAbi.exports].sort(), [...REQUIRED_EXPORTS].sort(), "hostAbi.exports mismatch")
  assert.equal(raw.hostAbi.platformLibrary, "clients/support", "hostAbi.platformLibrary must be clients/support")
  assert.ok(raw.features && typeof raw.features === "object", "features object is required")
  for (const name of FEATURE_NAMES) {
    const feat = raw.features[name]
    const extra = name === "inbox" ? ["policy"] : name === "workflow" ? ["profile"] : []
    onlyKeys(feat, ["summary", "requirements", ...extra], "features." + name)
    assert.ok(feat && typeof feat === "object", "Missing feature: " + name)
    assert.equal(typeof feat.summary, "string")
    assert.ok(feat.summary.trim().length >= 10, "Feature summary too short: " + name)
    assert.ok(Array.isArray(feat.requirements) && feat.requirements.length > 0, "Feature requirements required: " + name)
    for (const req of feat.requirements) {
      assert.equal(typeof req, "string")
      assert.ok(req.trim().length > 0, "Empty requirement in " + name)
    }
  }
  const policy = raw.features.inbox.policy
  onlyKeys(policy, ["prioritizeMentions", "excludeSelf", "excludeResolved", "notes"], "features.inbox.policy")
  assert.ok(policy && typeof policy === "object", "features.inbox.policy is required")
  assert.equal(typeof policy.prioritizeMentions, "boolean", "inbox.policy.prioritizeMentions must be boolean")
  assert.equal(policy.excludeSelf, true, "Relay triage requires excludeSelf=true")
  assert.equal(policy.excludeResolved, true, "Relay triage requires excludeResolved=true")
  assert.ok(Array.isArray(policy.notes), "inbox.policy.notes must be an array")
  for (const note of policy.notes) {
    assert.equal(typeof note, "string")
    assert.ok(note.trim().length > 0)
  }
  validateWorkflowProfile(raw.features.workflow.profile)
  return raw
}

export function loadProduct(filePath) {
  return validateProduct(JSON.parse(readFileSync(filePath, "utf8")))
}

export function editProduct(product, edits = {}) {
  const next = structuredClone(validateProduct(product))
  if (edits.language !== undefined) next.language = edits.language
  if (edits.prioritizeMentions !== undefined) {
    next.features.inbox.policy.prioritizeMentions = Boolean(edits.prioritizeMentions)
  }
  if (edits.inboxNote !== undefined) {
    next.features.inbox.policy.notes = [...next.features.inbox.policy.notes, String(edits.inboxNote).trim()]
  }
  if (edits.clearInboxNotes) {
    next.features.inbox.policy.notes = []
  }
  if (edits.workflowLabel !== undefined) next.features.workflow.profile.label = edits.workflowLabel
  if (edits.workflowTriggers !== undefined) next.features.workflow.profile.triggers = [...edits.workflowTriggers]
  if (edits.workflowDraft !== undefined) next.features.workflow.profile.draft = edits.workflowDraft
  return validateProduct(next)
}

// Exact per-step intent slice so unrelated feature edits NEVER alter this step's StepKey.
export function specSliceFor(product, stepId) {
  validateProduct(product)
  switch (stepId) {
    case "spec": {
      // Language-independent! Changing product.language MUST NOT alter this slice.
      // This slice is printed verbatim in the prompt. Keep the pinned field order
      // even when a JSON editor reorders the brief's object keys.
      const { triage, exports, platformLibrary } = product.hostAbi
      const { summary, requirements } = product.features.contracts
      return {
        version: product.version,
        product: product.product,
        protocol: product.protocol,
        hostAbi: { triage, exports, platformLibrary },
        contracts: { summary, requirements },
      }
    }
    case "contracts":
      return {
        version: product.version,
        product: product.product,
        protocol: product.protocol,
        language: product.language,
        contracts: product.features.contracts,
      }
    case "reducer":
      return {
        version: product.version,
        protocol: product.protocol,
        language: product.language,
        reducer: product.features.reducer,
      }
    case "inbox":
      return {
        version: product.version,
        protocol: product.protocol,
        language: product.language,
        inbox: product.features.inbox,
      }
    case "composer":
      return {
        version: product.version,
        protocol: product.protocol,
        language: product.language,
        composer: product.features.composer,
      }
    case "workflow":
      return {
        version: product.version,
        language: product.language,
        workflow: product.features.workflow,
      }
    case "integration":
      return {
        version: product.version,
        product: product.product,
        protocol: product.protocol,
        language: product.language,
        hostAbi: product.hostAbi,
        integration: product.features.integration,
      }
    default:
      throw Error("Unknown stepId: " + String(stepId))
  }
}

function targetToolchainRules(language, stepId) {
  if (language === "swift") {
    const modRule = stepId === "contracts"
      ? "Import only Foundation. All src/*.swift files compile together as one Swift 5 module (-parse-as-library -swift-version 5). Define shared types, helpers, and clear module function names/signatures so sibling files compile cleanly against this file."
      : stepId === "integration"
      ? "Import Foundation and Darwin. Do NOT redefine types from src/contracts.swift. Export exact C ABI symbols using @_cdecl(\"apron_event\"), @_cdecl(\"apron_free\"), and @_cdecl(\"apron_triage\") returning Int32(1). Use strdup/free for returned C strings."
      : "Import only Foundation. All src/*.swift files share one Swift 5 module; do NOT redeclare types from src/contracts.swift and do NOT import sibling filenames. Use exact types and helpers from src/contracts.swift."
    return "Target: macOS 14 arm64 Swift 5. " + modRule +
      " Zero external packages, zero networking, zero shell execution, zero AppKit UI (the shared Objective-C host links separately)."
  }
  const modRule = stepId === "contracts"
    ? "Rust 2021 edition, staticlib crate with ONLY std and serde_json = \"1\". Export pub types, ClientState, numeric/UTF-8 comparators, and JSON helpers so sibling modules (crate::contracts::*) compile cleanly against this file."
    : stepId === "integration"
    ? "Rust 2021 edition crate root (src/integration.rs) for staticlib with ONLY std and serde_json = \"1\". Declare mod contracts; mod reducer; mod inbox; mod composer; mod workflow; and export #[no_mangle] pub extern \"C\" fn apron_triage() -> i32 (returning 1), apron_event(*const c_char) -> *mut c_char, and apron_free(*mut c_char) using std::ffi::{CStr, CString}."
    : "Rust 2021 edition module in the shared staticlib crate with ONLY std and serde_json = \"1\". Import shared types via crate::contracts::*. Never define main() or duplicate types from contracts."
  return "Target: macOS 14 arm64 Rust stable (2021 edition, serde_json only). " + modRule +
    " Zero extra crates, zero networking, zero process execution, zero AppKit FFI beyond the three C ABI exports in integration."
}

function stepInstructions(product, step) {
  const slice = specSliceFor(product, step.id)
  if (step.id === "spec") {
    return [
      "Author the concise, language-independent architecture and module boundary specification in Markdown for " +
        product.product + " (" + product.protocol + ").",
      "Document:",
      "1. Exact C ABI boundary with the shared Objective-C host library (clients/support/window.h): apron_triage() -> 1, apron_event(json) -> json, apron_free(ptr).",
      "2. Exact JSON event dispatch surface: profile, focus, compose, key (j/k), reset, user, resolved, drop, frame -> {rooms, inbox}.",
      "3. Shared ClientState data structures, arbitrary-length decimal numeric ID ordering ('2' < '12' < '100'), and UTF-8 byte-order sorting ('+' < ':' < '@'; '110' < 'general'; '🎉' < '👍').",
      "4. Clean module boundaries between contracts, reducer, inbox, composer, workflow, and integration so all four feature modules can be authored in parallel against contracts alone.",
      "Do NOT emit target-specific Swift or Rust implementation code. Keep under 600 words.",
      "",
      "Authoritative intent slice:",
      JSON.stringify(slice, null, 2),
    ].join("\n")
  }

  const feat = product.features[step.id]
  const lines = [
    "Author the single complete file `" + step.path + "` for " + product.product + " (" + product.protocol + ").",
    "Summary: " + feat.summary,
    "",
    "Requirements:",
    ...feat.requirements.map((r, i) => `${i + 1}. ${r}`),
  ]

  if (step.id === "inbox") {
    const p = feat.policy
    lines.push(
      "",
      "Active Inbox Policy (MUST be directly implemented in code):",
      "- prioritizeMentions: " + String(p.prioritizeMentions),
      "- excludeSelf: " + String(p.excludeSelf),
      "- excludeResolved: " + String(p.excludeResolved),
      ...(p.notes.length ? ["- additionalPolicyNotes: " + p.notes.join("; ")] : []),
      p.prioritizeMentions
        ? "IMPORTANT: prioritizeMentions is TRUE. Messages that mention state.user (via body.mentions array containing state.user OR case-insensitive '@' + state.user in body.text not immediately followed by [A-Za-z0-9_]) MUST appear before non-mention unread messages, preserving numeric ascending message_id order (tie-broken by UTF-8 room_id) within both groups."
        : "IMPORTANT: prioritizeMentions is FALSE. Order unread messages purely by numeric ascending message_id (tie-broken by UTF-8 room_id).",
    )
  }

  if (step.id === "workflow") {
    const wf = validateWorkflowProfile(feat.profile)
    lines.push(
      "",
      "Active Workflow Profile (MUST match exact values):",
      JSON.stringify(wf, null, 2),
    )
  }

  if (step.id === "contracts") {
    lines.push("Keep this module under 100 lines. Store wire objects as plain JSON indexed by string keys. Do not write any application logic apart from comparators and basic JSON access. State should have default empty values. Give all sibling function declarations as comments only.")
    lines.push(
      "",
      "Cross-module conventions:",
      "- Keep all data structures and helpers self-contained and unambiguous so parallel sibling modules (reducer, inbox, composer, workflow) need no guesswork.",
      "- Include helper functions for: comparing decimal ID strings numerically (compareNumericId), comparing strings by UTF-8 byte order (compareUtf8), and holding complete message snapshots (preserving exact optional fields like body, reply_to, ext, deleted, from, room_id, log_id, message_id), room metadata (room_id, optional log_id, parent_room_id, title, description), per-(message_id, user_id) reactions with log_id, per-(room_id, user_id) memberships with log_id, known users, current user string, and resolved message_id set.",
      "- In comments at the bottom of contracts, document the exact function signatures each sibling module will implement and integration will call.",
    )
  }



  return lines.join("\n")
}

export function buildStepPrompt(product, step, upstreamFiles = []) {
  const specSlice = specSliceFor(product, step.id)
  const system = step.id === "spec"
    ? "You are authoring a language-independent architecture specification inside an isolated Smithers software factory step. Return ONLY clean Markdown text for " +
      step.path + ". No code blocks of full implementations, no tool calls, no explanations outside the file."
    : "Write one native source module. Keep it concise. Prefer a minimal direct solution. No tools or planning output. " +
      targetToolchainRules(product.language, step.id) +
      " Return ONLY the complete, compilable contents of `" + step.path + "` with no markdown commentary outside the code. No TODOs, no placeholders, no stubs."

  const prompt = stepInstructions(product, step)
  const upstreamSection = upstreamFiles.length
    ? "\n\nDeclared upstream artifacts (read-only inputs):\n" +
      upstreamFiles.map(({ path, content }) => `--- BEGIN ${path} ---\n${content}\n--- END ${path} ---`).join("\n\n")
    : ""
  const task = "Output: " + step.path + "\n\n" + prompt + upstreamSection

  return { specSlice, system, prompt, task }
}
