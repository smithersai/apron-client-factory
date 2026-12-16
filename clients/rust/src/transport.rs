use super::*;
impl State {
    pub fn receive(&mut self, wire: &Value) {
        match contracts::decode(&wire.to_string()) {
            Ok(Frame::Event { method, params }) => match method.as_str() {
                "room_update" => self.sync(&params),
                "message" => self.message(&params, timeline::Source::Live),
                "reactions" => self.reactions.apply(&params),
                _ => (),
            },
            Ok(Frame::Response { result, .. }) => self.sync(&result),
            _ => (),
        }
    }
}
