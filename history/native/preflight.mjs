import { checkTransport } from "./desktop.mjs"
import { repairInbox } from "./rust/repair.mjs"
import { hvChat } from "./swift/repair.mjs"
// Inspect proposals strictly as text. Never install dependencies, run build scripts
// or execute a model's client. A clean report still requires review and native tests.
import { readFileSync, readdirSync, lstatSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"

const digest = s => createHash("sha256").update(s).digest("hex")
const files = ["accounts","composer","contracts","integration","mutations","presentation","recovery","rooms","timeline","transport"]
export function inspect(lang, source) {
  const errors=[]
  const declarations=new Map()
  const swift=lang==="swift"
  const ext=swift?"swift":"rs"
  for(const name of files) {
    const file=name+"."+ext
    const text=source[file]
    if(!text?.trim()){ errors.push("Missing "+file); continue }
    if(/\b(?:unimplemented|todo)!\s*\(|\/\/\s*(?:todo\b|implementation (?:to|goes here)\b)|fatalError\(\s*"not implemented/i.test(text))
      errors.push("Unfinished implementation in "+file)
    if(name==="transport") {
      try { checkTransport(text) } catch(e) { errors.push(e.message) }
    }
    if(swift && /^\s*(?:@preconcurrency\s+)?import\s+(?:WebSocket|KeychainAccess)\b/m.test(text))
      errors.push("Undeclared Swift package in "+file)
    if(swift) {
      for(const [,type] of text.matchAll(/^(?:public |final |@MainActor |nonisolated )*(?:enum|actor|struct|class|typealias|protocol) (\w+)/gm)) {
        if(declarations.has(type)) errors.push("Duplicate "+type+" in "+declarations.get(type)+" and "+file)
        declarations.set(type,file)
      }
    } else {
      for(const [,module] of text.matchAll(/^use (?:crate::)?(\w+)::/gm)) {
        if(![...files,"crate","std","self","super","core","serde_json","tungstenite"].includes(module) &&
          !new RegExp("^(?:pub )?mod "+module+"\\b","m").test(source["integration.rs"]??""))
          errors.push("Undeclared import "+module+" in "+file)
      }
    }
    // Reject observed v11 regressions. Passing text inspection never proves interoperability.
    if(["accounts","contracts","integration"].includes(name) && /(?:\bmethod\b[^\n]{0,26}==|\bcase|\bwhere\s+method\s*==)\s*"hello"/.test(text))
      errors.push("Expected server greeting in "+file)
    if(name==="contracts" && /\b(?:send|METHOD_SEND|SEND)\b[^\n=]*=\s*"send"/.test(text))
      errors.push("Use message for sending in "+file)
    if(name==="recovery" && /params\s*\[\s*"(?:from|to)"\s*\]\s*=/.test(text))
      errors.push("Use after and before for history bounds in "+file)
    if(name==="mutations" && /"(?:message_edit|message_delete|reaction_set)"|METHOD_(?:EDIT|DELETE):[^\n]*= "(?:edit|delete)"/.test(text))
      errors.push("Unsupported Apron mutation methods in "+file)
    if(name==="integration" && text.includes('method: "message_send"')) errors.push("Use message for sending")
    if(name==="accounts" && text.includes('try await call(method: "auth"') && !text.includes('try await waitForGuest()'))
      errors.push("Guest sign-in before server greeting")
    if(name==="integration" && text.includes("let _ = otx.send(c.auth);") && !text.includes("let schemes = loop"))
      errors.push("Unconditional auth queue before server greeting")
    if(name==="contracts" && /REPLY:[^\n]*= "reply"/.test(text)) errors.push("Replies use message in "+file)
  }
  if(!swift) {
    const cargo=source["Cargo.toml"]??""
    if(!/path\s*=\s*"src\/integration.rs"/.test(cargo)) errors.push("Missing Rust binary entry point")
    if(/(?:\b(?:git|build)\s*=|\bpath\s*=\s*"(?!src\/integration.rs"))/.test(cargo))
      errors.push("Unreviewed local, build or remote dependency in Cargo.toml")
  }
  return [...new Set(errors)]
}

export function loadSource(work,lang) {
  if(!["swift","rust"].includes(lang)) throw Error("Expected swift or rust")
  const dir=join(work,"src")
  if(!lstatSync(dir).isDirectory()) throw Error("Expected a regular source directory")
  const source={}
  for(const file of readdirSync(dir,{withFileTypes:true})) {
    if(!file.isFile() || !/^[a-z]+\.(rs|swift)$/.test(file.name)) throw Error("Unexpected source entry")
    source[file.name]=readFileSync(join(dir,file.name),"utf8")
  }
  if(lang==="rust") {
    const manifest=join(work,"Cargo.toml")
    if(!lstatSync(manifest).isFile()) throw Error("Expected a regular manifest")
    source["Cargo.toml"]=readFileSync(manifest,"utf8")
  }
  return source
}

// Narrow, deterministic corrections for observed output shapes. Work on a new
// copy only. Do not guess if shared declarations differ in any other way.
export function repair(lang,input,{legacy=false}={}) {
  const source={...(lang==="swift"?hvChat(input):input)}
  if(lang==="swift") {
    let c=source["contracts.swift"],t=source["transport.swift"]
    for(const prefix of ["enum Frame:", "protocol FrameTransport:"]) {
      const pattern=new RegExp("^"+prefix+"[^\\n]+\\n[\\s\\S]*?^}","m")
      const a=c.match(pattern)?.[0],b=t.match(pattern)?.[0]
      if(!a || !b || (a!==b && a!==b.replace("    var errors: AsyncStream<TransportError> { get }\n",""))) continue
      c=c.replace(a,b)
      t=t.replace(b,"")
    }
    if(source["accounts.swift"].includes('where method == "hello":') && source["accounts.swift"].includes('private func authenticateGuest(name: String)')) {
      source["accounts.swift"]=source["accounts.swift"]
        .replace('    private func authenticateGuest(name: String) async throws {',
          readFileSync(new URL("./barrier.swift",import.meta.url),"utf8")+'\n    private func authenticateGuest(name: String) async throws {\n        try await waitForGuest()')
        .replaceAll('        try await transport.connect(url: url)','        locked { advertisedSchemes = nil; authenticated = false }\n        try await transport.connect(url: url)')
        .replace('where method == "hello":','where method == "server":\n            locked { advertisedSchemes = params["auth"] as? [String] ?? [] }')
        .replace('params["version"]','params["apron"]')
        .replace('result["ok"] as? Bool == true','let you = result["you"] as? [String: Any], let user = you["user_id"] as? String, !user.isEmpty')
    }
    source["integration.swift"]=source["integration.swift"]
      .replace('method: "message_send"', 'method: "message"')
      .replace('let raw = result["rooms"]', 'let raw = result["joined"]')
      .replace('guard let raw = result["messages"] as? [[String: Any]] else', 'guard let raw = (result["messages"] ?? []) as? [[String: Any]] else')
      .replace('let id = m["id"]', 'let id = m["message_id"]')
      .replace('TimelineRecord(logID: id, messageID: id', 'TimelineRecord(logID: (m["log_id"] as? String) ?? id, messageID: id')
      .replace('(m["sender"] as? String)', '((m["from"] as? [String: Any])?["user_id"] as? String)')
    // The generated open method waited for a pong before starting the read loop.
    // The real server greeting is the barrier, and the session already bounds that wait.
    t=t
      .replace(/func open\(\) async throws \{\n        try await withTaskCancellationHandler \{[^{}]*?try await withCheckedThrowingContinuation [\s\S]*?task\.sendPing [\s\S]*?task\.cancel\(with: \.goingAway, reason: nil\)\n        \}\n    \}/,
        "func open() async throws { task.resume() }")
      .replace('guard let url = URL(string: trimmed) else', 'let address = trimmed.contains("://") ? trimmed : "wss://" + trimmed + (trimmed.contains("/") ? "" : "/")\n        guard let url = URL(string: address) else')
    source["rooms.swift"]=source["rooms.swift"].replace(/known\(selectedRoomID\) \?\? known\(lastRoom\[scope\]\)(?! \?\?)/,
      "known(selectedRoomID) ?? known(lastRoom[scope]) ?? entries.first?.roomID")
    if (source["accounts.swift"].includes("private func waitForGuest()") && !source["accounts.swift"].includes("var onRoomMessage:")) {
      source["accounts.swift"]=source["accounts.swift"]
        .replace("private var advertisedSchemes:", "var onRoomMessage: (@Sendable (String) -> Void)?\n    private var advertisedSchemes:")
        .replace('case let .notification(method, params) where method == "server":',
          'case let .notification(method, params) where method == "message":\n            if locked({ authenticated }) { onRoomMessage?(params["room_id"] as? String ?? "general") }\n        case let .notification(method, params) where method == "server":')
      source["integration.swift"]=source["integration.swift"].replace('        watchErrors()',`        account.onRoomMessage = { [weak self] room in
            Task { @MainActor in
                guard let self, self.selectedRoomID == room else { return }
                await self.reloadHistory()
            }
        }
        watchErrors()`)
    }
    const controller="final class MainWindowController: NSWindowController {"
    if(!source["integration.swift"].split(controller)[1]?.split("\n}")[0].includes("init?(coder:"))
      source["integration.swift"]=source["integration.swift"].replace(controller,controller+"\n    required init?(coder: NSCoder) { return nil }")
    source["contracts.swift"]=c
    source["transport.swift"]=t
    if(source["presentation.swift"].includes("struct MessageSnapshot:") && source["mutations.swift"].includes("struct MessageSnapshot:"))
      source["mutations.swift"]=source["mutations.swift"].replaceAll(/\bMessageSnapshot\b/g,"MutationSnapshot")
    source["mutations.swift"]=source["mutations.swift"]
      .replace('("message_edit",','("message",')
      .replace('("message_delete", ["message_id": id])','("message", ["message_id": id, "deleted": true])')
      .replace('("reaction_set", ["message_id": id, "reaction": reaction])','("reactions", ["message_id": id, "emojis": [reaction]])')
  } else {
    for (const name of Object.keys(source)) if(name.endsWith(".rs"))
      source[name]=source[name].replace(/^use (?:crate::)?(?:account_store::\{SecretStore, StoreError\}|apron_frame::Frame);/gm,
        line=>line.replace(/(?:crate::)?(?:account_store|apron_frame)::/,"crate::contracts::"))
    if(source["integration.rs"].includes("let _ = otx.send(c.auth);") && !source["integration.rs"].includes("let schemes = loop")) {
      source["integration.rs"]=source["integration.rs"]
        .replace("    if !emit(Msg::Up(t.cancel_token())) {",readFileSync(new URL("./barrier.rs",import.meta.url),"utf8")+"    if !emit(Msg::Up(t.cancel_token())) {")
        .replace("                if let Err(e) = t.request(&method, &id, params) {",`                if method == "auth" && (!schemes.contains(&params["scheme"]) ||
                    (params["scheme"] == "token" && !server.starts_with("wss://"))) {
                    emit(Msg::Down("Unsupported sign-in method".into()));
                    return;
                }
                if let Err(e) = t.request(&method, &id, params) {`)
        .replace("a.accounts.on_auth(&id, ok)",'a.accounts.on_auth(&id, ok && result["you"]["user_id"].as_str().is_some_and(|s| !s.is_empty()))')
      source["transport.rs"]=source["transport.rs"].replace("Some(config), 3)","Some(config), 0)")
    }
    source["rooms.rs"]=source["rooms.rs"].replace('author: text_of(params, "author").unwrap_or_default(),',
      'author: text_of(&params["from"], "name").or_else(||text_of(&params["from"], "user_id")).unwrap_or_default(),')
    if(source["transport.rs"].includes("if is_poll_wakeup(&e) => continue,") && source["integration.rs"].includes("fn worker(")) {
      source["transport.rs"]=source["transport.rs"]
        .replace("pub enum Incoming {","pub enum Incoming {\n    Idle,")
        .replace("if is_poll_wakeup(&e) => continue,", "if is_poll_wakeup(&e) => return Ok(Incoming::Idle),")
      source["integration.rs"]=source["integration.rs"]
        .replace("Ok(inc) => Msg::In(inc),","Ok(Incoming::Idle) => continue,\n            Ok(inc) => Msg::In(inc),")
        .replace("Incoming::TimedOut(ids) => {","Incoming::Idle => {},\n        Incoming::TimedOut(ids) => {")
        .replace("} else if a.composer.on_ack(&id).is_ok() {",`} else if a.composer.on_ack(&id).is_ok() {
                if let Some(mid)=result["message_id"].as_str() {
                    if a.vm.resolve(mid).is_err() { a.status=Status::Failed("Could not save sent message ID".into()); }
                }`)
    }
    // An explicit Reconnect after restart may recover one unambiguous saved endpoint.
    if (source["accounts.rs"].includes("fn valid_server(u: &str)") && source["accounts.rs"].includes("pub fn servers(")) {
      source["accounts.rs"]=source["accounts.rs"]
        .replace('let server = self.active.clone().ok_or("no active server")?;',`let server = match (self.active.as_ref(), self.servers.as_slice()) {
            (Some(active), _) => active.clone(),
            (None, [only]) => only.clone(),
            _ => return Err("select a saved server before reconnecting".into()),
        };
        if !valid_server(&server) { return Err("invalid saved address".into()); }`)
        .replace("unsafe { SecItemDelete(del.0) };",`match unsafe { SecItemDelete(del.0) } {
            0 | ERR_NOT_FOUND => {},
            code => return Err(status(code)),
        }`)
    }
    const entry=source["integration.rs"]
    if(entry.includes("pub fn run() {") && !/^fn main\(/m.test(entry) && !/^mod contracts;/m.test(entry)) {
      source["integration.rs"]=entry+"\n"+files.filter(f=>f!=="integration").map(f=>"mod "+f+";").join("\n")+"\nfn main() { run() }\n"
      if(!source["Cargo.toml"].includes("[[bin]]")) source["Cargo.toml"]+='\n[[bin]]\nname = "triage_client"\npath = "src/integration.rs"\n'
    }
    if(source["contracts.rs"].includes("Notify { method: String, params: Value }") && !source["contracts.rs"].includes("pub fn decode(")) {
      source["contracts.rs"]+="\n"+readFileSync(new URL("./wire.rs",import.meta.url),"utf8")
      source["rooms.rs"]=source["rooms.rs"].replace("crate::room_proj::project_rooms","crate::contracts::project_rooms")
      source["transport.rs"]=source["transport.rs"].replace("use apron_frame::{decode, encode, Frame, FrameError};","use crate::contracts::{decode, encode, Frame, FrameError};")
    }
    if(source["timeline.rs"].includes("use crate::triage_vm::ViewModel;") && source["contracts.rs"].includes("pub struct ViewModel {")) {
      source["timeline.rs"]=source["timeline.rs"].replace("crate::triage_vm::","crate::contracts::")
      source["contracts.rs"]=source["contracts.rs"].replace("pub struct ViewModel {","pub struct ViewModel {\n    pub timeline: crate::timeline::Timeline,")
    }
    source["Cargo.toml"]=source["Cargo.toml"].replace('features = ["native-tls"]','features = ["handshake", "native-tls"]')
    source["integration.rs"]=source["integration.rs"].replace('params: json!({ "reply_to": { "message_id": reply.message_id }','params: json!({ "room_id":reply.room_id, "reply_to": { "message_id": reply.message_id }')
    source["contracts.rs"]=source["contracts.rs"].replace('REPLY: &str = "reply";','REPLY: &str = "message";')
    source["mutations.rs"]=source["mutations.rs"]
      .replace('METHOD_EDIT: &str = "edit";','METHOD_EDIT: &str = "message";')
      .replace('METHOD_DELETE: &str = "delete";','METHOD_DELETE: &str = "message";')
      .replace('request(METHOD_DELETE, json!({ "message_id": message_id }))','request(METHOD_DELETE, json!({ "message_id": message_id, "deleted": true }))')
      .replace('"reactions": dedupe(emojis)','"emojis": dedupe(emojis)')
  }
  return lang==="rust" && !legacy ? repairInbox(source) : source
}

export function checkProposals(work,lang,destination,options) {
  const raw=loadSource(work,lang)
  const corrected=repair(lang,raw,options)
  const changes={}
  mkdirSync(destination)
  mkdirSync(join(destination,"src"))
  for(const [key,value] of Object.entries(corrected)) {
    if(value!==raw[key]) changes[key]={before:digest(raw[key]),after:digest(value)}
    writeFileSync(join(destination,key==="Cargo.toml"?"":"src",key),value,{flag:"wx",mode:0o600})
  }
  const report={lang,before:inspect(lang,raw),after:inspect(lang,corrected),changes,status:"unverified"}
  writeFileSync(join(destination,"review.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600})
  return report
}
if(import.meta.main){
  const [dir,lang,destination]=process.argv.slice(2)
  const result=checkProposals(dir,lang,destination)
  console.log(JSON.stringify(result,null,2))
  if(result.after.length) process.exitCode=1
}
