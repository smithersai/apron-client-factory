// Explicit opt-in, bound to the two inspected proposals. Never launch arbitrary output.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const pins = {
  swift:"098aa5d54d181029cfea86da7a9da415fb49878e6144a58293a60cc6506ff0f9",
  hardened:"e4dae7a4c0386c1ded79d3abab760e7953c9f650c5f643175da08a270413183b",
  rust:"dfd73b96cdf5705258b6d7783ae62706a3ce4962e3e1f63d3af0eed5a9e49c76",
}
export function verifiedSource(dir,lang) {
  assert.ok(Object.hasOwn(pins,lang))
  const sources = readdirSync(dir,{withFileTypes:true}).map(entry=>{
    assert.ok(entry.isFile())
    return entry.name
  }).sort().map(name=>[name,readFileSync(join(dir,name),"utf8")])
  const digest=createHash("sha256")
  for(const [name,text] of sources) digest.update(name+"\0").update(text).update("\0")
  assert.equal(digest.digest("hex"),pins[lang],"Unreviewed proposal. No execution permitted.")
  return sources
}
export function prepare(root,hardened=false) {
  const driver = name => readFileSync(new URL(name,import.meta.url),"utf8")
  for (const lang of ["swift","rust"]) {
    const dir = join(root,lang,"src")
    const sources = verifiedSource(dir,hardened && lang==="rust" ? "hardened" : lang)
    const target=join(root,lang+"-controller","src")
    mkdirSync(target,{recursive:true})
    for(const [name,text] of sources) {
      let s=text
      if(name==="integration.swift") s=s.replace(/^@main$/m,"").replace("let keychain = KeychainAccountStore()","let keychain = TrialStore()")
        .replace('UserDefaults.standard.string(forKey: key)', '(try? String(contentsOfFile:"test-endpoint",encoding:.utf8))')
        .replace('UserDefaults.standard.set(newValue, forKey: key)', 'try! newValue.write(toFile:"test-endpoint",atomically:false,encoding:.utf8)')
      if(name==="integration.rs") s=s.replace("Connect, Keychain","Connect").replaceAll("Keychain","TrialStore")
        .replace("fn main() { run() }","").replace(/^.*m1\(win, c"makeKeyAndOrderFront:.*$/m,"")+"\n"+driver("driver.rs")
      writeFileSync(join(target,name),s,{flag:"wx"})
    }
    if(lang==="swift") writeFileSync(join(target,"Driver.swift"),driver("Driver.swift"),{flag:"wx"})
  }
}
