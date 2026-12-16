// Run against each release executable. Only the observer imports expected values.
import assert from "node:assert/strict"
import { invoke as replay, observe } from "./replay.mjs"
import { grade, inputs } from "../apron/eval.mjs"

export async function verify(app,dir) {
  const invoke=(app,events)=>replay(app,events,dir)
  const actual=observe(app,dir)
  const gradeResult=await grade(actual)
  const failures=gradeResult.failed.filter(name=>inputs.some(i=>i.name===name))
  assert.deepEqual(failures,[])
  const urls = [
    ["server.apron.chat ", "wss://server.apron.chat/"],
    [" wss://server.apron.chat/ws\n","wss://server.apron.chat/ws"],
    ["127.0.0.1:48880","ws://127.0.0.1:48880/ws"],
    ["ws://server.apron.chat",""],["wss://user:password@server.apron.chat",""],
    ["wss://server.apron.chat/ws?token=x",""],["wss://server.apron.chat/#fragment",""],
    ["wss://a b",""],["wss://host:65536",""],["file:///tmp",""],["",""],
  ]
  assert.deepEqual(invoke(app,urls.map(([endpoint])=>({endpoint}))).map(o=>o.url),urls.map(([,url])=>url))
  const bounds=invoke(app,[{bounds:{room:"general",cursor:"9",head:"13"}},{bounds:{room:"ops",cursor:"17",head:"17"}}])
  assert.deepEqual(bounds,[{room_id:"general",after:"10",before:"13"},{}])
  const frame=(room_id,message_id)=>({frame:{method:"message",params:{room_id,message_id,log_id:message_id,body:{text:message_id},from:{user_id:"peer"}}}})
  const events=[
    {reset:true,user:"self"},frame("ops","101"),frame("dev","102"),
    {key:"j",index:0},{key:"k",index:1},{key:"j",index:0},
    frame("ops","103"),{compose:"jkd",mode:"Reply",target:"102",room:"dev"},
    {resolved:["102"]},{drop:"ops"},{compose:"Hello",room:""},
  ]
  const out=invoke(app,events)
  assert.deepEqual(out[7].request,{room_id:"dev",reply_to:{message_id:"102"},body:{text:"jkd"}})
  assert.deepEqual(out[9].rooms.map(r=>r.room_id),["dev"])
  assert.deepEqual(out[10].request,{body:{text:"Hello"}})
  if (app==="Relay") {
    assert.deepEqual(out.slice(3,6).map(s=>s.index),[1,0,1])
    assert.deepEqual(out[8].inbox.map(m=>m.message_id),["101","103"])
  }
  return actual
}
if(import.meta.main) for (const app of ["Harbor","Relay"]) {
  await verify(app)
  console.log(app,"verified 30 upstream variants, endpoint safety, inclusive bounds, composition and gap handling")
}
