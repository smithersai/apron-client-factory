import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Resolve compiler plugins and the Smithers host from the same package.

process.chdir(fileURLToPath(new URL(".", import.meta.url)))
mkdirSync(".vibe/source", { recursive: true })
for (const name of ["parallel", "apron", "apron-custom"]) {
  copyFileSync("../" + name + ".vibe", ".vibe/source/" + name + ".vibe")
}
copyFileSync("../factory/ApronFactory.vibe", ".vibe/source/ApronFactory.vibe")
execFileSync("node_modules/.bin/vibelang", ["-p", "tsconfig.json"], { stdio: "inherit" })
