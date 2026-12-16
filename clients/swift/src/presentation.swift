extension Session {
    func snapshot() -> Object {
        var rooms = book.records
        for r in timeline.rooms {
            var view = rooms[r.roomID] ?? ["room_id":r.roomID]
            view["messages"] = r.messages.map { row -> Object in
                var msg = messages[row.id] ?? [:]
                let grouped = reactions.grouped(row.id)
                if !grouped.isEmpty && msg["deleted"] as? Bool != true { msg["reactions"] = grouped }
                return msg
            }
            rooms[r.roomID] = view
        }
        let rows = rooms.keys.sorted().map { id -> Object in
            var r = rooms[id] ?? [:]
            if let members = book.membership[id]?.users {
                r["members"] = members.keys.sorted().compactMap { members[$0] }
            }
            if r["messages"] == nil { r["messages"] = [Object]() }
            return r
        }
        return ["rooms":rows]
    }
}
