// pc-host 公共基础：错误、JSON 输出、参数解析、权限与锁屏守卫。
// 坐标统一为 CoreGraphics 全局「点」：主屏左上角 (0,0)，y 向下。
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import Foundation

// 与插件清单 version 一致（tests/macosPcControl.test.js 断言）：14 版 plugin/com.stabledge.pc-control.macos，
// 12 版 plugin/com.stabledge.pc-control.macos12（同一基础版本 + `-macos12`，保护清单 §39）。
#if PC_HOST_MACOS12
let HOST_VERSION = "1.0.7-macos12"
#else
let HOST_VERSION = "1.0.7"
#endif

typealias JSON = [String: Any]

/// 宿主错误：序列化为 "CODE: 说明"，worker 按前缀还原错误码；data 为结构化附加字段
/// （如 reason / user_action_required / disturbed，保护清单 §42），帧里单独的 "data" 字段，worker 透传到 error.data。
struct PcError: Error {
  let code: String
  let message: String
  var data: JSON?
  init(_ code: String, _ message: String, data: JSON? = nil) {
    self.code = code
    self.message = message
    self.data = data
  }
  var text: String { "\(code): \(message)" }
}

/// 让回调式 API 的结果跨线程回传（配合信号量同步等待）。
final class Box<T>: @unchecked Sendable {
  var value: T
  init(_ value: T) { self.value = value }
}

// MARK: - stdout 帧

private let outLock = NSLock()

func emit(_ frame: JSON) {
  let clean = sanitize(frame)
  var data: Data
  if let d = try? JSONSerialization.data(withJSONObject: clean, options: [.withoutEscapingSlashes]) {
    data = d
  } else {
    let id = frame["id"] ?? NSNull()
    let fallback: JSON = ["id": sanitize(id), "ok": false, "error": "HOST_ERROR: result is not JSON-serializable"]
    data = (try? JSONSerialization.data(withJSONObject: fallback)) ?? Data("{\"ok\":false}".utf8)
  }
  data.append(0x0A)
  outLock.lock()
  FileHandle.standardOutput.write(data)
  outLock.unlock()
}

func logErr(_ s: String) {
  FileHandle.standardError.write(Data("[pc-host] \(s)\n".utf8))
}

/// NaN / Inf 降级为 null，几何类型转数组，避免整帧序列化失败。
func sanitize(_ v: Any) -> Any {
  switch v {
  case is NSNull, is String:
    return v
  case let d as [String: Any]:
    var out: [String: Any] = [:]
    for (k, x) in d { out[k] = sanitize(x) }
    return out
  case let a as [Any]:
    return a.map(sanitize)
  case let n as NSNumber:
    if isBoolNumber(n) { return n }
    return n.doubleValue.isFinite ? n : NSNull()
  case let r as CGRect:
    return boxArray(r)
  case let p as CGPoint:
    return [num(p.x), num(p.y)]
  default:
    return String(describing: v)
  }
}

func isBoolNumber(_ v: Any) -> Bool {
  guard let n = v as? NSNumber else { return false }
  return CFGetTypeID(n) == CFBooleanGetTypeID()
}

/// 坐标数字：整数点输出 Int，否则保留一位小数。
func num(_ v: CGFloat) -> Any { num(Double(v)) }
func num(_ v: Double) -> Any {
  guard v.isFinite else { return NSNull() }
  let r = v.rounded()
  if abs(v - r) < 0.05 { return Int(r) }
  return (v * 10).rounded() / 10
}

func boxArray(_ r: CGRect) -> [Any] {
  [num(r.minX), num(r.minY), num(r.width), num(r.height)]
}

func truncText(_ s: String?, _ n: Int) -> String? {
  guard var s = s else { return nil }
  s = s.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ")
  if s.count > n { return String(s.prefix(n)) + "..." }
  return s
}

// MARK: - 参数

enum Args {
  static func has(_ a: JSON, _ k: String) -> Bool {
    guard let v = a[k] else { return false }
    return !(v is NSNull)
  }
  static func double(_ a: JSON, _ k: String) -> Double? {
    guard let v = a[k] else { return nil }
    if let n = v as? NSNumber, !isBoolNumber(n) {
      let d = n.doubleValue
      return d.isFinite ? d : nil
    }
    if let s = v as? String { return Double(s.trimmingCharacters(in: .whitespaces)) }
    return nil
  }
  static func int(_ a: JSON, _ k: String) -> Int? {
    guard let d = double(a, k) else { return nil }
    return Int(d.rounded())
  }
  static func int(_ a: JSON, _ k: String, _ def: Int) -> Int { int(a, k) ?? def }
  static func bool(_ a: JSON, _ k: String) -> Bool {
    guard let v = a[k] else { return false }
    if let n = v as? NSNumber { return n.boolValue }
    if let s = v as? String { return ["true", "1", "yes"].contains(s.lowercased()) }
    return false
  }
  static func string(_ a: JSON, _ k: String) -> String? {
    guard let v = a[k] else { return nil }
    if let s = v as? String { return s }
    if let n = v as? NSNumber, !isBoolNumber(n) { return n.stringValue }
    return nil
  }
  static func nonEmpty(_ a: JSON, _ k: String) -> String? {
    guard let s = string(a, k)?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
    return s
  }
  static func requireDouble(_ a: JSON, _ k: String) throws -> Double {
    guard let d = double(a, k) else { throw PcError("BAD_ARGS", "\(k) is required (number)") }
    return d
  }
  static func point(_ a: JSON, _ kx: String = "x", _ ky: String = "y") throws -> CGPoint {
    CGPoint(x: try requireDouble(a, kx), y: try requireDouble(a, ky))
  }
  static func rect(_ v: Any?) -> CGRect? {
    guard let arr = v as? [Any], arr.count >= 4 else { return nil }
    let ns = arr.prefix(4).compactMap { ($0 as? NSNumber)?.doubleValue }
    guard ns.count == 4, ns[2] > 0, ns[3] > 0 else { return nil }
    return CGRect(x: ns[0], y: ns[1], width: ns[2], height: ns[3])
  }
}

// MARK: - 线程

/// AppKit 调用统一回到主线程（主线程跑 RunLoop.main）。
func onMain<T>(_ f: () throws -> T) rethrows -> T {
  if Thread.isMainThread { return try f() }
  return try DispatchQueue.main.sync(execute: f)
}

func sleepMs(_ ms: Int) {
  if ms > 0 { usleep(useconds_t(ms) * 1000) }
}

// MARK: - 权限与守卫

enum Guard {
  static func permissions() -> JSON {
    [
      "accessibility": AXIsProcessTrusted(),
      "post_events": CGPreflightPostEventAccess(),
      "screen_recording": CGPreflightScreenCaptureAccess(),
    ]
  }

  static func requireAX() throws {
    if !AXIsProcessTrusted() {
      throw PcError("PERMISSION_ACCESSIBILITY",
                    "StablEdge has no Accessibility permission; grant it in Settings > System > Computer control permissions")
    }
  }

  static func requireInput() throws {
    if !CGPreflightPostEventAccess() && !AXIsProcessTrusted() {
      throw PcError("PERMISSION_ACCESSIBILITY",
                    "StablEdge cannot post input events (Accessibility not granted); grant it in Settings > System > Computer control permissions")
    }
  }

  static func requireScreenRecording() throws {
    if !CGPreflightScreenCaptureAccess() {
      throw PcError("PERMISSION_SCREEN_RECORDING",
                    "StablEdge has no Screen Recording permission; grant it in Settings > System > Computer control permissions")
    }
  }

  static func screenLocked() -> Bool {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return (d["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false
  }

  static func requireUnlocked() throws {
    if screenLocked() {
      throw PcError("SCREEN_LOCKED", "the screen is locked; nothing can be seen or controlled until the user unlocks it")
    }
  }

  /// 用户把鼠标停在主屏左上角 = 紧急停止。
  static func failsafe() throws {
    let p = Input.location()
    if p.x >= 0, p.y >= 0, p.x <= 1, p.y <= 1 {
      throw PcError("FAILSAFE", "mouse is parked at the top-left corner of the primary screen; input refused until it is moved away")
    }
  }

  static func secureInput() -> Bool { IsSecureEventInputEnabled() }
}
