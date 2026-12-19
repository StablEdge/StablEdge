// 测试探针：输出前台应用、真实光标位置、指定应用第一个文本区的内容（AX 读取，不经 AppleScript）。
import AppKit
import ApplicationServices
let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? "?"
let m = CGEvent(source: nil)?.location ?? .zero
var text = ""
if CommandLine.arguments.count > 1,
   let app = NSRunningApplication.runningApplications(withBundleIdentifier: CommandLine.arguments[1]).first {
  func find(_ e: AXUIElement, _ d: Int) -> String? {
    if d > 12 { return nil }
    var r: CFTypeRef?
    AXUIElementCopyAttributeValue(e, kAXRoleAttribute as CFString, &r)
    if (r as? String) == "AXTextArea" {
      var v: CFTypeRef?
      AXUIElementCopyAttributeValue(e, kAXValueAttribute as CFString, &v)
      return v as? String ?? ""
    }
    var c: CFTypeRef?
    AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &c)
    for k in (c as? [AXUIElement]) ?? [] { if let s = find(k, d + 1) { return s } }
    return nil
  }
  text = find(AXUIElementCreateApplication(app.processIdentifier), 0) ?? "<no textarea>"
}
var overlay: [String] = []
if let ps = ProcessInfo.processInfo.environment["PROBE_PID"], let pid = Int(ps),
   let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
  for w in l where (w[kCGWindowOwnerPID as String] as? Int) == pid {
    overlay.append("\(w[kCGWindowName as String] ?? "")@\(w[kCGWindowLayer as String] ?? "")")
  }
}
let o: [String: Any] = ["overlay": overlay, "front": front, "bundle": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "", "mouse": "\(Int(m.x)),\(Int(m.y))", "text": text]
print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!)
