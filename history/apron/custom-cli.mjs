import { readFileSync } from "node:fs"
import { challenge, prepare, gradePair } from "./custom.mjs"

const [arg, filename] = process.argv.slice(2)
const read = path => JSON.parse(readFileSync(path, "utf8"))
if (arg === "--self-test" || !arg) await import("./custom.test.mjs")
else if (arg === "--inputs") console.log(JSON.stringify(challenge, null, 2))
else if (arg === "--prepare") console.log(JSON.stringify(prepare(read(filename)), null, 2))
else {
  const reviewed = arg === "--reviewed"
  const result = await gradePair(read(reviewed ? filename : arg), { reviewed })
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.ok ? 0 : 1
}
