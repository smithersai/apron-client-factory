use super::*;
#[derive(Default)]
pub struct Membership {
    pub users: BTreeMap<String, Value>,
    versions: BTreeMap<String, u64>,
}
impl Membership {
    pub fn update(&mut self, event: &Value) {
        let Some(seq) = log(event) else { return };
        for change in list(&event["members"]) {
            let user = &change["user"];
            let Some(id) = user["user_id"].as_str() else {
                continue;
            };
            if self.versions.get(id).is_some_and(|v| *v >= seq) {
                continue;
            }
            self.versions.insert(id.into(), seq);
            if change["joined"] == true {
                self.users.insert(id.into(), user.clone());
            } else {
                self.users.remove(id);
            }
        }
    }
}
