import test from "node:test"
import assert from "node:assert/strict"
import { inspect, repair } from "./preflight.mjs"

const modules = ["accounts","composer","contracts","integration","mutations","presentation","recovery","rooms","timeline","transport"]
const skeleton = ext => Object.fromEntries(modules.map(key=>[key+"."+ext,"// "+key+"\n"]))

test("Swift repairs identical declarations without guessing at incompatible signatures",()=>{
  const frame="enum Frame: Sendable {\n  case notification\n}\n"
  const original={...skeleton("swift"),"contracts.swift":frame,"transport.swift":frame,
    "integration.swift":'final class MainWindowController: NSWindowController {\n}\n',
    "mutations.swift":'struct MessageSnapshot: Equatable {}\nreturn ("message_delete", ["message_id": id])',
    "presentation.swift":"struct MessageSnapshot: Sendable {}\n"}
  const fixed=repair("swift",original)
  assert.equal(original["transport.swift"],frame)
  assert.match(fixed["integration.swift"],/required init/)
  assert.match(fixed["mutations.swift"],/"deleted": true/)
  assert.match(fixed["mutations.swift"],/MutationSnapshot/)
  assert.deepEqual(repair("swift",fixed),fixed)
  assert.ok(!fixed["transport.swift"].includes("enum Frame"))
  const conflict={...original,"transport.swift":frame.replace("notification","another")}
  assert.ok(inspect("swift",repair("swift",conflict)).some(s=>s.includes("Duplicate Frame")))
})

test("Rust binds only recognized modules and rejects missing dependencies and unsafe manifests",()=>{
  const input={...skeleton("rs"),"Cargo.toml":'[package]\nname="triage_client"\n',
    "integration.rs":"pub fn run() { }\n","contracts.rs":'pub const REPLY: &str = "reply";',
    "accounts.rs":"use apron_frame::Frame;\n","mutations.rs":'pub const METHOD_DELETE: &str = "delete";'}
  const fixed=repair("rust",input)
  assert.deepEqual(inspect("rust",fixed),[])
  assert.match(fixed["integration.rs"],/mod accounts;/)
  assert.match(fixed["accounts.rs"],/crate::contracts::Frame/)
  assert.deepEqual(repair("rust",fixed),fixed)
  fixed["contracts.rs"]="use missing::Frame;"
  fixed["Cargo.toml"]+='\n[dependencies]\nunknown = { path = "../outside" }'
  assert.equal(inspect("rust",fixed).length,2)
})

test("Unrecognized sign-in and send code cannot pass the preflight silently",()=>{
  const draft={...skeleton("swift"),"accounts.swift":'try await call(method: "auth", params: [:])',
    "integration.swift":'method: "message_send"'}
  const findings=inspect("swift",draft)
  assert.ok(findings.some(s=>s.includes("sign-in")))
  assert.ok(findings.some(s=>s.includes("sending")))
  assert.ok(inspect("swift",repair("swift",draft)).some(s=>s.includes("sign-in")))
})

test("Swift waits for the server notification instead of blocking on a ping",()=>{
  const input={...skeleton("swift"),"transport.swift":`    func open() async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                task.resume()
                task.sendPing { _ in continuation.resume() }
            }
        } onCancel: {
            task.cancel(with: .goingAway, reason: nil)
        }
    }
    guard let url = URL(string: trimmed) else { throw TransportError.invalidURL }`,
    "rooms.swift":"selectedRoomID = known(selectedRoomID) ?? known(lastRoom[scope])",
    "integration.swift":'guard let raw = result["messages"] as? [[String: Any]] else { throw ChatAppError.badPayload }'}
  const fixed=repair("swift",input)
  assert.doesNotMatch(fixed["transport.swift"],/sendPing/)
  assert.match(fixed["transport.swift"],/task\.resume\(\)/)
  assert.match(fixed["transport.swift"],/wss:\/\//)
  assert.match(fixed["rooms.swift"],/entries\.first\?\.roomID/)
  assert.ok(fixed["integration.swift"].includes('result["messages"] ?? []'))
  assert.deepEqual(repair("swift",fixed),fixed)
})

test("Rust idle polling gives the worker a chance to send queued replies",()=>{
  const input={...skeleton("rs"),"Cargo.toml":'path = "src/integration.rs"',
    "transport.rs":"pub enum Incoming {\n}\nErr(e) if is_poll_wakeup(&e) => continue,",
    "integration.rs":"fn worker() {\nOk(inc) => Msg::In(inc),\nIncoming::TimedOut(ids) => {}\n}",
    "rooms.rs":'author: text_of(params, "author").unwrap_or_default(),'}
  const fixed=repair("rust",input)
  assert.match(fixed["transport.rs"],/return Ok\(Incoming::Idle\)/)
  assert.match(fixed["integration.rs"],/Ok\(Incoming::Idle\) => continue/)
  assert.ok(fixed["rooms.rs"].includes('params["from"]'))
  assert.deepEqual(repair("rust",fixed),fixed)
})

test("Smoke preparation refuses a different candidate before creating a driver",async t=>{
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync }=await import("node:fs")
  const { join }=await import("node:path")
  const { tmpdir }=await import("node:os")
  const { prepare }=await import("./smoke/prepare.mjs")
  const root=mkdtempSync(join(tmpdir(),"candidate-negative-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"swift/src"),{recursive:true})
  writeFileSync(join(root,"swift/src/integration.swift"),"// unreviewed\n")
  assert.throws(()=>prepare(root),/Unreviewed proposal/)
  assert.equal(existsSync(join(root,"swift-controller")),false)
})

test("Rust reconnect selects only an unambiguous saved server and checks deletion errors",()=>{
  const input={...skeleton("rs"),"Cargo.toml":'path = "src/integration.rs"',
    "accounts.rs":`fn valid_server(u: &str) -> bool { true }
    pub fn servers(&self) -> &[String] { &self.servers }
    let server = self.active.clone().ok_or("no active server")?;
    unsafe { SecItemDelete(del.0) };`}
  const fixed=repair("rust",input)
  assert.match(fixed["accounts.rs"],/\(None, \[only\]\) => only.clone/)
  assert.match(fixed["accounts.rs"],/if !valid_server\(&server\)/)
  assert.match(fixed["accounts.rs"],/0 \| ERR_NOT_FOUND =>/)
  assert.match(fixed["accounts.rs"],/code => return Err\(status\(code\)\)/)
  assert.deepEqual(repair("rust",fixed),fixed)
})

test("Reject pilot regressions in shared declarations, account greeting and history bounds",()=>{
  const draft={...skeleton("swift"),"contracts.swift":'public static let send = "send"',
    "accounts.swift":'guard (object["method"] as? String) == "hello" else { return nil }',
    "recovery.swift":'params["to"] = String(head)'}
  assert.equal(inspect("swift",draft).length,3)
  draft["contracts.swift"]='public static let send = "message"'
  draft["accounts.swift"]='guard (object["method"] as? String) == "server" else { return nil }'
  draft["recovery.swift"]='params["before"] = String(head)'
  assert.deepEqual(inspect("swift",draft),[])
})

test("unfinished method bodies fail preflight",()=>{
  assert.ok(inspect("swift",{...skeleton("swift"),"transport.swift":"func sendFrame() { // Implementation to send frame\n}"}).includes("Unfinished implementation in transport.swift"))
  assert.ok(inspect("rust",{...skeleton("rs"),"transport.rs":"fn send() { todo!() }"}).includes("Unfinished implementation in transport.rs"))
})

import {desktopBrief,checkAccountContract,requireRepairCapacity} from "./desktop.mjs"
test("generation routes design and rejects password registration before implementation",()=>{
  assert.match(desktopBrief("rust","integration"),/undoes/)
  assert.match(desktopBrief("swift","presentation"),/teal/)
  assert.match(desktopBrief("swift","accounts"),/never auto-join/)
  assert.throws(()=>checkAccountContract("func createAccount(name:String) -> Bool"),/account/)
  assert.throws(()=>checkAccountContract("pub fn sign_up() {}"),/account/)
  assert.throws(()=>checkAccountContract("protocol ProtectedAccountStore { func getAccountInfo() -> String }"),/Incomplete/)
  assert.doesNotThrow(()=>checkAccountContract("protocol ProtectedAccountStore { func load() -> String?; func save(token:String); func delete() }"))
  assert.doesNotThrow(()=>checkAccountContract("func load() throws -> String?"))
})

test("unsupported imports and failures outside the repair envelope close admission",()=>{
  const sample={...skeleton("swift"),"transport.swift":"import WebSocket","accounts.swift":"import KeychainAccess"}
  assert.equal(inspect("swift",sample).filter(s=>s.includes("Undeclared Swift package")).length,2)
  assert.ok(inspect("swift",{...sample,"transport.swift":"class FrameTransportMock: FrameTransport {}"}).includes("Only a mock transport was generated"))
  const failure={result:"fail"},first={transport:failure}
  assert.doesNotThrow(()=>requireRepairCapacity(first,2))
  assert.throws(()=>requireRepairCapacity(first,0),/capacity/)
  assert.throws(()=>requireRepairCapacity({...first,accounts:failure},2),/transport, accounts/)
})
