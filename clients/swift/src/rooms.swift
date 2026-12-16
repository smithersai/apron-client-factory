import Foundation
struct RoomBook {
    var records = [String: Object]()
    var membership = [String: MemberBook]()
    mutating func update(_ event: Object) {
        for key in ["joined", "updated", "rooms"] {
            for room in array(event[key]) {
                let id = string(room["room_id"])
                guard !id.isEmpty, number(room["log_id"]) >= number(records[id]?["log_id"]) else { continue }
                records[id] = room.filter { ["room_id","title","description","log_id","parent_room_id"].contains($0.key) }
                if let members = room["members"] as? [Object] {
                    var book = MemberBook()
                    for member in members where member["user_id"] is String {
                        book.users[string(member["user_id"])] = member
                    }
                    membership[id] = book
                }
            }
        }
        for change in array(event["memberships"]) {
            membership[string(change["room_id"]), default: MemberBook()].change(change)
        }
    }
}
