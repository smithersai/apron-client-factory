import Foundation
struct Reactions {
    private var sets = [String: [String: (Int,Set<String>)]]()
    mutating func remove(_ id:String) { sets.removeValue(forKey:id) }
    mutating func apply(_ record: Object) {
        let mid = string(record["message_id"]), log = number(record["log_id"])
        for row in array(record["reactions"]) {
            let user = string(object(row["from"])["user_id"])
            guard !user.isEmpty, log > (sets[mid]?[user]?.0 ?? -1) else { continue }
            sets[mid,default:[:]][user] = (log, Set(row["emojis"] as? [String] ?? []))
        }
    }
    func grouped(_ mid: String) -> [Object] {
        var byEmoji = [String:[String]]()
        for (user, pair) in sets[mid] ?? [:] {
            for emoji in pair.1 { byEmoji[emoji,default:[]].append(user) }
        }
        return byEmoji.keys.sorted().map { ["emoji":$0, "user_ids":(byEmoji[$0] ?? []).sorted()] }
    }
}
