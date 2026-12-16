// Offline machine-local inference only. No shell, tools, server, account or
// provider credentials. Treat model answers strictly as text.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
const run = promisify(execFile)
export const modelID = "qwen2.5-coder-3b-instruct-q4-k-m-llamacpp-b13382"
export const pins = {
  "llama.tar.gz": "e55da094f98870905d23f8bfa01804c17340f1051c611ff4c0144600f1b9a044",
  "qwen.gguf": "724fb256bec1ff062b2f65e4569e871ad2e95ab2a3989723d1769c54294730b7"
}
const profile = `(version 1)
(allow default)
(deny network*)
(deny file-read-data (subpath "/Users") (subpath "/private/var/folders") (subpath "/private/tmp") (subpath "/Volumes") (subpath "/Library/Keychains"))
(allow file-read-data (literal (param "MODEL")) (subpath (param "TOOLS")) (subpath (param "SCRATCH")))
(deny file-write*)
(allow file-write* (subpath (param "SCRATCH")) (literal "/dev/null"))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.secd"))`

// A synchronous compiler can block Node's event loop while the next request
// is running. Arm a kernel deadline before exec, independent of JS timers.
// The system interpreter receives fixed code only, with no user environment.
export function timedSandbox(args, timeout, options) {
  assert.ok(Number.isSafeInteger(timeout) && timeout >= 1 && timeout <= 240000)
  const until = performance.now() + timeout
  return run("/usr/bin/perl", [
    "-MTime::HiRes=alarm",
    "-e",
    "alarm shift; exec { $ARGV[0] } @ARGV; die",
    String(timeout / 1000),
    "/usr/bin/sandbox-exec",
    ...args
  ], { ...options, timeout, killSignal: "SIGKILL" }).then((result) => {
    if (performance.now() >= until) throw Error("Local inference deadline exceeded")
    return result
  })
}

export async function localRuntime(root, dir = process.env.FACTORY_LOCAL_DIR) {
  if (!dir || process.platform !== "darwin" || process.arch !== "arm64") {
    throw Error("Local model unavailable. Configure FACTORY_LOCAL_DIR on Apple Silicon. Paid inference disabled.")
  }
  const source = realpathSync(resolve(dir))
  for (const [filename, sha] of Object.entries(pins)) {
    const path = join(source, filename)
    assert.ok(lstatSync(path).isFile())
    const digest = createHash("sha256")
    for await (const data of createReadStream(path)) digest.update(data)
    assert.equal(digest.digest("hex"), sha, "Unverified local model or runtime")
  }
  const model = join(source, "qwen.gguf")
  const tools = mkdtempSync(join(realpathSync(root), "llama-"))
  const env = { PATH: "/usr/bin:/bin", HOME: tools, TMPDIR: tools }
  execFileSync("/usr/bin/tar", ["-xzf", join(source, "llama.tar.gz"), "-C", tools], { env, timeout: 15000 })
  const executable = join(tools, "llama-b13382/llama-completion")
  return {
    close: () => rmSync(tools, { recursive: true, force: true }),
    async generate(task, system, maxTokens, grammar, remainingMs = 240000) {
      if (!Number.isFinite(remainingMs) || remainingMs < 1) throw Error("Local run time limit reached")
      assert.ok(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 8192)
      if (Buffer.byteLength(task + system) > 125000) throw Error("Local input too large")
      const scratch = mkdtempSync(join(realpathSync(root), "prompt-"))
      const file = join(scratch, "input")
      const safe = (s) => s.replaceAll("<|", "< |")
      const fileName = task.startsWith("Output: ") ? task.split("\n")[0].slice(8).split(",")[0] : ""
      const docs = fileName.endsWith(".md")
      const language = docs
        ? ""
        : fileName.endsWith(".rs")
        ? "rust"
        : fileName.endsWith(".swift")
        ? "swift"
        : fileName.endsWith(".zig")
        ? "zig"
        : fileName.endsWith(".vibe")
        ? "vibe"
        : ""
      const test = fileName.match(/^test\/([a-z]+)\.(swift|rs)$/)
      const heading = !test
        ? ""
        : language === "swift"
        ? "import Foundation\n@MainActor func check_" + test[1] + "() async throws {\n"
        : "#[test]\nfn check_" + test[1] + "() {\n"
      const restrictions = fileName.startsWith("src/contracts.") ?
        " Standalone declarations only. No local module imports." :
        language === "swift" ?
        " Import only Foundation, AppKit or Security. Use only URLSessionWebSocketTask for WebSockets and Security SecItem functions for Keychain. Never use packages. Implement the exact supplied protocol signatures." :
        language === "rust"
        ? " Only std, serde_json and tungstenite are installed. Use crate::contracts, never import this file itself."
        : ""
      const prefix = language ? "```" + language + "\n" + heading : ""
      const prompt = "<|im_start|>system\n" + safe(system) + "<|im_end|>\n<|im_start|>user\n" + safe(task) + (fileName
        ? "\nNow return ONLY " + fileName + ". " + (docs
          ? "120 words of Markdown prose, no code blocks."
          : fileName.startsWith("test/")
          ? "Do not copy implementation code. Use only the requested test entry point."
          : "No tests, no examples. Define only the requested module." + restrictions)
        : grammar
        ? "\nFinal editing instruction: " + safe(system)
        : "") +
        "<|im_end|>\n<|im_start|>assistant\n" + prefix
      writeFileSync(file, prompt, { flag: "wx", mode: 0o600 })
      try {
        const context = Math.min(32768, Math.ceil((Buffer.byteLength(prompt) + maxTokens + 128) / 2048) * 2048)
        const args = [
          "-D",
          "MODEL=" + model,
          "-D",
          "TOOLS=" + tools,
          "-D",
          "SCRATCH=" + scratch,
          "-p",
          profile,
          executable,
          "-m",
          model,
          "-f",
          file,
          "-c",
          String(context),
          "--no-conversation",
          "--no-escape",
          "--no-display-prompt",
          "--no-warmup",
          "--no-context-shift",
          "--temp",
          "0",
          "--seed",
          "314159",
          "-n",
          String(maxTokens),
          "-t",
          "4"
        ]
        if (grammar) {
          const grammarPath = join(scratch, "grammar")
          writeFileSync(grammarPath, grammar, { flag: "wx", mode: 0o600 })
          args.push("--grammar-file", grammarPath)
        }
        const { stdout, stderr } = await timedSandbox(args, Math.floor(Math.min(remainingMs, 240000)), {
          cwd: scratch,
          encoding: "utf8",
          maxBuffer: 2 ** 20,
          env: { ...env, HOME: scratch, TMPDIR: scratch }
        }).catch((e) => {
          if (e.signal === "SIGALRM" || e.killed || e.message === "Local inference deadline exceeded") {
            throw Error("Local inference deadline exceeded")
          }
          throw Error("Local inference failed " + String(e.signal ?? e.code ?? "unknown"))
        })
        const count = stderr.match(/total time\s*=\s*[\d.]+ ms\s*\/\s*(\d+) tokens/)
        const clean = (prefix + stdout).replace(/\s*\[end of text\]\s*$/, "")
        const blocks = [...clean.matchAll(/```(?:swift|rust|rs|json|vibe|zig|typescript)?\s*\n([\s\S]*?)```/gi)]
        const text = (blocks.length === 1 && !docs ? blocks[0][1] : clean.slice(prefix.length - heading.length)).trim()
        if (!text) throw Error("Empty local output")
        return { text, tokens: count ? Number(count[1]) : null }
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
  }
}
