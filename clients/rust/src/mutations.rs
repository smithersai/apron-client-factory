use super::*;
#[derive(Default)]
pub struct Reactions(BTreeMap<String, BTreeMap<String, (u64, BTreeSet<String>)>>);
impl Reactions {
    pub fn forget(&mut self, id: &str) {
        self.0.remove(id);
    }
    pub fn apply(&mut self, record: &Value) {
        let (Some(id), Some(seq)) = (record["message_id"].as_str(), log(record)) else {
            return;
        };
        let users = self.0.entry(id.into()).or_default();
        for set in list(&record["reactions"]) {
            let Some(author) = set["from"]["user_id"].as_str() else {
                continue;
            };
            if users.get(author).is_some_and(|(v, _)| *v >= seq) {
                continue;
            }
            let emojis = list(&set["emojis"])
                .iter()
                .filter_map(|e| e.as_str().map(String::from))
                .collect();
            users.insert(author.into(), (seq, emojis));
        }
    }
    pub fn attach(&self, id: &str, msg: &mut Value) {
        if msg["deleted"] == true {
            return;
        }
        let mut grouped: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        if let Some(users) = self.0.get(id) {
            for (author, (_, emojis)) in users {
                for e in emojis {
                    grouped.entry(e).or_default().push(author);
                }
            }
        }
        if !grouped.is_empty() {
            msg["reactions"] = Value::Array(
                grouped
                    .into_iter()
                    .map(|(emoji, ids)| json!({"emoji":emoji,"user_ids":ids}))
                    .collect(),
            );
        }
    }
}
