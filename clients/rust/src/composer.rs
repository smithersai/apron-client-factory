use super::*;
pub fn payload(event: &Value) -> Value {
    let room = event["room"].as_str().unwrap_or_default();
    let mid = event["target"].as_str().unwrap_or_default();
    let text = event["compose"].as_str().unwrap_or_default();
    let mut request = json!({"body":{"text":text}});
    if !room.is_empty() {
        request["room_id"] = json!(room)
    }
    if !mid.is_empty() {
        if event["mode"] == "Edit" {
            request["message_id"] = json!(mid)
        } else if let Frame::Request { params, .. } =
            contracts::reply(&RoomId::from(room), mid, text)
        {
            request["reply_to"] = params["reply_to"].clone()
        }
    }
    request
}
