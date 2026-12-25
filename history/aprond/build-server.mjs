// Build aprond from a local apron-server-go source tree, after checking that tree against pin.json.
// node history/aprond/build-server.mjs <source directory> <new binary> [--drift]
// --drift builds a tree that does not match the pin, for comparing another server revision.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { sha256 } from "../software-factory/cache.mjs"

// Hash names and contents rather than an archive, so a tarball and a checkout of one commit agree.
export function treeDigest(dir) {
  const files = readdirSync(dir, { recursive: true })
    .filter((name) => name.split("/")[0] !== ".git" && lstatSync(join(dir, name)).isFile()).sort()
  const digest = createHash("sha256")
  for (const name of files) digest.update(`${name}\0${sha256(readFileSync(join(dir, name)))}\n`)
  return digest.digest("hex")
}

if (import.meta.main) {
  const drift = process.argv.includes("--drift")
  const [source, out] = process.argv.slice(2).filter((arg) => arg !== "--drift").map((arg) => resolve(arg))
  if (!out || existsSync(out)) throw Error("Usage: node history/aprond/build-server.mjs <source directory> <new binary> [--drift]")
  const { server } = JSON.parse(readFileSync(new URL("pin.json", import.meta.url)))
  const sourceSha256 = treeDigest(source)
  const pinned = sourceSha256 === server.sourceSha256
  if (!pinned && !drift) {
    throw Error(`Source ${sourceSha256} is not ${server.repository} at ${server.commit}. Pass --drift to build it anyway.`)
  }
  execFileSync("go", ["build", "-p", "2", "-trimpath", "-buildvcs=false", "-o", out, "./cmd/aprond"], {
    cwd: source, env: { ...process.env, CGO_ENABLED: "0" }, stdio: "inherit",
  })
  console.log(JSON.stringify({ pinned, commit: pinned ? server.commit : null, sourceSha256, binarySha256: sha256(readFileSync(out)) }))
}
