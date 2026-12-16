import Foundation
struct Session {
    var timeline = TimelineState()
    var book = RoomBook()
    var reactions = Reactions()
    var messages = [String:Object]()

    mutating func drop(_ id: String) {
        let remaining = messages.values.filter { string($0["room_id"]) != id }
        for (mid, msg) in messages where string(msg["room_id"]) == id { reactions.remove(mid) }
        book.records.removeValue(forKey:id); book.membership.removeValue(forKey:id)
        messages.removeAll(); timeline = TimelineState()
        for item in remaining { replace(item,.embedded) }
    }

    mutating func apply(_ wire: WireFrame) {
        switch wire {
        case let .response(_,result):
            book.update(result)
            for msg in array(result["messages"]) { replace(msg, .history) }
            for set in array(result["reactions"]) { reactions.apply(set) }
        case let .event(method, params):
            switch method {
            case "room_update": book.update(params)
            case "message": replace(params, .live)
            case "reactions": reactions.apply(params)
            default: break
            }
        default: break
        }
    }

    mutating func replace(_ msg: Object, _ source: TimelineSource) {
        let id = string(msg["message_id"]), rid = string(msg["room_id"]), seq = number(msg["log_id"])
        guard !rid.isEmpty, !id.isEmpty, seq >= 0, seq >= number(messages[id]?["log_id"]),
              messages[id]?["deleted"] as? Bool != true || msg["deleted"] as? Bool == true else { return }
        if let embedded = msg["reply_to"] as? Object, embedded["log_id"] != nil, source != .embedded {
            replace(embedded, .embedded)
        }
        let row = MessageProjection(id:id, authorID:string(object(msg["from"])["user_id"]),
            text:string(object(msg["body"])["text"]), replyTo:object(msg["reply_to"])["message_id"] as? String)
        timeline = TimelineReducer.reduce(timeline, TimelineRecord(source:source,roomID:rid,seq:seq,message:row))
        messages[id] = msg
    }
}
