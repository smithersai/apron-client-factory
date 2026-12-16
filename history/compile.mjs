import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Resolve compiler plugins and the Smithers host from the same package.

process.chdir(fileURLToPath(new URL(".", import.meta.url)))
mkdirSync(".vibe/source", { recursive: true })
mkdirSync(".vibe/library", { recursive: true })
// Source provenance in NOTICE.md.
for (const module of ["AgentFiles", "GenerationEvidence"]) {
  const file = module + ".vibe"
  const source = readFileSync("library/" + file, "utf8")
  writeFileSync(".vibe/library/" + file, source.replace('from "./AgentAction.ts"', 'from "@smthrs/agent/AgentAction"'))
}
execFileSync("node_modules/.bin/vibelang", ["-p", "agent.json"], { stdio: "inherit" })
for (const name of ["parallel", "apron", "apron-custom"]) {
  copyFileSync("../" + name + ".vibe", ".vibe/source/" + name + ".vibe")
}
copyFileSync("../factory/ApronFactory.vibe", ".vibe/source/ApronFactory.vibe")
execFileSync("node_modules/.bin/vibelang", ["-p", "tsconfig.json"], { stdio: "inherit" })
