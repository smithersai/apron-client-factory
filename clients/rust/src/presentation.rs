use super::*;
impl State {
    pub fn view(&self, event: &Value) -> Value {
        let mut inbox = Vec::new();
        let mut rows: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
        let timeline = self.timeline.snapshot();
        for record in timeline.rows() {
            let mut m = record.body.clone();
            self.reactions.attach(&record.message_id, &mut m);
            if self.inbox.unread(&m) {
                inbox.push(m.clone())
            }
            rows.entry(record.room.as_str()).or_default().push(m);
        }
        let mut rooms = Vec::new();
        for (id, r) in &self.rooms {
            let mut room = r.record.clone();
            room["room_id"] = json!(id);
            if let Some(book) = &r.members {
                room["members"] = Value::Array(book.users.values().cloned().collect());
            }
            room["messages"] = Value::Array(rows.remove(id.as_str()).unwrap_or_default());
            rooms.push(room)
        }
        let index = rooms::Inbox::step(
            event["key"].as_str().unwrap_or_default(),
            event["index"].as_u64().unwrap_or(0) as usize,
            inbox.len(),
        );
        let mut out = json!({"rooms":rooms,"inbox":inbox,"index":index});
        if event["compose"].is_string() {
            out["request"] = composer::payload(event)
        }
        out
    }
}
