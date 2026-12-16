use super::*;
impl State {
    pub fn message(&mut self, body: &Value, source: timeline::Source) {
        let (Some(mid), Some(seq), Some(room)) = (
            body["message_id"].as_str(),
            log(body),
            body["room_id"].as_str(),
        ) else {
            return;
        };
        if room.is_empty() || mid.is_empty() {
            return;
        }
        if source != timeline::Source::Embedded && log(&body["reply_to"]).is_some() {
            self.message(&body["reply_to"], timeline::Source::Embedded);
        }
        let record = timeline::Record {
            source,
            seq,
            room: room.into(),
            message_id: mid.to_owned(),
            body: body.clone(),
        };
        self.timeline = timeline::reduce(std::mem::take(&mut self.timeline), record);
        self.rooms.entry(room.into()).or_default();
    }
    pub fn sync(&mut self, v: &Value) {
        for kind in ["joined", "updated", "rooms"] {
            for r in list(&v[kind]) {
                if let Some(id) = r["room_id"].as_str() {
                    self.rooms.entry(id.into()).or_default().apply(r)
                }
            }
        }
        for m in list(&v["memberships"]) {
            if let Some(id) = m["room_id"].as_str() {
                self.rooms
                    .entry(id.into())
                    .or_default()
                    .members
                    .get_or_insert_with(Default::default)
                    .update(m);
            }
        }
        for m in list(&v["messages"]) {
            self.message(m, timeline::Source::History)
        }
        for r in list(&v["reactions"]) {
            self.reactions.apply(r)
        }
    }
}
