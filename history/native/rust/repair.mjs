import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

// These transformations depend on the inspected projection ABI. On different
// generated code keep the original and require independent evaluation.
const prior = JSON.parse(readFileSync(new URL("before.json", import.meta.url))).inputs
const keys = ["contracts.rs", "recovery.rs", "timeline.rs", "rooms.rs"]
export function repairInbox(files) {
  if (!keys.every((k) => files[k] && createHash("sha256").update(files[k]).digest("hex") === prior[k])) return files
  const result = { ...files }
  result["contracts.rs"] = files["contracts.rs"].replace(
    /        let lowered = url.trim\(\)[\s\S]*?Self \{ origin: origin.to_owned\(\) \}/,
    `        let value = url.trim();
        let Some((protocol, rest)) = value.split_once("://") else {
            return Self { origin: value.to_owned() };
        };
        let scheme = protocol.to_ascii_lowercase();
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = authority.to_ascii_lowercase();
        let port = if scheme == "wss" { ":443" } else { ":80" };
        let normalized = host.strip_suffix(port).unwrap_or(&host);
        Self { origin: format!("{scheme}://{normalized}/{path}") }`
  )
  result["recovery.rs"] = files["recovery.rs"].replace("params.get(\"id\")", "params.get(\"log_id\")")
  result["timeline.rs"] = files["timeline.rs"].replace(
    "    cmp_ids(&a.log_id, &b.log_id) == Ok(Ordering::Greater)",
    `    if b.body.is_none() && a.body.is_some() { return false; }
    match cmp_ids(&a.log_id, &b.log_id) {
        Ok(Ordering::Greater) => true,
        Ok(Ordering::Equal) => a.body.is_none() && b.body.is_some(),
        _ => false,
    }`
  )
  result["rooms.rs"] = files["rooms.rs"].replace(
    /    let mut seen = BTreeSet::new\(\);[\s\S]*?\n    out\n}/,
    `    let mut order = Vec::new();
    let mut latest: BTreeMap<String, (u64, Option<InboxItem>)> = BTreeMap::new();
    for frame in frames {
        let Frame::Notify { method, params } = frame else { continue };
        if method != "message" { continue; }
        let Some(message_id) = text_of(params,"message_id") else { continue };
        if acked.contains(&message_id) { continue; }
        let log = text_of(params,"log_id").and_then(|s| s.parse().ok()).unwrap_or(0);
        let deleted = params["deleted"].as_bool() == Some(true);
        if let Some((current,item)) = latest.get(&message_id) {
            if item.is_none() || log < *current || (log == *current && !deleted) { continue; }
        } else {
            order.push(message_id.clone());
        }
        let item = (!deleted).then(|| InboxItem {
            room_id: text_of(params,"room_id").unwrap_or_else(|| GENERAL.to_owned()),
            message_id: message_id.clone(),
            author: text_of(&params["from"],"name").or_else(|| text_of(&params["from"],"user_id")).unwrap_or_default(),
            preview: params.get("body").map(preview).unwrap_or_default(),
        });
        latest.insert(message_id,(log,item));
    }
    order.into_iter().filter_map(|id| latest.remove(&id)?.1).collect()
}`
  )
  for (const key of keys) assert.notEqual(files[key], result[key])
  return result
}
