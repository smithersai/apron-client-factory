use super::*;
#[derive(Default)]
pub struct Room {
    pub record: Value,
    pub members: Option<accounts::Membership>,
}
impl Room {
    pub fn apply(&mut self, input: &Value) {
        if log(&self.record) > log(input) {
            return;
        }
        let mut rec = json!({});
        for key in [
            "title",
            "description",
            "room_id",
            "parent_room_id",
            "log_id",
        ] {
            if let Some(value) = input.get(key) {
                rec[key] = value.clone();
            }
        }
        if let Some(users) = input["members"].as_array() {
            let mut book = accounts::Membership::default();
            for u in users {
                if let Some(id) = u["user_id"].as_str() {
                    book.users.insert(id.into(), u.clone());
                }
            }
            self.members = Some(book);
        }
        self.record = rec;
    }
}
#[derive(Default)]
pub struct Inbox {
    pub user: String,
    pub resolved: BTreeSet<String>,
}
impl Inbox {
    pub fn restore(&mut self, event: &Value) {
        if let Some(user) = event["user"].as_str() {
            self.user = user.to_owned()
        }
        if let Some(ids) = event["resolved"].as_array() {
            self.resolved = ids
                .iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect()
        }
    }
    pub fn unread(&self, m: &Value) -> bool {
        m["deleted"] != true
            && m["from"]["user_id"] != self.user
            && m["message_id"]
                .as_str()
                .is_some_and(|s| !self.resolved.contains(s))
    }
    pub fn step(key: &str, index: usize, count: usize) -> usize {
        if key == "j" {
            index.saturating_add(1).min(count.saturating_sub(1))
        } else {
            index.saturating_sub(1)
        }
    }
}
