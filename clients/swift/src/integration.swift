import Foundation
private var state = Session()

@_cdecl("apron_triage") public func triage() -> Int32 { 0 }
@_cdecl("apron_free") public func release(_ ptr: UnsafeMutablePointer<CChar>?) { free(ptr) }
@_cdecl("apron_event") public func receive(_ bytes: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let bytes, let data = String(validatingUTF8: bytes)?.data(using:.utf8),
        let input = (try? JSONSerialization.jsonObject(with:data)) as? Object else { return strdup("{}") }
    if input["reset"] as? Bool == true { state = Session() }
    if let id = input["drop"] as? String { state.drop(id) }
    if let raw = input["frame"] as? Object, let wire = frame(raw) { state.apply(wire) }
    var out = state.snapshot()
    if input["compose"] != nil { out["request"] = compose(input) }
    guard let json = try? JSONSerialization.data(withJSONObject: out),
        let text = String(data:json,encoding:.utf8) else { return strdup("{}") }
    return strdup(text)
}
