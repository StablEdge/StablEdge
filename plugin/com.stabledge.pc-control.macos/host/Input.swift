// 键盘输入：CGEvent，只在 Input.toPid(pid) { … } 里定向投递给目标进程（后台，不经全局事件流）。
// 1.0.6 起完全静默：没有前台路径——不往 HID 事件流发事件、不移动真实鼠标；没有投递目标时报 BACKGROUND_UNAVAILABLE。
// 鼠标事件由 BgInput.swift 经 SkyLight 投递给目标窗口。
import AppKit
import CoreGraphics
import Foundation

enum Input {
  static let source = CGEventSource(stateID: .hidSystemState)

  static func location() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

  /// 当前键盘事件的投递目标：nil = HID 事件流。宿主命令在单一串行队列执行，无并发。
  private static var targetPid: pid_t?

  static func toPid<T>(_ pid: pid_t, _ f: () throws -> T) rethrows -> T {
    let saved = targetPid
    targetPid = pid
    defer { targetPid = saved }
    return try f()
  }

  private static func post(_ e: CGEvent?) throws {
    guard let e = e else { throw PcError("INPUT_BLOCKED", "could not create the input event") }
    // 没有投递目标 = 只能发到全局事件流（前台）：已不支持，宿主不存在前台键鼠路径
    guard let pid = targetPid else { throw Bg.unavailable("this keystroke has no background target window") }
    // 键盘走公开 postToPid：目标窗口已是进程内 key window 时 AppKit / Chromium 都接受
    e.postToPid(pid)
    Fg.noteOwnInput()
  }

  // MARK: 鼠标

  enum Button: String {
    case left, right, middle
    var cg: CGMouseButton { self == .left ? .left : self == .right ? .right : .center }
    func type(down: Bool) -> CGEventType {
      switch self {
      case .left: return down ? .leftMouseDown : .leftMouseUp
      case .right: return down ? .rightMouseDown : .rightMouseUp
      case .middle: return down ? .otherMouseDown : .otherMouseUp
      }
    }
    var dragType: CGEventType {
      self == .left ? .leftMouseDragged : self == .right ? .rightMouseDragged : .otherMouseDragged
    }
  }

  static func button(_ name: String?) throws -> Button {
    let n = (name ?? "left").lowercased()
    guard let b = Button(rawValue: n) else { throw PcError("BAD_ARGS", "button must be left/right/middle") }
    return b
  }

  // MARK: 键盘

  static let keyCodes: [String: CGKeyCode] = {
    var m: [String: CGKeyCode] = [
      "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
      "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
      "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
      "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
      ".": 47, "`": 50,
      "enter": 36, "return": 36, "tab": 48, "space": 49, "backspace": 51, "esc": 53, "escape": 53,
      "delete": 117, "del": 117, "forwarddelete": 117, "insert": 114, "help": 114,
      "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
      "left": 123, "right": 124, "down": 125, "up": 126,
      "cmd": 55, "command": 55, "win": 55, "meta": 55, "super": 55, "rcmd": 54,
      "shift": 56, "rshift": 60, "capslock": 57,
      "alt": 58, "option": 58, "opt": 58, "ralt": 61, "roption": 61,
      "ctrl": 59, "control": 59, "rctrl": 62, "fn": 63,
      "kpenter": 76, "numpadenter": 76,
    ]
    let f: [CGKeyCode] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]
    for (i, code) in f.enumerated() { m["f\(i + 1)"] = code }
    return m
  }()

  static let modifierFlags: [CGKeyCode: CGEventFlags] = [
    55: .maskCommand, 54: .maskCommand, 56: .maskShift, 60: .maskShift, 58: .maskAlternate, 61: .maskAlternate,
    59: .maskControl, 62: .maskControl, 63: .maskSecondaryFn, 57: .maskAlphaShift,
  ]

  /// 媒体键是系统级事件（NX_SYSDEFINED，只能发到全局事件流），后台做不到：只用来认出它们并报 BACKGROUND_UNAVAILABLE。
  static let mediaKeys: [String: Int] = [
    "volumeup": 0, "volumedown": 1, "volumemute": 7, "mute": 7,
    "playpause": 16, "play": 16, "nexttrack": 17, "next": 17, "prevtrack": 18, "previous": 18,
  ]

  static func keyCode(_ name: String) -> CGKeyCode? {
    let k = name.lowercased()
    if let c = keyCodes[k] { return c }
    return nil
  }

  static func key(_ code: CGKeyCode, down: Bool, flags: CGEventFlags = []) throws {
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    e?.flags = flags
    try post(e)
  }

  static func tap(_ code: CGKeyCode, flags: CGEventFlags = []) throws {
    try key(code, down: true, flags: flags)
    sleepMs(8)
    try key(code, down: false, flags: flags)
  }

  static func mediaUnavailable(_ name: String) -> PcError {
    Bg.unavailable("media key '\(name)' is a system-wide event (it acts on whatever is playing) and cannot be sent to one app")
  }

  /// 单个按键：已知名称走键码，其它单字符按 Unicode 输入；媒体键报 BACKGROUND_UNAVAILABLE。
  static func pressKey(_ name: String, times: Int) throws -> String {
    let n = max(1, min(times, 200))
    if let code = keyCode(name) {
      for _ in 0..<n { try tap(code); sleepMs(30) }
      return "keycode"
    }
    if mediaKeys[name.lowercased()] != nil { throw mediaUnavailable(name) }
    if name.count == 1 {
      for _ in 0..<n { try typeText(name, delayMs: 0); sleepMs(30) }
      return "unicode"
    }
    throw PcError("UNKNOWN_KEY", name)
  }

  /// 组合键：依次按下（修饰键累积进 flags），逆序松开。
  static func hotkey(_ names: [String]) throws {
    let codes = try names.map { n -> CGKeyCode in
      guard let c = keyCode(n) else { throw PcError("UNKNOWN_KEY", n) }
      return c
    }
    var flags: CGEventFlags = []
    for c in codes {
      if let f = modifierFlags[c] { flags.insert(f) }
      try key(c, down: true, flags: flags)
      sleepMs(20)
    }
    for c in codes.reversed() {
      if let f = modifierFlags[c] { flags.remove(f) }
      try key(c, down: false, flags: flags)
      sleepMs(20)
    }
  }

  /// Unicode 直接输入（不经输入法），按字素发送；\n → Return，\t → Tab。
  static func typeText(_ text: String, delayMs: Int) throws {
    for ch in text {
      if ch == "\r" { continue }
      if ch == "\n" || ch == "\r\n" {
        try tap(36)
      } else if ch == "\t" {
        try tap(48)
      } else {
        let units = Array(String(ch).utf16)
        for down in [true, false] {
          let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
          e?.flags = []
          units.withUnsafeBufferPointer { buf in
            e?.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
          }
          try post(e)
        }
      }
      sleepMs(delayMs)
    }
  }
}
