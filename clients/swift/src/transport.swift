import Foundation
typealias Object = [String: Any]
func string(_ v: Any?) -> String { v as? String ?? "" }
func object(_ v: Any?) -> Object { v as? Object ?? [:] }
func array(_ v: Any?) -> [Object] { v as? [Object] ?? [] }
func number(_ v: Any?) -> Int { Int(string(v)) ?? -1 }
func frame(_ input: Object) -> WireFrame? {
    guard let bytes = try? JSONSerialization.data(withJSONObject: input),
          let text = String(data: bytes, encoding: .utf8) else { return nil }
    return WireFrame(text: text)
}
