// App-specific adapter for the generated HVChat interfaces.
// Only the active account's transport can deliver events to this view model.
@MainActor
public final class HVChatDesktopViewModel: ObservableObject {
    @Published public private(set) var rooms: [HVChatRoom] = []
    @Published public private(set) var selectedRoomID: String?
    @Published public private(set) var messages: [String: [HVChatTimelineRecord]] = [:]
    @Published public private(set) var disconnected = false
    public var replyTargetID: String?

    private let transport: HVChatFrameTransport
    private let accounts: HVChatAccountStore
    private var start: Task<Void, Error>?
    private var reader: Task<Void, Never>?
    private var ids = 0
    private var capabilities: Set<String> = []
    private var pending: [String: CheckedContinuation<[String: Any], Error>] = [:]
    private var timers: [String: Task<Void, Never>] = [:]

    public init(transport: HVChatFrameTransport, accounts: HVChatAccountStore) {
        self.transport = transport
        self.accounts = accounts
    }

    public func select(roomID: String) { selectedRoomID = roomID }

    public func connect() async throws {
        try await ensureSession()
        readFrames()
    }

    private func ensureSession() async throws {
        if disconnected { throw HVChatTransportError.closed }
        if let start { return try await start.value }
        let task = Task { try await self.openSession() }
        start = task
        do {
            try await task.value
        } catch {
            close()
            throw error
        }
    }

    public func close() {
        disconnected = true
        start?.cancel()
        reader?.cancel()
        transport.close()
        for id in Array(pending.keys) { finish(id, .failure(HVChatTransportError.closed)) }
    }

    private func openSession() async throws {
        guard let account = try accounts.load() else { throw HVChatAccountsKit.Failure.noAccount }
        let auth = try await HVChatAccountsKit.authenticate(account, transport: transport)
        capabilities = Set(auth.capabilities)
        ids += 1 // authentication used the first request ID
        if capabilities.contains("rooms") {
            ids += 1
            let id = String(ids)
            let frame = try JSONSerialization.data(withJSONObject: ["id": id, "method": HVChatMethod.roomList, "params": [String: String]()], options: [.sortedKeys])
            try await transport.send(text: String(decoding: frame, as: UTF8.self))
            let timeout = Task { [transport] in
                do { try await Task.sleep(nanoseconds: HVChatAccountsKit.timeoutNanoseconds) }
                catch { return }
                transport.close()
            }
            defer { timeout.cancel() }
            var joined: [String: Any]?
            for await frame in transport.inbound {
                if let result = HVChatAccountsKit.json(frame), result["id"] as? String == id {
                    joined = result["result"] as? [String: Any]
                    break
                }
                receive(frame)
            }
            guard let reply = joined else { throw HVChatError.roomListUnavailable }
            var unique = Set<String>()
            rooms = try (reply["joined"] as? [[String: Any]] ?? []).compactMap { room in
                guard let key = room["room_id"] as? String, !key.isEmpty else { throw HVChatError.malformedFrame }
                guard unique.insert(key).inserted else { return nil }
                let title = room["title"] as? String ?? ""
                return HVChatRoom(id: key, title: title.isEmpty ? key : title)
            }
        } else {
            rooms = [HVChatRoom(id: "", title: "Default room")]
        }
    }

    private func finish(_ id: String, _ outcome: Result<[String: Any], Error>) {
        timers.removeValue(forKey: id)?.cancel()
        pending.removeValue(forKey: id)?.resume(with: outcome)
    }

    private func receive(_ text: String) {
        guard let object = HVChatAccountsKit.json(text) else { return }
        if let id = object["id"] as? String {
            if let error = object["error"] as? [String: Any] {
                finish(id, .failure(HVChatTransportError.serverError(code: error["code"] as? Int ?? 0)))
            } else if let result = object["result"] as? [String: Any] {
                finish(id, .success(result))
            } else { finish(id, .failure(HVChatError.malformedFrame)) }
            return
        }
        guard object["method"] as? String == "message",
              let item = object["params"] as? [String: Any],
              let id = item["message_id"] as? String, let log = item["log_id"] as? String else { return }
        let room = capabilities.contains("rooms") ? (item["room_id"] as? String ?? "") : ""
        let deleted = item["deleted"] as? Bool == true
        let body = (item["body"] as? [String: Any])?["text"] as? String
        let reply = (item["reply_to"] as? [String: Any])?["message_id"] as? String
        let record = HVChatTimelineRecord(id: id, logID: log, roomID: room, replyToMessageID: reply,
            text: deleted ? nil : body ?? "[Attachment]", source: .live)
        for key in Set(messages.keys).union([room]) {
            let previous = HVChatTimelineSnapshot(roomID: key, entries: messages[key] ?? [])
            messages[key] = Array(HVChatTimelineReducer.reduce(previous, with: [record]).entries.suffix(500))
        }
    }

    private func request(_ method: String, _ params: [String: Any]) async throws -> [String: Any] {
        guard !disconnected else { throw HVChatTransportError.closed }
        ids += 1
        let id = String(ids)
        let bytes = try JSONSerialization.data(withJSONObject: ["id": id, "method": method, "params": params], options: [.sortedKeys])
        let frame = String(decoding: bytes, as: UTF8.self)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiter in
                pending[id] = waiter
                timers[id] = Task { [weak self] in
                    do { try await Task.sleep(nanoseconds: HVChatAccountsKit.timeoutNanoseconds) }
                    catch { return }
                    self?.finish(id, .failure(HVChatTransportError.timedOut))
                }
                Task {
                    guard pending[id] != nil else { return }
                    do {
                        try await transport.send(text: frame)
                        readFrames()
                    } catch { finish(id, .failure(error)) }
                }
            }
        } onCancel: {
            Task { @MainActor in self.finish(id, .failure(HVChatTransportError.cancelled)) }
        }
    }

    private func readFrames() {
        guard reader == nil else { return }
        reader = Task { [weak self, transport] in
            for await frame in transport.inbound {
                guard let self, !Task.isCancelled else { return }
                self.receive(frame)
                await Task.yield()
            }
            self?.close()
        }
    }

    public func send(text: String) async throws {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, body.count <= 4000 else { throw HVChatError.invalidBody }
        guard let room = selectedRoomID else { throw HVChatError.noRoomSelected }
        let target = replyTargetID
        try await ensureSession()
        guard rooms.contains(where: { $0.id == room }) else { throw HVChatError.unknownRoom }
        var params: [String: Any] = ["body": ["text": body]]
        if capabilities.contains("rooms") { params["room_id"] = room }
        if let target { params["reply_to"] = ["message_id": target] }
        let result = try await request(HVChatMethod.send, params)
        guard let sent = result["message_id"] as? String, !sent.isEmpty else { throw HVChatError.malformedFrame }
        if selectedRoomID == room && replyTargetID == target { replyTargetID = nil }
    }
}
