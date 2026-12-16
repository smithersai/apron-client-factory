import AppKit

actor TrialStore: AccountStore {
    private let url = URL(fileURLWithPath: "test-guest")
    func saveGuest(scheme:String,name:String) throws {
        try JSONEncoder().encode([scheme,name]).write(to:url)
    }
    func loadGuest() throws -> (scheme:String,name:String)? {
        if CommandLine.arguments.contains("--denied") { throw CocoaError(.fileReadNoPermission) }
        guard FileManager.default.fileExists(atPath:url.path) else { return nil }
        let fields = try JSONDecoder().decode([String].self,from:Data(contentsOf:url))
        guard fields.count==2 else { throw CocoaError(.fileReadCorruptFile) }
        return (fields[0],fields[1])
    }
    func clear() throws { try FileManager.default.removeItem(at:url) }
}

@main @MainActor enum Trial {
    static func record(_ event: String, _ data: Any) {
        let line = try! JSONSerialization.data(withJSONObject:[event:data])
        FileHandle.standardOutput.write(line + Data([10]))
    }
    static func main() async {
        if CommandLine.arguments.contains("--wire") {
            let frames=try! String(contentsOfFile:"frames.ndjson",encoding:.utf8)
            for line in frames.split(separator:"\n") {
                guard case let .deliver(frame) = try! WireCodec.decode(String(line)) else { exit(16) }
                print(try! WireCodec.encode(frame))
            }
            return
        }
        _ = NSApplication.shared
        let model=ChatModel(fixture:nil)
        if CommandLine.arguments.contains("--restore") {
            await model.start()
            record("restoredStatus",model.status.label)
            record("restoredHistory",model.messages.map(\.text))
            record("restoredRoom",model.selectedRoomID ?? "")
            await model.signOut()
            record("signOut",model.status.label)
            return
        }
        if CommandLine.arguments.contains("--forgotten") || CommandLine.arguments.contains("--denied") {
            await model.start()
            record("status",model.status.label)
            record("history",model.messages.map(\.text))
            return
        }
        let controller=MainWindowController(model:model)
        defer { withExtendedLifetime(controller) {} }
        func controls(_ v:NSView) -> [String] {
            [String(describing:type(of:v))]+v.subviews.flatMap(controls)
        }
        record("views",controls(controller.window!.contentView!))
        let store=RoomStore()
        let alpha=RoomScope(server:"a",account:"a")
        store.setScope(alpha)
        store.setDraft("unsent",for:"general")
        store.setScope(RoomScope(server:"b",account:"a"))
        record("otherServerDraft",store.draft(for:"general"))
        store.setScope(alpha)
        record("restoredDraft",store.draft(for:"general"))
        record("rejectedInsecure",(try? WebSocketURL.parse("ws://public.invalid")) == nil)
        record("bareHost",(try? WebSocketURL.parse("server.apron.chat ").absoluteString) ?? "")
        await model.connect(address:"ws://127.0.0.1:48883/ws",name:"SwiftSmoke")
        record("status",model.status.label)
        record("rooms",model.rooms.map(\.roomID))
        record("defaultRoom",model.selectedRoomID ?? "")
        guard let room=model.rooms.first else { exit(11) }
        if model.selectedRoomID==nil { model.selectRoom(id:room.roomID) }
        try? await Task.sleep(nanoseconds:300_000_000)
        let window=controller.window!
        func find<T:NSView>(_ view:NSView, _ type:T.Type) -> T? {
            if let hit=view as? T {return hit}
            for child in view.subviews { if let hit=find(child,type) {return hit} }
            return nil
        }
        let editor=find(window.contentView!,ComposerTextView.self)!
        let composer=find(window.contentView!,ComposerView.self)!
        guard window.makeFirstResponder(editor), window.firstResponder === editor else {exit(19)}
        func enter(_ flags:NSEvent.ModifierFlags) {
            window.sendEvent(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                characters:"\r",charactersIgnoringModifiers:"\r",isARepeat:false,keyCode:36)!)
        }
        enter(.shift)
        record("shiftReturn",editor.string=="\n")
        editor.setSelectedRange(NSRange(location:0,length:editor.string.utf16.count))
        editor.insertText("loopback from Swift",replacementRange:editor.selectedRange())
        composer.onDelivered = { id in record("sent",id) }
        enter([])
        try? await Task.sleep(nanoseconds:2_900_000_000)
        record("cleared",editor.string.isEmpty)
        record("beforeRefresh",model.messages.map(\.text))
        await model.refresh()
        record("afterRefresh",model.messages.map(\.text))
        await model.reconnect()
        record("afterReconnect",model.status.label)
        record("history",model.messages.map(\.text))
    }
}
