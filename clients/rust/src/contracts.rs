//! Shared contracts for the native triage client.
//! Dependency-light: serde_json and std only. No AppKit, network, or platform types.

use serde_json::{json, Map, Value};
use std::fmt;
// ---- Identifiers -----------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RoomId(String);

impl RoomId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<&str> for RoomId {
    fn from(s: &str) -> Self {
        Self(s.to_owned())
    }
}

impl From<String> for RoomId {
    fn from(s: String) -> Self {
        Self(s)
    }
}

impl fmt::Display for RoomId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

// ---- Wire (Apron v11) ------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Frame {
    Request {
        method: String,
        id: String,
        params: Value,
    },
    Response {
        id: String,
        result: Value,
    },
    Event {
        method: String,
        params: Value,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum WireError {
    Json(String),
    Shape(&'static str),
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WireError::Json(e) => write!(f, "invalid JSON: {e}"),
            WireError::Shape(e) => write!(f, "invalid frame: {e}"),
        }
    }
}

pub fn encode(frame: &Frame) -> String {
    let value = match frame {
        Frame::Request { method, id, params } => {
            json!({"method": method, "id": id, "params": params})
        }
        Frame::Response { id, result } => json!({"id": id, "result": result}),
        Frame::Event { method, params } => json!({"method": method, "params": params}),
    };
    value.to_string()
}

fn text_field(obj: &Map<String, Value>, key: &str) -> Result<Option<String>, WireError> {
    match obj.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(WireError::Shape("field must be a string")),
    }
}

fn params_field(obj: &Map<String, Value>) -> Result<Value, WireError> {
    obj.get("params")
        .cloned()
        .ok_or(WireError::Shape("method frame needs params"))
}

pub fn decode(text: &str) -> Result<Frame, WireError> {
    let value: Value = serde_json::from_str(text).map_err(|e| WireError::Json(e.to_string()))?;
    let obj = value
        .as_object()
        .ok_or(WireError::Shape("frame must be an object"))?;
    match (text_field(obj, "method")?, text_field(obj, "id")?) {
        (Some(method), Some(id)) => Ok(Frame::Request {
            method,
            id,
            params: params_field(obj)?,
        }),
        (Some(method), None) => Ok(Frame::Event {
            method,
            params: params_field(obj)?,
        }),
        (None, Some(id)) => {
            let result = obj
                .get("result")
                .cloned()
                .ok_or(WireError::Shape("response needs result"))?;
            Ok(Frame::Response { id, result })
        }
        (None, None) => Err(WireError::Shape("frame needs method or id")),
    }
}

pub fn reply(room: &RoomId, message_id: &str, text: &str) -> Frame {
    Frame::Request {
        method: "message".into(),
        id: format!("reply-{message_id}"),
        params: json!({
            "room_id": room.as_str(),
            "reply_to": {"message_id": message_id},
            "body": {"text": text},
        }),
    }
}
