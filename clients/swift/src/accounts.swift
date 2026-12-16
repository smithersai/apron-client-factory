import Foundation
struct MemberBook {
    var users = [String: Object]()
    var stamps = [String: Int]()
    mutating func change(_ record: Object) {
        let log = number(record["log_id"])
        for item in array(record["members"]) {
            let user = object(item["user"])
            let id = string(user["user_id"])
            guard !id.isEmpty, log > (stamps[id] ?? -1) else { continue }
            stamps[id] = log
            users[id] = (item["joined"] as? Bool == true) ? user : nil
        }
    }
}
