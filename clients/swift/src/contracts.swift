import Foundation
enum WireFrame {
    case request(id: String, method: String, params: [String: Any])
    case response(id: String, result: [String: Any])
    case event(method: String, params: [String: Any])

    init?(text: String) {
        guard let data = text.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let id = object["id"] as? String
        if object["id"] != nil && id == nil { return nil }
        let method = object["method"] as? String
        let params = (object["params"] as? [String: Any]) ?? [:]
        switch (id, method) {
        case (let id?, let method?):
            self = .request(id: id, method: method, params: params)
        case (let id?, nil):
            guard let result = object["result"] as? [String: Any] else { return nil }
            self = .response(id: id, result: result)
        case (nil, let method?):
            self = .event(method: method, params: params)
        default:
            return nil
        }
    }

    var text: String? {
        let object: [String: Any]
        switch self {
        case let .request(id, method, params): object = ["id": id, "method": method, "params": params]
        case let .response(id, result): object = ["id": id, "result": result]
        case let .event(method, params): object = ["method": method, "params": params]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
struct MessageProjection: Equatable, Sendable {
    let id: String
    let authorID: String
    let text: String
    let replyTo: String? // message_id
}

struct RoomProjection: Equatable, Sendable {
    let roomID: String
    let title: String
    let messages: [MessageProjection]
    let unreadCount: Int
}
