// A versioned adapter for one inspected set of HVChat interfaces. Never patch
// a different module ABI by matching fragments of untrusted source.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8")
const pin = JSON.parse(source("../pilot/pin.json"))
export function hvChat(input) {
  const digest = Object.fromEntries(
    Object.entries(input).map(([file, text]) => [file, createHash("sha256").update(text).digest("hex")])
  )
  if (!isDeepStrictEqual(digest, pin.inputs)) return input
  const files = { ...input }
  const update = (name, pattern, replacement) => {
    const file = name + ".swift"
    const next = files[file].replace(pattern, () => replacement)
    assert.notEqual(next, files[file], "Missing adapter boundary " + name)
    files[file] = next
  }
  update("contracts", "static let send = \"send\"", "static let send = \"message\"")
  update("contracts", /\/\/\/ Per-server desktop state[\s\S]+$/, source("Session.swift"))
  update("accounts", "let serverVersion: Int?", "let serverVersion: Int?\n        let capabilities: [String]")
  update("accounts", "let version: Int?", "let version: Int?\n        let capabilities: [String]")
  update("accounts", "== \"hello\"", "== \"server\"")
  update(
    "accounts",
    "version: params[\"version\"] as? Int",
    "version: params[\"apron\"] as? Int, capabilities: params[\"capabilities\"] as? [String] ?? []"
  )
  update(
    "accounts",
    /guard let url = URL\(string: clean\(address\)\)[\s\S]+?return url/,
    `guard !clean(address).isEmpty else { throw Failure.insecureServer }
        let url = try HVChatTransportURL.resolve(clean(address))
        guard (1...65535).contains(url.port ?? 443) else { throw Failure.insecureServer }
        return url`
  )
  update("accounts", "var version: Int?", "var version: Int?\n                var capabilities: [String] = []")
  update(
    "accounts",
    "version = hello.version",
    "version = hello.version\n                        capabilities = hello.capabilities"
  )
  update("accounts", "serverVersion: version)", "serverVersion: version, capabilities: capabilities)")
  update(
    "accounts",
    "guard let object = json(text), (object[\"id\"] as? String) == authID,",
    `guard let object = json(text), (object["id"] as? String) == authID else { continue }
                    guard object["error"] == nil else { throw Failure.authDenied }
                    guard`
  )
  update(
    "transport",
    "let host = parts.host?.lowercased(), !host.isEmpty,",
    `let host = url.host(percentEncoded: true)?.lowercased(), !host.isEmpty, !host.contains("%"),
              (1...65535).contains(url.port ?? 443),`
  )
  update(
    "rooms",
    /let parsed = URL[\s\S]+?server = host \+ port/,
    `if let url = try? HVChatTransportURL.resolve(serverAddress),
               let host = url.host(percentEncoded: true)?.lowercased(), let protocolName = url.scheme?.lowercased() {
                let port = url.port ?? (protocolName == "wss" ? 443 : 80)
                server = protocolName + "://" + host + ":" + String(port) + url.path(percentEncoded: true)
            } else {
                server = serverAddress
            }`
  )
  files["recovery.swift"] = source("Recovery.swift")
  update("integration", "private var mounted:", "private(set) var mounted:")
  update(
    "integration",
    /        \/\/\/ Confirms the server[\s\S]+?store.remember\(found, in: scope\(for: account\)\)/,
    `        private func verify(notices: [String]) async {
            guard let account = controller.active, let model = mounted else { return }
            do {
                try await model.connect()
                guard mounted === model else { return }
                store.remember(model.rooms, in: scope(for: account))
                if let first = model.rooms.first { select(roomID: first.id) }`
  )
  update(
    "integration",
    /        private static func fetchRooms[\s\S]+?(?=    @MainActor\n    struct ComposerHost)/,
    "    }\n\n" + source("Timeline.swift") + "\n"
  )
  update(
    "integration",
    "ComposerHost(view: view)",
    `VStack {
                                if let model = session.mounted { Timeline(model: model) }
                                ComposerHost(view: view).frame(minHeight: 70, maxHeight: 160)
                            }`
  )
  return files
}
