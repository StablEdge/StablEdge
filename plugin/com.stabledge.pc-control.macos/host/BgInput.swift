// 后台输入（Codex Computer Use 同款）：事件定向投递给目标窗口所在进程，不经全局 HID 事件流——
// 用户的真实光标不动、前台应用与 key window 不变，Agent 与用户可以同时工作。
//
// 点击（Chromium 兼容配方，来自 Codex 逆向 + cua-driver）：
//   1. 给目标进程发「合成激活」记录（只发给目标，不碰用户的前台应用）；
//   2. 目标点 mouseMoved（刷新 AppKit 的指针跟踪状态，否则后台 NSButton 不响应）；
//   3. 左键先在屏外 (-1,-1) 补一次按下/抬起（满足 Chromium 的用户激活门槛，不命中任何元素）；
//   4. 目标点按下/抬起。每个事件写 字段 40=pid、51/91/92=窗口号、58=手势编号、CGEventSetWindowLocation。
// 键盘：合成激活 + make-key-window 记录让目标窗口成为进程内 key window，再 postToPid；
//       cmd+单字符 的菜单快捷键改为按 AX 菜单项 AXPress（AppKit 只给活跃应用分发菜单快捷键）。
// 做不到的一律 BACKGROUND_UNAVAILABLE（1.0.6 起没有前台回退）：窗口服务器级拖拽（拖窗口、
// Finder 拖放、拖选文本）、只认 HID 的游戏 / 画布、被隐藏（cmd+H）或最小化的应用、菜单栏 / 程序坞等
// 系统界面、媒体键。在别的桌面空间（Space / 全屏应用 / 台前调度侧栏）的窗口可以后台投递（§42）。
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// mode 参数：只接受 "auto" / "background"（等价，都是后台）；"foreground" 已不支持。
enum InputMode {
  static func validate(_ a: JSON) throws {
    let raw = Args.nonEmpty(a, "mode")
    switch SilentLogic.modeError(raw) {
    case nil: return
    case "BACKGROUND_UNAVAILABLE"?:
      throw Bg.unavailable("mode:\"foreground\" is no longer supported")
    default:
      throw PcError("BAD_ARGS", "mode must be auto or background (both mean background input), got '\(raw ?? "")'")
    }
  }
}

/// pc-host 的祖先进程（worker → StablEdge 主程序 …），B8 用来认出「StablEdge 自身」的窗口；
/// 另外按 bundle id 认（SilentLogic.isHostBundle，覆盖正式版 / 内部版 / 开发版）。
enum HostProc {
  static func parent(of pid: pid_t) -> pid_t? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
    let p = info.kp_eproc.e_ppid
    return p > 1 ? p : nil
  }

  /// 启动时算一次：父进程链（不含 launchd，最多 16 层）。
  static let ancestors: Set<Int32> = {
    var out = Set<Int32>()
    var cur: pid_t? = getppid()
    while let p = cur, p > 1, out.count < 16, !out.contains(p) {
      out.insert(p)
      cur = parent(of: p)
    }
    return out
  }()
}

struct BgTarget {
  let pid: pid_t
  let window: CGWindowID
  let box: CGRect
  let app: String
  /// 窗口在当前桌面空间可见；不可见时不显示软件光标（画在当前桌面上会误导用户）。
  var onscreen = true

  var json: JSON {
    var d: JSON = ["handle": Int(window), "app": app, "pid": Int(pid)]
    if !onscreen { d["on_current_space"] = false }
    return d
  }
}

enum Bg {
  /// 实验开关：CGEventSetWindowLocation 写屏幕点（默认，cua-driver）还是窗口内坐标（iFurySt 逆向）。
  static let windowLocal = ProcessInfo.processInfo.environment["PC_BG_WINDOW_LOCAL"] == "1"

  /// 后台做不到：本插件不会改走前台（不动真实鼠标键盘、不激活应用、不切桌面），只能请用户自己做。
  static func unavailable(_ why: String) -> PcError {
    PcError("BACKGROUND_UNAVAILABLE",
            "\(why). This plugin only works in the background: it never moves the user's real mouse / keyboard, "
              + "never brings an app or window to the front and never switches desktops. Try an accessibility route "
              + "(element / ref, pc.ui_action) if there is one; otherwise tell the user this step needs them to do it "
              + "themselves. Do not work around it with shell, AppleScript or open -a",
            data: ["reason": why, "user_action_required": true])
  }

  // MARK: 目标窗口

  /// 最小化 / 隐藏的窗口做不到后台输入；在别的桌面空间的窗口照常后台投递。
  static func target(_ w: WinInfo) throws -> BgTarget {
    if let why = WinLogic.inputUnavailable(w.state) {
      throw unavailable(why == "minimized" ? "window \(w.id) is minimized" : "app '\(w.app)' is hidden (cmd+H)")
    }
    Fg.touch(w.pid)
    return BgTarget(pid: w.pid, window: w.id, box: w.box, app: w.app, onscreen: w.state == .onscreen)
  }

  /// 屏幕点下面最上层的窗口；最上层是菜单栏 / 程序坞 / 悬浮层等系统界面或没有窗口时报 BACKGROUND_UNAVAILABLE。
  /// 没给显式目标时（B8），点下面是 StablEdge 自身或用户当前的前台应用 → TARGET_IS_HOST，要求带 handle / app。
  static func target(at p: CGPoint) throws -> BgTarget {
    for w in Wins.onscreen() where w.alpha > 0.05 && w.bounds.contains(p) {
      guard w.layer == 0 else {
        throw unavailable("the top-most thing at (\(num(p.x)), \(num(p.y))) is system UI (menu bar, Dock, a system overlay)")
      }
      let app = Wins.appRef(w.pid)
      if let why = SilentLogic.coordinateHit(hitPid: w.pid, hitBundle: app?.bundle, hostPids: HostProc.ancestors,
                                             frontPid: Wins.frontmostPid()) {
        let who = why == "host_app" ? "StablEdge itself (the app running this agent)" : "the user's foreground app '\(app?.name ?? w.owner)'"
        throw PcError("TARGET_IS_HOST",
                      "(\(num(p.x)), \(num(p.y))) lands on \(who), window \(w.id), and no target window was given. "
                        + "Coordinates alone must not act on the screen the user is working in: pass handle (from pc.windows / "
                        + "the screenshot's window.handle) or app to confirm the target, or address the control with element / ref",
                      data: ["reason": why, "handle": Int(w.id), "app": app?.name ?? w.owner, "pid": Int(w.pid)])
      }
      Fg.touch(w.pid)
      return BgTarget(pid: w.pid, window: w.id, box: w.bounds, app: app?.name ?? w.owner)
    }
    throw unavailable("no app window under (\(num(p.x)), \(num(p.y)))")
  }

  /// AX 元素所在窗口（任何桌面空间）；做不到后台时返回原因。
  static func target(element el: AXUIElement) -> (BgTarget?, String?) {
    guard let pid = AX.pid(el) else { return (nil, "the element's process is gone") }
    guard let win = AX.element(el, kAXWindowAttribute) ?? AX.element(el, kAXTopLevelUIElementAttribute),
          let wid = Wins.axWindowID(win) else {
      return (nil, "the element is not inside an app window (menu bar, Dock or another system surface)")
    }
    guard let cg = Wins.cgWindow(wid) else { return (nil, "the element's window \(wid) no longer exists") }
    let app = Wins.appRef(pid)
    if !cg.onscreen {
      if AX.bool(win, kAXMinimizedAttribute) == true { return (nil, "window \(wid) is minimized") }
      if app?.hidden == true { return (nil, "app '\(app?.name ?? "")' is hidden (cmd+H)") }
    }
    let frame = WinLogic.reconcileBox(cg: cg.bounds, ax: Wins.axFrame(win),
                                      displays: Displays.list().map(\.bounds))?.box ?? cg.bounds
    Fg.touch(pid)
    return (BgTarget(pid: pid, window: wid, box: frame, app: app?.name ?? cg.owner, onscreen: cg.onscreen), nil)
  }

  /// 元素寻址（ref / element / 选择器）的目标窗口；窗口不可用（最小化、隐藏、SkyLight 缺失）报 BACKGROUND_UNAVAILABLE。
  static func elementTarget(_ el: AXUIElement, mouse: Bool) throws -> BgTarget {
    if mouse && !Sky.mouseAvailable { throw unavailable("SkyLight background input is not available on this macOS") }
    let (t, w) = target(element: el)
    if let t = t { return t }
    throw unavailable(w ?? "the element's window cannot receive background input")
  }

  /// 文本控件全选：AXSelectedTextRange 优先（纯 AX），否则菜单「全选」，最后才 cmd+A 按键。
  static func selectAll(_ el: AXUIElement, _ t: BgTarget) throws {
    let len = (AX.str(AX.value(el, kAXValueAttribute)) ?? "").utf16.count
    var range = CFRange(location: 0, length: len)
    if AX.settable(el, kAXSelectedTextRangeAttribute), let v = AXValueCreate(.cfRange, &range),
       AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, v) == .success {
      return
    }
    if let (item, _) = menuItem(pid: t.pid, keys: ["cmd", "a"]), (try? UIAction.perform(item, "AXPress")) != nil {
      sleepMs(30)
      return
    }
    try Input.hotkey(["cmd", "a"])
    sleepMs(30)
  }

  /// 鼠标类操作的目标：handle / title / app 指定窗口（可以被遮挡），否则取点下面的窗口。
  static func mouseTarget(_ a: JSON, point: CGPoint?) throws -> BgTarget {
    guard Sky.mouseAvailable else { throw unavailable("SkyLight background input is not available on this macOS") }
    // 目标参数已经 TargetArgs.normalize：window 归到 handle / title
    if Args.has(a, "handle") || Args.has(a, "title") || Args.has(a, "app") {
      let t = try target(try Wins.find(a))
      if let p = point, !t.box.insetBy(dx: -1, dy: -1).contains(p) {
        throw PcError("BAD_ARGS", "point (\(num(p.x)), \(num(p.y))) is outside window \(t.window) \(boxArray(t.box))")
      }
      return t
    }
    guard let p = point else {
      throw PcError("BAD_ARGS", "needs x/y or a target window (handle / title / app); there is no click / scroll "
        + "at the user's real pointer position")
    }
    return try target(at: p)
  }

  /// 键盘类操作的目标：handle / title / app（没有「发给当前前台应用」）。
  static func keyboardTarget(_ a: JSON) throws -> BgTarget {
    guard Args.has(a, "handle") || Args.has(a, "title") || Args.has(a, "app") else {
      throw PcError("BAD_ARGS", "keyboard input needs a target: handle, title, app, element or ref "
        + "(keys are never sent to whatever app is in the foreground)")
    }
    return try target(try Wins.find(a))
  }

  // MARK: 鼠标

  private static func gestureId() -> Int64 { Int64(DispatchTime.now().uptimeNanoseconds & 0x7FFF_FFFF) }

  private static func stamp(_ e: CGEvent, _ t: BgTarget, at p: CGPoint, phase: Int64, clickState: Int64,
                            button: Int64, group: Int64) {
    e.flags = []
    Sky.setField(e, 0, phase)        // kCGMouseEventNumber：手势阶段
    Sky.setField(e, 1, clickState)   // kCGMouseEventClickState
    Sky.setField(e, 3, button)       // kCGMouseEventButtonNumber
    Sky.setField(e, 7, 3)            // kCGMouseEventSubtype（Codex 观察值）
    Sky.setField(e, 40, Int64(t.pid)) // Chromium 合成事件过滤：目标 pid
    let wid = Int64(t.window)
    Sky.setField(e, 51, wid)         // windowNumber
    Sky.setField(e, 91, wid)         // kCGMouseEventWindowUnderMousePointer
    Sky.setField(e, 92, wid)         // …ThatCanHandleThisEvent
    Sky.setField(e, 58, group)       // 同一手势的事件编号
    let loc = windowLocal ? CGPoint(x: p.x - t.box.minX, y: p.y - t.box.minY) : p
    Sky.setWindowLocation(e, loc)
  }

  private static func mouseEvent(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton) throws -> CGEvent {
    guard let e = CGEvent(mouseEventSource: Input.source, mouseType: type, mouseCursorPosition: p, mouseButton: b) else {
      throw PcError("INPUT_BLOCKED", "could not create the input event")
    }
    return e
  }

  private static func send(_ e: CGEvent, _ t: BgTarget) { Sky.post(e, to: t.pid) }

  /// 只发 mouseMoved（悬停效果），真实光标不动。
  static func hover(_ t: BgTarget, at p: CGPoint, cursor: Bool = true) throws {
    if cursor && t.onscreen { SoftCursor.move(to: p, above: t.window) }
    let e = try mouseEvent(.mouseMoved, p, .left)
    stamp(e, t, at: p, phase: 2, clickState: 0, button: 0, group: gestureId())
    send(e, t)
  }

  static func click(_ t: BgTarget, at p: CGPoint, button: Input.Button, count: Int, cursor: Bool = true) throws {
    let cursor = cursor && t.onscreen
    if cursor { SoftCursor.move(to: p, above: t.window) }
    Sky.activateWithoutRaise(pid: t.pid, window: t.window)
    sleepMs(50)
    let group = gestureId()
    let btn: Int64 = button == .left ? 0 : button == .right ? 1 : 2

    let mv = try mouseEvent(.mouseMoved, p, .left)
    stamp(mv, t, at: p, phase: 2, clickState: 0, button: 0, group: group)
    send(mv, t)
    sleepMs(15)

    if button == .left {
      let off = CGPoint(x: -1, y: -1)
      for down in [true, false] {
        let e = try mouseEvent(down ? .leftMouseDown : .leftMouseUp, off, .left)
        stamp(e, t, at: off, phase: down ? 1 : 2, clickState: 1, button: 0, group: group)
        send(e, t)
        sleepMs(down ? 1 : 100)
      }
    }

    let n = max(1, min(count, 3))
    for i in 1...n {
      let d = try mouseEvent(button.type(down: true), p, button.cg)
      stamp(d, t, at: p, phase: 3, clickState: Int64(i), button: btn, group: group)
      send(d, t)
      if i == 1 && cursor { SoftCursor.pulse() }
      // NSButton 的 mouseDown 进入跟踪循环等 mouseUp，间隔太短会丢点击
      sleepMs(30)
      let u = try mouseEvent(button.type(down: false), p, button.cg)
      stamp(u, t, at: p, phase: 3, clickState: Int64(i), button: btn, group: group)
      send(u, t)
      if i < n { sleepMs(80) }
    }
  }

  /// amount > 0 向上（横向时向右），1 格 ≈ 3 行。
  static func scroll(_ t: BgTarget, at p: CGPoint, amount: Int, horizontal: Bool, cursor: Bool = true) throws {
    try hover(t, at: p, cursor: cursor)
    sleepMs(12)
    let ticks = max(1, min(abs(amount), 50))
    let dir: Int32 = amount >= 0 ? 1 : -1
    for _ in 0..<ticks {
      let lines = 3 * dir
      let e = horizontal
        ? CGEvent(scrollWheelEvent2Source: Input.source, units: .line, wheelCount: 2, wheel1: 0, wheel2: -lines, wheel3: 0)
        : CGEvent(scrollWheelEvent2Source: Input.source, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0)
      guard let ev = e else { throw PcError("INPUT_BLOCKED", "could not create the scroll event") }
      ev.location = p
      ev.flags = []
      let wid = Int64(t.window)
      Sky.setField(ev, 40, Int64(t.pid))
      Sky.setField(ev, 51, wid)
      Sky.setField(ev, 91, wid)
      Sky.setField(ev, 92, wid)
      Sky.setWindowLocation(ev, windowLocal ? CGPoint(x: p.x - t.box.minX, y: p.y - t.box.minY) : p)
      send(ev, t)
      sleepMs(30)
    }
  }

  /// 进程内拖拽（画布、滑块、列表内拖动）。窗口服务器级拖拽会话（拖窗口、Finder 拖放、拖选文本）做不到。
  static func drag(_ t: BgTarget, from p1: CGPoint, to p2: CGPoint, button: Input.Button, durationMs: Int) throws {
    if t.onscreen { SoftCursor.move(to: p1, above: t.window) }
    Sky.activateWithoutRaise(pid: t.pid, window: t.window)
    sleepMs(50)
    let group = gestureId()
    let btn: Int64 = button == .left ? 0 : button == .right ? 1 : 2
    let mv = try mouseEvent(.mouseMoved, p1, .left)
    stamp(mv, t, at: p1, phase: 2, clickState: 0, button: 0, group: group)
    send(mv, t)
    sleepMs(15)
    let d = try mouseEvent(button.type(down: true), p1, button.cg)
    stamp(d, t, at: p1, phase: 3, clickState: 1, button: btn, group: group)
    send(d, t)
    sleepMs(40)
    let steps = max(2, durationMs / 16)
    for s in 1...steps {
      let k = Double(s) / Double(steps)
      let p = CGPoint(x: p1.x + (p2.x - p1.x) * k, y: p1.y + (p2.y - p1.y) * k)
      let e = try mouseEvent(button.dragType, p, button.cg)
      stamp(e, t, at: p, phase: 3, clickState: 1, button: btn, group: group)
      send(e, t)
      sleepMs(16)
    }
    if t.onscreen { SoftCursor.move(to: p2, above: t.window) }
    let u = try mouseEvent(button.type(down: false), p2, button.cg)
    stamp(u, t, at: p2, phase: 3, clickState: 1, button: btn, group: group)
    send(u, t)
  }

  // MARK: 键盘

  private static var primed: (pid: pid_t, window: CGWindowID, at: Date)?

  /// 让目标窗口成为进程内 key window；隐藏的应用不接受 key-window 记录。
  static func primeKeyboard(_ t: BgTarget, force: Bool = false) throws {
    if Wins.appRef(t.pid)?.hidden == true { throw unavailable("app '\(t.app)' is hidden (cmd+H)") }
    Fg.touch(t.pid)
    if !force, let p = primed, p.pid == t.pid, p.window == t.window, Date().timeIntervalSince(p.at) < 3 {
      primed = (t.pid, t.window, Date())
      return
    }
    guard Sky.focusAvailable, Sky.makeKeyWindow(pid: t.pid, window: t.window) else {
      // 普通 AppKit 应用不当 key 也接受 postToPid 键盘事件；Chromium / Electron 可能收不到
      primed = nil
      return
    }
    // Chromium 约 200ms 后 document.hasFocus() 才变 true；AppKit 的 AXFocusedWindow 更快
    let app = AXUIElementCreateApplication(t.pid)
    let deadline = Date().addingTimeInterval(0.35)
    sleepMs(60)
    while Date() < deadline {
      if let fw = AX.element(app, kAXFocusedWindowAttribute), Wins.axWindowID(fw) == t.window { break }
      sleepMs(30)
    }
    sleepMs(120)
    primed = (t.pid, t.window, Date())
  }

  static func withKeyboard<T>(_ t: BgTarget, _ f: () throws -> T) throws -> T {
    try primeKeyboard(t)
    return try Input.toPid(t.pid, f)
  }

  // MARK: 菜单快捷键

  /// AXMenuItemCmdModifiers 位：1 = shift，2 = option，4 = control，8 = 不含 command。
  static func menuModifiers(_ keys: [String]) -> (mask: Int, key: String)? {
    var mask = 0, cmd = false
    var rest: [String] = []
    for k in keys.map({ $0.lowercased() }) {
      switch k {
      case "cmd", "command", "meta", "super", "win", "rcmd": cmd = true
      case "shift", "rshift": mask |= 1
      case "alt", "option", "opt", "ralt", "roption": mask |= 2
      case "ctrl", "control", "rctrl": mask |= 4
      default: rest.append(k)
      }
    }
    guard cmd, rest.count == 1, rest[0].count == 1 else { return nil }
    return (mask, rest[0])
  }

  /// cmd+单字符：在应用菜单栏里找快捷键匹配且可用的菜单项。
  static func menuItem(pid: pid_t, keys: [String]) -> (AXUIElement, String)? {
    guard let (mask, key) = menuModifiers(keys) else { return nil }
    let app = AXUIElementCreateApplication(pid)
    guard let bar = AX.element(app, kAXMenuBarAttribute) else { return nil }
    let want = key.uppercased()
    var stack: [(AXUIElement, Int)] = AX.elements(bar, kAXChildrenAttribute).map { ($0, 0) }
    var visited = 0
    while let (el, depth) = stack.popLast(), visited < 4000 {
      visited += 1
      if let ch = AX.string(el, kAXMenuItemCmdCharAttribute), ch.uppercased() == want,
         (AX.value(el, kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.intValue ?? 0 == mask,
         AX.bool(el, kAXEnabledAttribute) ?? true {
        return (el, AX.string(el, kAXTitleAttribute) ?? want)
      }
      if depth < 5 { stack.append(contentsOf: AX.elements(el, kAXChildrenAttribute).map { ($0, depth + 1) }) }
    }
    return nil
  }
}
