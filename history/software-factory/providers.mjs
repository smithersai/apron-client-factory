// Narrow, input-only, provenance-tracked inference providers for the Apron Software Factory.
// Supports:
//   - offline : strictly forbids inference (for verified replay & CI)
//   - cli     : invokes a user-configured authorized CLI in a clean input-only workspace
//   - local   : invokes local Qwen2.5-Coder 3B via history/factory/local.mjs (no paid APIs)
//   - fixture : isolated test-only deterministic provider (requires explicit env & temp dir)
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { localRuntime, modelID as LOCAL_MODEL_ID } from "../factory/local.mjs"
import { sha256 } from "./cache.mjs"

const execFileAsync = promisify(execFile)

export class OfflineCacheMissError extends Error {
  constructor(stepId, action, stepKey, language, model) {
    super(`Offline replay cache miss for ${action} (${stepId}, language=${language}, model=${model}, stepKey=${stepKey}). Inference is prohibited in offline/replay mode.`)
    this.name = "OfflineCacheMissError"
    this.code = "OFFLINE_CACHE_MISS"
    this.stepId = stepId
    this.action = action
    this.stepKey = stepKey
    this.language = language
    this.model = model
  }
}

export function stripSingleCodeFence(raw) {
  const trimmed = raw.trim()
  const match = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/)
  if (match) return match[1].trim()
  return trimmed
}

export function validateGeneratedArtifact(step, language, content) {
  assert.equal(typeof content, "string", "Generated output must be a UTF-8 string")
  assert.ok(!content.includes("\0"), "Generated output must not contain NUL bytes")
  const text = content.trim()
  assert.ok(text.length > 0, "Generated output is empty for " + step.path)
  assert.ok(Buffer.byteLength(text, "utf8") <= 256 * 1024, "Generated output exceeds 256 KiB limit: " + step.path)

  if (step.id === "spec") {
    return text + "\n"
  }

  // Reject unfinished stubs or placeholders.
  if (/\b(?:todo|unimplemented)!\s*\(|fatalError\(\s*"not implemented/i.test(text) || /\/\/\s*TODO\b/i.test(text)) {
    throw Error("Generated output contains unfinished placeholder in " + step.path)
  }

  // Reject unsafe side-effect primitives in core logic (networking/AppKit/Keychain live solely in clients/support).
  if (/\b(URLSession|Process\s*\(|std::process::Command|TcpStream|UdpSocket|tungstenite|popen\s*\()/.test(text)) {
    throw Error("Generated core module attempts disallowed process/network API in " + step.path)
  }

  // Enforce target language purity.
  if (language === "swift") {
    if (/#\[(?:unsafe\()?no_mangle\)?\]|extern\s+"C"|use\s+serde_json/.test(text)) {
      throw Error("Rust syntax leaked into Swift artifact: " + step.path)
    }
    if (step.id === "integration") {
      for (const sym of ["apron_event", "apron_free", "apron_triage"]) {
        if (!text.includes(`@_cdecl("${sym}")`)) {
          throw Error(`Swift integration missing required @_cdecl("${sym}") export`)
        }
      }
    }
  } else if (language === "rust") {
    if (/@_cdecl\(|^\s*import\s+Foundation\b/m.test(text)) {
      throw Error("Swift syntax leaked into Rust artifact: " + step.path)
    }
    if (step.id === "integration") {
      for (const modName of ["contracts", "reducer", "inbox", "composer", "workflow"]) {
        if (!new RegExp(`^\\s*(?:pub\\s+)?mod\\s+${modName}\\s*;`, "m").test(text)) {
          throw Error(`Rust integration missing required module declaration: mod ${modName};`)
        }
      }
      for (const sym of ["apron_event", "apron_free", "apron_triage"]) {
        if (!new RegExp(`extern\\s+"C"\\s+fn\\s+${sym}\\b`).test(text)) {
          throw Error(`Rust integration missing required extern "C" fn ${sym}`)
        }
      }
    }
  } else {
    throw Error("Unsupported language: " + language)
  }

  return text + "\n"
}

function parseProviderStdout(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) throw Error("Provider returned empty stdout")
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && typeof parsed.content === "string") {
        return {
          text: stripSingleCodeFence(parsed.content),
          tokens: Number.isInteger(parsed.tokens) && parsed.tokens >= 0 ? parsed.tokens : null,
        }
      }
    } catch {
      // Plain source file beginning with '{' falls through cleanly.
    }
  }
  return { text: stripSingleCodeFence(trimmed), tokens: null }
}

function prepareInputOnlyWorkspace(requestPayload, upstreamFiles) {
  const scratch = mkdtempSync(join(tmpdir(), "apron-input-only-"))
  const inputsDir = join(scratch, "inputs")
  mkdirSync(inputsDir, { recursive: true, mode: 0o700 })
  for (const file of upstreamFiles) {
    assert.ok(!file.path.startsWith("/") && !file.path.includes(".."), "Unsafe upstream path")
    const dest = join(inputsDir, file.path)
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
    writeFileSync(dest, file.content, { flag: "wx", mode: 0o400 })
  }
  writeFileSync(join(scratch, "request.json"), JSON.stringify(requestPayload, null, 2) + "\n", {
    flag: "wx",
    mode: 0o400,
  })
  return scratch
}

export async function createProvider(options = {}) {
  const kind = options.provider ?? "offline"
  if (kind === "offline") {
    const model = options.model ?? "unspecified"
    const identity = {
      provider: options.providerId ?? "cli",
      model,
      tools: options.tools ?? (options.providerId === "local-llama" ? ["sandbox-exec","llama-completion"] : ["input-only-fs"]),
    }
    return {
      kind: "offline",
      identity,
      async generate({ step, stepKey, language }) {
        throw new OfflineCacheMissError(step.id, step.actionName, stepKey, language, identity.model)
      },
      async close() {},
    }
  }

  if (kind === "cli") {
    const cmd = options.cliCmd ?? process.env.APRON_FACTORY_CLI_CMD
    if (!cmd || !cmd.trim()) {
      throw Error("CLI provider requires --cli-cmd <executable> or APRON_FACTORY_CLI_CMD")
    }
    const cliArgs = options.cliArgs ?? []
    const model = options.model ?? process.env.APRON_FACTORY_MODEL ?? "gemini-4-neon-xhigh"
    const timeoutMs = options.timeoutMs ?? 240_000
    const identity = {
      provider: options.providerId ?? "cli",
      model,
      tools: ["input-only-fs"],
    }
    return {
      kind: "cli",
      identity,
      async generate({ step, language, system, prompt, task, specSlice, upstreamFiles }) {
        const requestPayload = {
          schema: "apron-factory/provider-request/v1",
          stepId: step.id,
          action: step.actionName,
          language: step.languageDependent ? language : "language-independent",
          model,
          outputPath: step.path,
          system,
          prompt,
          task,
          specSlice,
          upstreamFiles: upstreamFiles.map(({ path, sha256: digest }) => ({ path, sha256: digest })),
        }
        const scratch = prepareInputOnlyWorkspace(requestPayload, upstreamFiles)
        try {
          const { stdout } = await new Promise((resolvePromise, rejectPromise) => {
            const child = execFile(
              cmd,
              cliArgs,
              {
                cwd: scratch,
                timeout: timeoutMs,
                maxBuffer: 8 * 1024 * 1024,
                encoding: "utf8",
                env: {
                  PATH: process.env.PATH ?? "/usr/bin:/bin",
                  HOME: process.env.HOME ?? scratch,
                  TMPDIR: scratch,
                  APRON_INPUT_DIR: scratch,
                  APRON_STEP_ID: step.id,
                  APRON_ACTION: step.actionName,
                  APRON_LANGUAGE: step.languageDependent ? language : "language-independent",
                  APRON_MODEL: model,
                  APRON_OUTPUT_PATH: step.path,
                },
              },
              (err, out, errOut) => {
                if (err) {
                  rejectPromise(Error(`CLI provider failed for ${step.path}: ${err.message}${errOut ? "\n" + errOut.slice(-1000) : ""}`))
                  return
                }
                resolvePromise({ stdout: out, stderr: errOut })
              },
            )
            child.stdin.end(JSON.stringify(requestPayload))
          })
          const parsed = parseProviderStdout(stdout)
          const content = validateGeneratedArtifact(step, language, parsed.text)
          return { content, tokens: parsed.tokens, costUSD: null }
        } finally {
          rmSync(scratch, { recursive: true, force: true })
        }
      },
      async close() {},
    }
  }

  if (kind === "local") {
    const runRoot = options.runRoot ?? mkdtempSync(join(tmpdir(), "apron-local-"))
    const modelDir = options.localDir ?? process.env.FACTORY_LOCAL_DIR
    const runtime = await localRuntime(runRoot, modelDir)
    const identity = {
      provider: "local-llama",
      model: LOCAL_MODEL_ID,
      tools: ["sandbox-exec", "llama-completion"],
    }
    const maxTokensByRole = {
      spec: 1024,
      contract: 2048,
      implementation: 3072,
      integration: 3072,
    }
    return {
      kind: "local",
      identity,
      async generate({ step, language, system, task }) {
        const maxTokens = maxTokensByRole[step.role] ?? 2048
        const { text, tokens } = await runtime.generate(task, system, maxTokens, undefined, options.timeoutMs ?? 240_000)
        const content = validateGeneratedArtifact(step, language, stripSingleCodeFence(text))
        return { content, tokens, costUSD: 0 }
      },
      async close() {
        runtime.close()
      },
    }
  }

  if (kind === "fixture") {
    // Strictly isolated test harness provider only. Never uses network or repo source trees.
    assert.ok(process.env.NODE_TEST_CONTEXT,"Fixture authoring is limited to Node tests")
    const scriptPath = options.fixtureScript
    if (!scriptPath) {
      throw Error("Test fixtures require an explicit script")
    }
    const resolvedScript = realpathSync(resolve(scriptPath))
    assert.ok(resolvedScript.startsWith(realpathSync(tmpdir()) + "/apron-factory-test-"))
    const model = "fixture-model-v1"
    const identity = {
      provider: "fixture",
      model,
      tools: ["input-only-fs"],
    }
    return {
      kind: "fixture",
      identity,
      async generate({ step, language, system, prompt, task, specSlice, upstreamFiles }) {
        const requestPayload = {
          schema: "apron-factory/provider-request/v1",
          stepId: step.id,
          action: step.actionName,
          language: step.languageDependent ? language : "language-independent",
          model,
          outputPath: step.path,
          system,
          prompt,
          task,
          specSlice,
          upstreamFiles: upstreamFiles.map(({ path, sha256: digest }) => ({ path, sha256: digest })),
        }
        const scratch = prepareInputOnlyWorkspace(requestPayload, upstreamFiles)
        try {
          const { stdout } = await new Promise((resolvePromise, rejectPromise) => {
            const child = execFile(
              process.execPath,
              [resolvedScript],
              {
                cwd: scratch,
                timeout: 30_000,
                maxBuffer: 4 * 1024 * 1024,
                encoding: "utf8",
                env: {
                  PATH: dirname(process.execPath),
                  HOME: scratch,
                  TMPDIR: scratch,
                  APRON_INPUT_DIR: scratch,
                },
              },
              (err, out, errOut) => {
                if (err) {
                  rejectPromise(Error(`Fixture provider failed for ${step.path}: ${err.message}${errOut ? "\n" + errOut : ""}`))
                  return
                }
                resolvePromise({ stdout: out })
              },
            )
            child.stdin.end(JSON.stringify(requestPayload))
          })
          const parsed = parseProviderStdout(stdout)
          const content = validateGeneratedArtifact(step, language, parsed.text)
          return { content, tokens: parsed.tokens ?? Math.ceil(Buffer.byteLength(content) / 4), costUSD: 0 }
        } finally {
          rmSync(scratch, { recursive: true, force: true })
        }
      },
      async close() {},
    }
  }

  throw Error("Unsupported provider kind: " + String(kind))
}

export function providerIdentityDigest(identity) {
  return sha256(JSON.stringify({
    provider: identity.provider,
    model: identity.model,
    tools: [...(identity.tools ?? [])].sort(),
  }))
}
