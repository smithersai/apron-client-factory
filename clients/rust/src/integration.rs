use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    ffi::{c_char, CStr, CString},
};
mod accounts;
mod composer;
pub mod contracts;
mod mutations;
mod presentation;
mod recovery;
mod rooms;
pub mod timeline;
mod transport;
use contracts::{Frame, RoomId};
fn list(x: &Value) -> &[Value] {
    x.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn log(x: &Value) -> Option<u64> {
    x["log_id"].as_str()?.parse().ok()
}
#[derive(Default)]
struct State {
    timeline: timeline::Timeline,
    rooms: BTreeMap<String, rooms::Room>,
    reactions: mutations::Reactions,
    inbox: rooms::Inbox,
}
thread_local! { static SESSION:RefCell<State>=RefCell::new(State::default()); }
#[no_mangle]
pub extern "C" fn apron_triage() -> i32 {
    1
}
/// # Safety
/// The host supplies a valid, NUL-terminated UTF-8 buffer for this call.
#[no_mangle]
pub unsafe extern "C" fn apron_event(bytes: *const c_char) -> *mut c_char {
    if bytes.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(event) = serde_json::from_slice::<Value>(CStr::from_ptr(bytes).to_bytes()) else {
        return std::ptr::null_mut();
    };
    SESSION.with_borrow_mut(|s| {
        if event["reset"] == true {
            *s = State::default()
        }
        if let Some(id) = event["drop"].as_str() {
            s.rooms.remove(id);
            let prev = s.timeline.snapshot();
            for record in prev.rows().iter().filter(|r| r.room.as_str() == id) {
                s.reactions.forget(&record.message_id)
            }
            s.timeline = timeline::from_records(
                prev.rows()
                    .iter()
                    .filter(|r| r.room.as_str() != id)
                    .cloned(),
            );
        }
        s.inbox.restore(&event);
        if let Some(frame) = event.get("frame") {
            s.receive(frame)
        }
        CString::new(s.view(&event).to_string())
            .unwrap_or_default()
            .into_raw()
    })
}
/// # Safety
/// The host returns each buffer allocated by apron_event exactly once.
#[no_mangle]
pub unsafe extern "C" fn apron_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr));
    }
}
