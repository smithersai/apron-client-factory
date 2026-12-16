import Foundation

enum TimelineSource: Sendable { case live, history, embedded }

struct TimelineRecord: Equatable, Sendable {
    let source: TimelineSource
    let roomID: String
    let seq: Int
    let message: MessageProjection
}

struct TimelineIndexEntry: Equatable, Sendable {
    let roomID: String
    let seq: Int
}

struct TimelineState: Equatable, Sendable {
    let rooms: [RoomProjection]
    /// Keyed by message ID. Tracks the winning room and seq for each message.
    let index: [String: TimelineIndexEntry]

    init(rooms: [RoomProjection] = [], index: [String: TimelineIndexEntry] = [:]) {
        self.rooms = rooms
        self.index = index
    }
}

enum TimelineReducer {
    /// Pure reduction. Returns a complete snapshot of each affected room.
    static func reduce(_ state: TimelineState, _ record: TimelineRecord) -> TimelineState {
        let id = record.message.id
        let previous = state.index[id]
        if let previous, record.seq < previous.seq {
            return state
        }

        var index = state.index
        index[id] = TimelineIndexEntry(roomID: record.roomID, seq: record.seq)
        var rooms = state.rooms

        if let previous, previous.roomID != record.roomID,
           let i = rooms.firstIndex(where: { $0.roomID == previous.roomID }) {
            rooms[i] = snapshot(rooms[i], index: index, dropping: id, adding: nil)
        }

        if let i = rooms.firstIndex(where: { $0.roomID == record.roomID }) {
            rooms[i] = snapshot(rooms[i], index: index, dropping: id, adding: record.message)
        } else {
            let empty = RoomProjection(roomID: record.roomID, title: record.roomID, messages: [], unreadCount: 0)
            rooms.append(snapshot(empty, index: index, dropping: id, adding: record.message))
        }

        return TimelineState(rooms: rooms, index: index)
    }

    private static func snapshot(
        _ room: RoomProjection,
        index: [String: TimelineIndexEntry],
        dropping id: String,
        adding message: MessageProjection?
    ) -> RoomProjection {
        var messages = room.messages.filter { $0.id != id }
        if let message {
            messages.append(message)
        }
        messages.sort { less($0, $1, index: index) }
        return RoomProjection(
            roomID: room.roomID,
            title: room.title,
            messages: messages,
            unreadCount: room.unreadCount
        )
    }

    private static func less(
        _ a: MessageProjection,
        _ b: MessageProjection,
        index: [String: TimelineIndexEntry]
    ) -> Bool {
        return sortKey(a.id) < sortKey(b.id)
    }

    /// Numeric IDs sort numerically and precede non-numeric IDs, which sort lexicographically.
    private static func sortKey(_ id: String) -> (Int, Int, String) {
        if let n = Int(id) { return (0, n, id) }
        return (1, 0, id)
    }
}
