// app_state 文本树：行格式与增量 diff（纯函数，宿主与 host-tests 共用）。
import CoreGraphics
import Foundation

struct TreeLine: Equatable {
  let id: Int
  let depth: Int
  let text: String

  var rendered: String { String(repeating: "\t", count: depth) + text }
}

enum TreeText {
  /// 单行化：换行 / 制表符折成空格，超长截断。
  static func inline(_ s: String, max: Int) -> String {
    var t = s.replacingOccurrences(of: "\r\n", with: " ")
    t = t.map { ($0 == "\n" || $0 == "\r" || $0 == "\t") ? " " : String($0) }.joined()
    t = t.trimmingCharacters(in: .whitespaces)
    return t.count > max ? String(t.prefix(max)) + "…" : t
  }

  /// "3 edit 地址和搜索 (settable, focused) Value: "…" Help: … ID: … Actions: ShowMenu @[x,y,w,h]"
  static func node(id: Int, type: String, name: String?, traits: [String], value: String?, help: String?,
                   ident: String?, actions: [String], box: CGRect?) -> String {
    var parts = ["\(id) \(type)"]
    if let n = name.map({ inline($0, max: 120) }), !n.isEmpty { parts.append(n) }
    if !traits.isEmpty { parts.append("(\(traits.joined(separator: ", ")))") }
    if let v = value.map({ inline($0, max: 200) }), !v.isEmpty {
      parts.append("Value: \"\(v.replacingOccurrences(of: "\"", with: "\\\""))\"")
    }
    if let h = help.map({ inline($0, max: 120) }), !h.isEmpty { parts.append("Help: \(h)") }
    if let i = ident.map({ inline($0, max: 80) }), !i.isEmpty { parts.append("ID: \(i)") }
    if !actions.isEmpty {
      parts.append("Actions: " + actions.map { $0.hasPrefix("AX") ? String($0.dropFirst(2)) : $0 }.joined(separator: ", "))
    }
    if let b = box {
      let v = [b.minX, b.minY, b.width, b.height].map { String(Int(Double($0).rounded())) }
      parts.append("@[\(v.joined(separator: ","))]")
    }
    return parts.joined(separator: " ")
  }

  /// 去掉坐标后的简短描述（焦点行、消失行用）。
  static func short(_ text: String) -> String {
    if let r = text.range(of: " @[", options: .backwards) { return String(text[..<r.lowerBound]) }
    return text
  }

  static func render(_ lines: [TreeLine]) -> String { lines.map(\.rendered).joined(separator: "\n") }

  struct Diff {
    var added: [TreeLine] = []
    var removed: [TreeLine] = []
    var changed: [TreeLine] = []
    var count: Int { added.count + removed.count + changed.count }
    var isEmpty: Bool { count == 0 }
  }

  /// 按编号比对：新编号 = 新增，旧编号不在 = 消失，文本或层级变了 = 变化。
  static func diff(old: [TreeLine], new: [TreeLine]) -> Diff {
    var d = Diff()
    var before: [Int: TreeLine] = [:]
    for l in old { before[l.id] = l }
    var seen = Set<Int>()
    for l in new {
      seen.insert(l.id)
      if let o = before[l.id] {
        if o.text != l.text || o.depth != l.depth { d.changed.append(l) }
      } else {
        d.added.append(l)
      }
    }
    for l in old where !seen.contains(l.id) { d.removed.append(l) }
    return d
  }

  /// 差异超过全量 60% 时直接给全量更省事。
  static func preferFull(_ d: Diff, total: Int) -> Bool {
    Double(d.count) > 0.6 * Double(max(total, 1))
  }

  static func renderDiff(_ d: Diff, new: [TreeLine]) -> String {
    let addedIds = Set(d.added.map(\.id)), changedIds = Set(d.changed.map(\.id))
    var out: [String] = []
    for l in new {
      if addedIds.contains(l.id) { out.append("+ " + l.text) } else if changedIds.contains(l.id) { out.append("~ " + l.text) }
    }
    for l in d.removed { out.append("- " + short(l.text)) }
    return out.joined(separator: "\n")
  }
}
