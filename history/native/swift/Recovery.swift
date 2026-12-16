import Foundation

enum HVChatRecovery {
    struct Checkpoint: Sendable {
        let roomID: String
        let messageID: String // legacy caller spelling, stores the high-water log_id
    }
    struct Gap: Sendable, Equatable {
        let roomID: String
        let resumeID: String
    }
}

// Forward pagination follows the server's page bounds even if compaction
// omitted messages. Stage the entire range before committing the high-water mark.
actor HVChatRoomRecovery {
    private var marks: [String: Int64] = [:]
    private var gaps: [String: HVChatRecovery.Gap] = [:]
    private var buffered: [String: Set<Int64>] = [:]
    private var recovering = Set<String>()
    private var nonce = 0

    func buffer(roomID: String, event: String) {
        guard let id = Int64(event), id > (marks[roomID] ?? 0) else { return }
        buffered[roomID, default: []].insert(id)
    }
    func checkpoint(roomID: String) -> HVChatRecovery.Checkpoint? {
        marks[roomID].map { .init(roomID: roomID, messageID: String($0)) }
    }
    func gap(roomID: String) -> HVChatRecovery.Gap? { gaps[roomID] }

    func recover(roomID: String, transport: HVChatFrameTransport) async throws {
        guard recovering.insert(roomID).inserted else { throw HVChatTransportError.alreadyConnected }
        defer { recovering.remove(roomID) }
        let head = buffered[roomID]?.max()
        var cursor = marks[roomID] ?? -1
        var gap: HVChatRecovery.Gap?
        var stream = transport.inbound.makeAsyncIterator()
        for _ in 0..<256 {
            guard cursor < Int64.max else { throw HVChatError.malformedFrame }
            let lower = cursor + 1
            var params = ["room_id": roomID, "after": String(lower)]
            if let head { params["before"] = String(head) }
            nonce += 1
            let id = "recovery-\(nonce)"
            let data = try JSONSerialization.data(withJSONObject: ["id": id, "method": HVChatMethod.history, "params": params], options: [.sortedKeys])
            try await transport.send(text: String(decoding: data, as: UTF8.self))
            var response: [String: Any]?
            while let text = await stream.next() {
                guard let object = HVChatAccountsKit.json(text) else { throw HVChatError.malformedFrame }
                guard object["id"] as? String == id else {
                    if let payload = object["params"] as? [String: Any],
                       let scope = payload["room_id"] as? String, let event = payload["log_id"] as? String {
                        buffer(roomID: scope, event: event)
                    }
                    continue
                }
                response = object["result"] as? [String: Any]
                break
            }
            guard let result = response, let more = result["more"] as? Bool else { throw HVChatError.malformedFrame }
            if let saved = marks[roomID], let retained = (result["history_log_id"] as? String).flatMap(Int64.init),
               retained > saved + 1 { gap = .init(roomID: roomID, resumeID: String(retained)) }
            let messages = result["messages"] as? [[String: Any]] ?? []
            let logIDs = try messages.map { row -> Int64 in
                guard let key = row["message_id"] as? String, !key.isEmpty,
                      let log = (row["log_id"] as? String).flatMap(Int64.init),
                      log >= lower, head.map({ log <= $0 }) ?? true,
                      (row["room_id"] as? String ?? roomID) == roomID else { throw HVChatError.malformedFrame }
                return log
            }
            let bound = (result["last_log_id"] as? String).flatMap(Int64.init)
            if let last = bound ?? logIDs.max() {
                guard last >= lower, last >= (logIDs.max() ?? lower), head.map({ last <= $0 }) ?? true else {
                    throw HVChatError.malformedFrame
                }
                cursor = last
            }
            if more {
                guard bound != nil, head.map({ cursor < $0 }) ?? true else { throw HVChatError.malformedFrame }
                continue
            }
            if let head { cursor = max(cursor,head) }
            if cursor > 0 { marks[roomID] = cursor }
            buffered[roomID] = buffered[roomID]?.filter { $0 > cursor }
            gaps[roomID] = gap
            return
        }
        throw HVChatTransportError.timedOut
    }
}
