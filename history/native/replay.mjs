// Feed the pinned upstream receive frames to the actual release binaries.
// The programs never get the expected states or case names.
import { execFile, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { inputs, grade } from "../apron/eval.mjs"
const sandbox=fileURLToPath(new URL("../software-factory/offline.sb",import.meta.url))
function isolated(app,dir) {
  const home=mkdtempSync(join(tmpdir(),"apron-replay-"))
  return [ ["-D","WORK="+home,"-f",sandbox,executable(app,dir),"--replay"],
    {env:{HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:"/usr/bin:/bin"},cwd:home} ]
}
export const root = resolve(".vibe/native")
export function executable(app,dir=root) {
  return join(dir,"release",app+".app/Contents/MacOS",app)
}
export function invoke(app, events,dir=root) {
  const [argv,options]=isolated(app,dir)
  const input=events.map(e=>JSON.stringify(e)).join("\n")+"\n"
  const run=spawnSync("/usr/bin/sandbox-exec",argv,{...options,encoding:"utf8",input,timeout:15000,maxBuffer:32*1024*1024})
  if (run.status!==0) throw Error(String(run.error || run.stderr))
  const data=run.stdout.trim().split("\n").map(line=>JSON.parse(line))
  if(data.length!==events.length) throw Error("Missing native observations")
  return data
}
// Independent processes allow concurrent validation without sharing a session.
export async function invokeAsync(app, events, dir=root) {
  const [argv,options]=isolated(app,dir)
  const input=events.map(e=>JSON.stringify(e)).join("\n")+"\n"
  const stdout=await new Promise((ok,fail)=>{
    const child=execFile("/usr/bin/sandbox-exec",argv,
      {...options,encoding:"utf8",timeout:15000,maxBuffer:32*1024*1024},(err,out)=>err?fail(err):ok(out))
    child.stdin.on("error",fail)
    child.stdin.end(input)
  })
  const rows=stdout.trim().split("\n").map(s=>JSON.parse(s))
  if(rows.length!==events.length) throw Error("Incomplete replay")
  return rows
}
export function observe(app, dir=root) {
  const events=[]
  const offsets=inputs.map(({frames})=>{
    const start=events.length
    events.push({reset:true},...frames.map(frame=>({frame})))
    return start
  })
  const observed=invoke(app,events,dir)
  return {
    executableSha256:createHash("sha256").update(readFileSync(executable(app,dir))).digest("hex"),
    projections:Object.fromEntries(inputs.map(({name,observeAfter},i)=>[name,
      observeAfter.map(after=>({after,state:{rooms:observed[offsets[i]+after].rooms}}))])),
  }
}
if (import.meta.main) {
  mkdirSync(join(root,"observations"),{recursive:true})
  for (const app of process.argv.length>2?process.argv.slice(2):["Harbor","Relay"]) {
    const result=observe(app)
    const score=await grade(result)
    const failed=score.failed.filter(f=>inputs.some(i=>i.name===f))
    writeFileSync(join(root,"observations",app+".json"),JSON.stringify(result,null,2))
    console.log(app,inputs.length-failed.length,"of",inputs.length,"actual replay projections",failed)
    if (failed.length) process.exitCode=1
  }
}
