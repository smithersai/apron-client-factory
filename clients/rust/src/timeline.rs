use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde_json::Value;

use crate::RoomId;

/// Where a record was observed. Higher rank wins ties at the same sequence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Live,
    History,
    Embedded,
}

impl Source {
    fn rank(self) -> u8 {
        match self {
            Source::Live => 2,
            Source::History => 1,
            Source::Embedded => 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub source: Source,
    /// Parsed numerically from the wire ID; never compared as text.
    pub seq: u64,
    pub room: RoomId,
    pub message_id: String,
    pub body: Value,
}

/// Total precedence for a record: numeric sequence first, then source rank.
fn precedence(r: &Record) -> (u64, u8) {
    (r.seq, r.source.rank())
}

/// Immutable, ordered view of the timeline with a message-ID index.
/// Cloning is cheap; rows keep their positions for a given snapshot, so
/// callers can anchor scroll position on `message_id` across snapshots.
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    rows: Arc<[Record]>,
    index: Arc<HashMap<String, usize>>,
}

impl Snapshot {
    fn build(entries: &BTreeMap<String, Record>) -> Self {
        let mut rows: Vec<Record> = entries.values().cloned().collect();
        rows.sort_by_key(|r| r.message_id.parse::<u64>().unwrap_or(u64::MAX));
        let index: HashMap<String, usize> = rows
            .iter()
            .enumerate()
            .map(|(i, r)| (r.message_id.clone(), i))
            .collect();
        Snapshot {
            rows: rows.into(),
            index: Arc::new(index),
        }
    }

    /// All rows in stable order.
    pub fn rows(&self) -> &[Record] {
        &self.rows
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// Virtualization window: up to `len` rows starting at `start`, clamped to bounds.
    pub fn window(&self, start: usize, len: usize) -> &[Record] {
        let s = start.min(self.rows.len());
        let e = s.saturating_add(len).min(self.rows.len());
        &self.rows[s..e]
    }

    pub fn position(&self, message_id: &str) -> Option<usize> {
        self.index.get(message_id).copied()
    }

    pub fn get(&self, message_id: &str) -> Option<&Record> {
        self.position(message_id).map(|i| &self.rows[i])
    }
}

/// Deduplicated timeline keyed by `message_id`. The cached snapshot is
/// rebuilt on every accepted change, so `snapshot()` is always complete.
#[derive(Clone, Debug, PartialEq)]
pub struct Timeline {
    entries: BTreeMap<String, Record>,
    snap: Snapshot,
}

impl Timeline {
    pub fn new() -> Self {
        let entries = BTreeMap::new();
        let snap = Snapshot::build(&entries);
        Timeline { entries, snap }
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snap.clone()
    }
}

impl Default for Timeline {
    fn default() -> Self {
        Self::new()
    }
}

/// Applies one record. A record replaces the stored entry for its `message_id`
/// unless the stored entry has strictly higher precedence. The winning record
/// supplies the whole entry (room, seq, and body), so omitted fields are dropped
/// and moves between rooms update in place.
pub fn reduce(mut state: Timeline, record: Record) -> Timeline {
    let stale = state.entries.get(&record.message_id).is_some_and(|old| {
        (old.body["deleted"] == true && record.body["deleted"] != true)
            || (precedence(old) > precedence(&record)
                && !(record.seq == old.seq && record.body["deleted"] == true))
    });
    if stale {
        return state;
    }
    state.entries.insert(record.message_id.clone(), record);
    state.snap = Snapshot::build(&state.entries);
    state
}

pub fn from_records(records: impl IntoIterator<Item = Record>) -> Timeline {
    records.into_iter().fold(Timeline::new(), reduce)
}
