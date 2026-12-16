func compose(_ input: Object) -> Object {
    var params: Object = ["body": ["text":string(input["compose"])]]
    let room = string(input["room"]), target = string(input["target"])
    if !room.isEmpty { params["room_id"] = room }
    if !target.isEmpty {
        if string(input["mode"]) == "Edit" { params["message_id"] = target }
        else { params["reply_to"] = ["message_id":target] }
    }
    return params
}
