// Shared wire adapter for the generated Frame::Notify contract.
pub fn encode(frame: &Frame) -> String {
    match frame {
        Frame::Request { method,id,params } => json!({"method":method,"id":id,"params":params}),
        Frame::Response { id,result } => json!({"id":id,"result":result}),
        Frame::Notify { method,params } => json!({"method":method,"params":params}),
    }.to_string()
}

pub fn decode(text: &str) -> Result<Frame,FrameError> {
    let malformed = || FrameError::Malformed("invalid frame".into());
    let item: Value = serde_json::from_str(text).map_err(|_|malformed())?;
    let id = item.get("id").map(|v|v.as_str().ok_or_else(malformed)).transpose()?;
    let method = item.get("method").map(|v|v.as_str().ok_or_else(malformed)).transpose()?;
    let params = item.get("params").cloned().unwrap_or_else(||json!({}));
    if !params.is_object() { return Err(malformed()) }
    match (id,method) {
        (Some(id),Some(method)) => Ok(Frame::Request{id:id.into(),method:method.into(),params}),
        (None,Some(method)) => Ok(Frame::Notify{method:method.into(),params}),
        (Some(id),None) => {
            let result=match (item.get("result"),item.get("error")) {
                (Some(r),None)=>r.clone(),
                (None,Some(e))=>json!({"error":e}),
                _=>return Err(malformed()),
            };
            Ok(Frame::Response{id:id.into(),result})
        },
        _=>Err(malformed()),
    }
}

pub fn project_rooms(frames: &[Frame]) -> Vec<RoomSummary> {
    let mut rooms=std::collections::BTreeMap::new();
    for frame in frames {
        let v=match frame {
            Frame::Response{result,..} => result,
            Frame::Notify{method,params} if method=="room_update" => params,
            _ => continue,
        };
        for key in ["joined","updated","not_joined"] {
            for r in v[key].as_array().into_iter().flatten() {
                if let Some(id)=r["room_id"].as_str() {
                    if key=="not_joined" { rooms.remove(id); continue }
                    rooms.insert(id.to_string(),RoomSummary{id:id.into(),name:r["title"].as_str().unwrap_or(id).into()});
                }
            }
        }
    }
    rooms.into_values().collect()
}
