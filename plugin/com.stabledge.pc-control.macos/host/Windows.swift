// 窗口：CGWindowList（.optionAll，前到后、layer 0，含其它桌面空间）+ AX 映射（标题、最小化、框校正）；
// handle = CGWindowID。保护清单 §42：不再只枚举「屏幕上可见」的窗口，否则别的 Space / 全屏应用 /
// 台前调度侧栏里的窗口全部 WINDOW_NOT_FOUND，Agent 只能用 pc.focus / open -a 切屏补救。
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct CGWin {
  let id: CGWindowID
  let pid: pid_t
  let owner: String
  let name: String
  let bounds: CGRect
  let layer: Int
  let alpha: Double
  /// kCGWindowIsOnscreen：在当前桌面空间可见。
  let onscreen: Bool
}

struct WinInfo {
  var id: CGWindowID
  var pid: pid_t
  var app: String
  var bundle: String?
  var title: String
  var box: CGRect
  var onscreen: Bool
  var minimized: Bool
  var hidden: Bool
  var foreground: Bool
  /// box 的来源：cg = kCGWindowBounds，ax = AXPosition/AXSize（两者差 > 2 点时以 AX 为准）。
  var boxSource = "cg"
  /// 两者不一致时另一个来源的框（排查用）。
  var boxAlt: CGRect?
  /// 找到了对应的 AX 窗口（B1）。false 时窗口照样列出、能截图 / 后台投递，但按窗口取控件树可能拿不到
  /// （macOS 12 的 AXWindows 常常不含别的 Space 的窗口），改用 pc.app_state {app}。
  var axMapped = false

  var state: WinState { WinLogic.state(onscreen: onscreen, minimized: minimized, appHidden: hidden) }

  var json: JSON {
    var d: JSON = [
      "handle": Int(id), "title": title, "app": app, "pid": Int(pid), "box": boxArray(box),
      "minimized": minimized, "state": state.rawValue, "on_current_space": state == .onscreen,
      "box_source": boxSource, "ax_mapped": axMapped,
    ]
    if let b = bundle { d["bundle_id"] = b }
    if hidden { d["hidden"] = true }
    if let alt = boxAlt { d[boxSource == "ax" ? "box_cg" : "box_ax"] = boxArray(alt) }
    if foreground { d["foreground"] = true }
    return d
  }
}

struct AppRef {
  let pid: pid_t
  let name: String
  let bundle: String?
  let hidden: Bool
  let regular: Bool

  var json: JSON {
    var d: JSON = ["name": name, "pid": Int(pid)]
    if let b = bundle { d["bundle_id"] = b }
    return d
  }
}

enum Wins {
  // MARK: CGWindowList

  /// 当前桌面空间屏幕上的全部窗口（含菜单栏 / 程序坞等系统层），前到后。只用于遮挡 / 命中判断。
  static func onscreen() -> [CGWin] {
    copy([.optionOnScreenOnly, .excludeDesktopElements])
  }

  /// 全部窗口（含其它桌面空间、最小化、隐藏应用的窗口），前到后。
  static func all() -> [CGWin] {
    copy([.optionAll, .excludeDesktopElements])
  }

  private static func copy(_ opts: CGWindowListOption) -> [CGWin] {
    guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return [] }
    // 本进程的软件光标浮层不算窗口（不参与遮挡、点击目标判断）
    let me = getpid()
    return list.compactMap(parse).filter { $0.pid != me }
  }

  /// 任意桌面空间里的某个窗口。
  static func cgWindow(_ id: CGWindowID) -> CGWin? {
    guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]] else { return nil }
    return list.compactMap(parse).first { $0.id == id }
  }

  static func parse(_ d: [String: Any]) -> CGWin? {
    guard let id = (d[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
          let pid = (d[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
          let bd = d[kCGWindowBounds as String] as? NSDictionary,
          let b = CGRect(dictionaryRepresentation: bd as CFDictionary)
    else { return nil }
    return CGWin(id: id, pid: pid,
                 owner: d[kCGWindowOwnerName as String] as? String ?? "",
                 name: d[kCGWindowName as String] as? String ?? "",
                 bounds: b,
                 layer: (d[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
                 alpha: (d[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1,
                 onscreen: (d[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false)
  }

  static func isAppWindow(_ w: CGWin) -> Bool {
    w.layer == 0 && w.alpha > 0.05 && w.bounds.width > 1 && w.bounds.height > 1
  }

  /// 计入遮挡的系统层：程序坞与菜单栏（排除几乎透明的悬浮层）。
  static func isSystemOccluder(_ w: CGWin) -> Bool {
    guard w.alpha > 0.05, w.bounds.width > 1, w.bounds.height > 1 else { return false }
    if w.owner == "Dock" && w.layer == Int(CGWindowLevelForKey(.dockWindow)) { return true }
    if w.layer == Int(CGWindowLevelForKey(.mainMenuWindow)) && w.bounds.height <= 60 { return true }
    return false
  }

  // MARK: 应用

  static func runningApps() -> [pid_t: AppRef] {
    onMain {
      var m: [pid_t: AppRef] = [:]
      for a in NSWorkspace.shared.runningApplications {
        m[a.processIdentifier] = AppRef(pid: a.processIdentifier, name: a.localizedName ?? "",
                                        bundle: a.bundleIdentifier, hidden: a.isHidden,
                                        regular: a.activationPolicy == .regular)
      }
      return m
    }
  }

  /// 前台应用：AX 焦点应用是实时的；NSWorkspace 依赖通知更新，激活后短时间内可能还是旧值。
  static func frontmostPid() -> pid_t? {
    if AXIsProcessTrusted(), let fa = AX.element(AX.systemWide, kAXFocusedApplicationAttribute), let p = AX.pid(fa) {
      return p
    }
    return onMain { NSWorkspace.shared.frontmostApplication?.processIdentifier }
  }

  static func appRef(_ pid: pid_t) -> AppRef? {
    onMain {
      guard let a = NSRunningApplication(processIdentifier: pid) else { return nil }
      return AppRef(pid: pid, name: a.localizedName ?? "", bundle: a.bundleIdentifier, hidden: a.isHidden,
                    regular: a.activationPolicy == .regular)
    }
  }

  /// 应用：pid（数字）/ 名称 / bundle id，先精确后包含。
  static func resolveApp(_ v: Any?) throws -> AppRef {
    let apps = runningApps().values.sorted { ($0.regular ? 0 : 1, $0.pid) < ($1.regular ? 0 : 1, $1.pid) }
    if let n = v as? NSNumber, !isBoolNumber(n) {
      if let a = apps.first(where: { $0.pid == n.int32Value }) { return a }
      throw PcError("WINDOW_NOT_FOUND", "no app with pid \(n)")
    }
    guard let s = (v as? String)?.trimmingCharacters(in: .whitespaces).lowercased(), !s.isEmpty else {
      throw PcError("BAD_ARGS", "app must be a name, bundle id or pid")
    }
    if let pid = Int32(s), let a = apps.first(where: { $0.pid == pid }) { return a }
    if let a = apps.first(where: { $0.name.lowercased() == s || $0.bundle?.lowercased() == s }) { return a }
    if let a = apps.first(where: { $0.name.lowercased().contains(s) || ($0.bundle?.lowercased().contains(s) ?? false) }) {
      return a
    }
    throw PcError("WINDOW_NOT_FOUND", "no running app matches '\(s)'")
  }

  // MARK: AX 窗口

  /// AX 窗口 → 窗口号：`_AXUIElementGetWindow`（dlsym）优先，缺失时同进程按标题 + 框匹配。
  static func axWindowID(_ el: AXUIElement) -> CGWindowID? {
    if let id = Sky.axWindowID(el) { return id }
    guard let pid = AX.pid(el) else { return nil }
    let cg = all().filter { $0.pid == pid && $0.layer == 0 }.map { (id: $0.id, title: $0.name, frame: $0.bounds) }
    return WinLogic.matchAX(cg: cg, ax: [(title: AX.string(el, kAXTitleAttribute) ?? "", frame: axFrame(el))])[0]
  }

  static func axWindows(_ pid: pid_t, timeout: Float = 1.0) -> [AXUIElement] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, timeout)
    return AX.elements(app, kAXWindowsAttribute)
  }

  /// AXWindows 之外的窗口（B1/B3）：macOS 12 上 AXWindows 常常只有当前 Space 的窗口（加最小化的），
  /// 别的 Space 的窗口要从应用的 AXFocusedWindow / AXMainWindow / AXChildren（role = AXWindow）里补。
  static func axExtraWindows(_ pid: pid_t, known: [AXUIElement], timeout: Float = 1.0) -> [AXUIElement] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, timeout)
    var out: [AXUIElement] = []
    func add(_ e: AXUIElement?) {
      guard let e = e, !known.contains(where: { CFEqual($0, e) }), !out.contains(where: { CFEqual($0, e) }) else { return }
      out.append(e)
    }
    add(AX.element(app, kAXFocusedWindowAttribute))
    add(AX.element(app, kAXMainWindowAttribute))
    for c in AX.elements(app, kAXChildrenAttribute) where AX.string(c, kAXRoleAttribute) == kAXWindowRole { add(c) }
    return out
  }

  /// 窗口号 → AX 窗口，pc.windows / screenshot / app_state / ui_tree / window_state 共用（B1/B3）：
  /// 候选 = AXWindows + 补充窗口；先 `_AXUIElementGetWindow`，再 WinLogic.matchAX（标题前缀 + 框 ±2 / 尺寸 / 唯一标题），
  /// 最后在候选里按标题相容（相同优先、互为前缀其次，唯一时）找。
  static func axWindow(pid: pid_t, id: CGWindowID, title: String? = nil) -> AXUIElement? {
    let base = axWindows(pid)
    if Sky.axWindowIDAvailable, let w = base.first(where: { Sky.axWindowID($0) == id }) { return w }
    let wins = base + axExtraWindows(pid, known: base)
    if Sky.axWindowIDAvailable, let w = wins.first(where: { Sky.axWindowID($0) == id }) { return w }
    // 回退：按标题 + 框把 AX 窗口对到窗口号（已被 _AXUIElementGetWindow 认领给别的窗口号的不参与）
    let free = wins.filter { w in Sky.axWindowID(w).map { $0 == id } ?? true }
    let cg = all().filter { $0.pid == pid && $0.layer == 0 }.map { (id: $0.id, title: $0.name, frame: $0.bounds) }
    let ax = free.map { (title: AX.string($0, kAXTitleAttribute) ?? "", frame: axFrame($0)) }
    if let i = WinLogic.matchAX(cg: cg, ax: ax).first(where: { $0.value == id })?.key { return free[i] }
    if let t = title, !t.isEmpty {
      for want in [2, 1] {
        let hits = free.filter { WinLogic.titleRelation(t, AX.string($0, kAXTitleAttribute) ?? "") == want }
        if hits.count == 1 { return hits[0] }
        if hits.count > 1 { return nil }
      }
    }
    return nil
  }

  /// 同 axWindow，拿不到时给明确的错误码：最小化 → WINDOW_MINIMIZED；窗口在（CG 里存在）但应用没通过辅助功能
  /// 暴露它 → AX_WINDOW_UNAVAILABLE（不再报 WINDOW_NOT_FOUND，B3）。
  static func requireAXWindow(_ w: WinInfo) throws -> AXUIElement {
    if let el = axWindow(pid: w.pid, id: w.id, title: w.title) { return el }
    if w.minimized { throw PcError("WINDOW_MINIMIZED", "window \(w.id) is minimized; pc.window_state {state: restore} first") }
    throw PcError("AX_WINDOW_UNAVAILABLE",
                  "window \(w.id) ('\(w.title)', \(w.state.rawValue)) exists but '\(w.app)' does not expose it through "
                    + "Accessibility right now (macOS lists only some windows of other desktop Spaces). pc.screenshot "
                    + "{handle: \(w.id)} and background input with handle still work; for the control tree try "
                    + "pc.app_state {app: \"\(w.bundle ?? w.app)\"} (the app's focused / main window)",
                  data: ["handle": Int(w.id), "pid": Int(w.pid), "app": w.app, "state": w.state.rawValue])
  }

  static func axFrame(_ el: AXUIElement) -> CGRect? {
    guard let p = AX.point(el, kAXPositionAttribute), let s = AX.size(el, kAXSizeAttribute) else { return nil }
    return CGRect(origin: p, size: s)
  }

  // MARK: 列表

  /// 应用窗口：以 CGWindowList .optionAll 为主（layer 0、不透明度 > 0、≥ 50×50 点），AX 只用来补标题 / 最小化 / 框校正；
  /// 不在当前 Space 的窗口映射不到 AX 时不丢（普通应用、有标题即保留，ax_mapped:false，B1）。
  /// 再补 AX 才看得到的最小化 / 隐藏窗口。排序：当前 Space（z 序）→ 其它 Space → 最小化 → 隐藏。
  static func list(onscreenOnly: Bool = false) -> [WinInfo] {
    let apps = runningApps()
    let front = frontmostPid()
    let displays = Displays.list().map(\.bounds)
    let cgAll = all()
    let cg = cgAll.filter { WinLogic.isCandidate(layer: $0.layer, alpha: $0.alpha, bounds: $0.bounds) }
    struct AXW { let title: String; let minimized: Bool; let frame: CGRect? }
    var ax: [CGWindowID: (pid_t, AXW)] = [:]
    var focusedId: CGWindowID?
    let trusted = AXIsProcessTrusted()
    if trusted {
      // 普通应用 + 当前 Space 上有窗口的进程
      var pids = Set(apps.values.filter(\.regular).map(\.pid))
      for w in cg where w.onscreen { pids.insert(w.pid) }
      for pid in pids {
        let base = axWindows(pid, timeout: 0.5)
        mapAX(pid: pid, els: base, cgAll: cgAll, into: &ax) { AXW(title: $0, minimized: $1, frame: $2) }
        // 还有不在当前 Space 的候选窗口没对上：AXWindows 里没有它（macOS 12），从焦点 / 主窗口 / 子元素里补
        if cg.contains(where: { $0.pid == pid && !$0.onscreen && ax[$0.id] == nil }) {
          let extra = axExtraWindows(pid, known: base, timeout: 0.5)
          if !extra.isEmpty { mapAX(pid: pid, els: extra, cgAll: cgAll, into: &ax) { AXW(title: $0, minimized: $1, frame: $2) } }
        }
      }
      if let f = front {
        let app = AXUIElementCreateApplication(f)
        if let fw = AX.element(app, kAXFocusedWindowAttribute) { focusedId = axWindowID(fw) }
      }
    }
    var out: [WinInfo] = []
    var seen = Set<CGWindowID>()
    for w in cg {
      let axw = ax[w.id]?.1
      let a = apps[w.pid]
      let title = !w.name.isEmpty ? w.name : (axw?.title ?? "")
      // 不在当前 Space：有 AX 对应，或普通应用且有标题（过滤离屏缓冲、无标题条等噪声）
      let mapped = axw != nil
      guard WinLogic.keepCandidate(onscreen: w.onscreen, axMapped: mapped, regularApp: a?.regular == true, title: title,
                                   onAnySpace: w.onscreen || mapped ? nil : Sky.onAnySpace(w.id))
      else { continue }
      var info = WinInfo(id: w.id, pid: w.pid, app: a?.name ?? w.owner, bundle: a?.bundle,
                         title: title, box: w.bounds,
                         onscreen: w.onscreen, minimized: !w.onscreen && (axw?.minimized ?? false),
                         hidden: !w.onscreen && (a?.hidden ?? false), foreground: false)
      info.axMapped = axw != nil
      applyBox(&info, cg: w.bounds, ax: axw?.frame, displays: displays)
      out.append(info)
      seen.insert(w.id)
    }
    for (id, (pid, w)) in ax.sorted(by: { $0.key < $1.key }) where !seen.contains(id) {
      let a = apps[pid]
      let hidden = a?.hidden ?? false
      guard w.minimized || hidden, let f = w.frame, f.width >= WinLogic.minSide, f.height >= WinLogic.minSide else { continue }
      out.append(WinInfo(id: id, pid: pid, app: a?.name ?? "", bundle: a?.bundle, title: w.title, box: f,
                         onscreen: false, minimized: w.minimized, hidden: hidden, foreground: false, boxSource: "ax",
                         axMapped: true))
    }
    // 前台窗口：前台应用的 AX 焦点窗口，退而取它最上层的可见窗口
    let fgId = focusedId ?? out.first(where: { $0.pid == front && $0.onscreen })?.id
    for i in out.indices where out[i].id == fgId { out[i].foreground = true }
    out = WinLogic.ordered(out, state: \.state)
    return onscreenOnly ? out.filter { $0.state == .onscreen } : out
  }

  /// 把一批 AX 窗口对到窗口号：`_AXUIElementGetWindow` 优先，其余的同进程按 WinLogic.matchAX 回退。
  private static func mapAX<T>(pid: pid_t, els: [AXUIElement], cgAll: [CGWin], into ax: inout [CGWindowID: (pid_t, T)],
                               make: (String, Bool, CGRect?) -> T) {
    var unmapped: [(title: String, frame: CGRect?, info: T)] = []
    for el in els {
      let title = AX.string(el, kAXTitleAttribute) ?? "", frame = axFrame(el)
      let info = make(title, AX.bool(el, kAXMinimizedAttribute) ?? false, frame)
      if let id = Sky.axWindowID(el) { ax[id] = (pid, info) } else { unmapped.append((title, frame, info)) }
    }
    guard !unmapped.isEmpty else { return }
    let cands = cgAll.filter { $0.pid == pid && $0.layer == 0 && ax[$0.id] == nil }
      .map { (id: $0.id, title: $0.name, frame: $0.bounds) }
    let m = WinLogic.matchAX(cg: cands, ax: unmapped.map { (title: $0.title, frame: $0.frame) })
    for (i, id) in m { ax[id] = (pid, unmapped[i].info) }
  }

  private static func applyBox(_ info: inout WinInfo, cg: CGRect, ax: CGRect?, displays: [CGRect]) {
    guard let r = WinLogic.reconcileBox(cg: cg, ax: ax, displays: displays) else { return }
    info.box = r.box
    info.boxSource = r.source
    if r.mismatch { info.boxAlt = r.source == "ax" ? cg : ax }
  }

  /// 列表过滤掉的窗口（< 50 点、没有 AX 对应）按 handle 直接取：任何 Space 里 layer 0 的窗口。
  static func fromCG(_ id: CGWindowID) -> WinInfo? {
    guard let c = cgWindow(id), c.layer == 0 else { return nil }
    let a = appRef(c.pid)
    var axFrameV: CGRect?
    var minimized = false
    var title = c.name
    var mapped = false
    if AXIsProcessTrusted(), let el = axWindow(pid: c.pid, id: id, title: c.name) {
      mapped = true
      axFrameV = axFrame(el)
      minimized = !c.onscreen && (AX.bool(el, kAXMinimizedAttribute) ?? false)
      if title.isEmpty { title = AX.string(el, kAXTitleAttribute) ?? "" }
    }
    var info = WinInfo(id: id, pid: c.pid, app: a?.name ?? c.owner, bundle: a?.bundle, title: title, box: c.bounds,
                       onscreen: c.onscreen, minimized: minimized, hidden: !c.onscreen && (a?.hidden ?? false),
                       foreground: false)
    info.axMapped = mapped
    applyBox(&info, cg: c.bounds, ax: axFrameV, displays: Displays.list().map(\.bounds))
    return info
  }

  /// handle（数字）优先；否则标题包含匹配，再按应用名匹配。窗口在别的桌面空间也能找到（state = other_space）。
  static func find(_ a: JSON, titleKey: String = "title") throws -> WinInfo {
    let all = list()
    if let h = Args.int(a, "handle") {
      if let w = all.first(where: { Int($0.id) == h }) { return w }
      if h > 0, h <= Int(UInt32.max), let w = fromCG(CGWindowID(h)) { return w }
      throw PcError("WINDOW_NOT_FOUND", "handle \(h) does not exist (window closed?); list windows again with pc.windows")
    }
    if let appArg = a["app"], !(appArg is NSNull), Args.string(a, titleKey) == nil {
      let app = try resolveApp(appArg)
      let mine = all.filter { $0.pid == app.pid }
      if let w = mine.first(where: \.foreground) { return w }
      // 后台应用：取它自己的 AX 焦点 / 主窗口；自动更正气泡、补全弹层等无标题小窗不算
      if AXIsProcessTrusted() {
        let el = AXUIElementCreateApplication(app.pid)
        AXUIElementSetMessagingTimeout(el, 0.5)
        for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
          if let fw = AX.element(el, attr), let id = axWindowID(fw), let w = mine.first(where: { $0.id == id }) {
            return w
          }
        }
      }
      // 最好的状态（当前 Space > 其它 Space > 最小化 > 隐藏）里面积最大的
      let area: (WinInfo) -> CGFloat = { $0.box.width * $0.box.height }
      if let best = mine.map({ WinLogic.rank($0.state) }).min(),
         let w = mine.filter({ WinLogic.rank($0.state) == best }).max(by: { area($0) < area($1) }) {
        return w
      }
      throw PcError("WINDOW_NOT_FOUND", "app '\(app.name)' is running but has no windows; to open one without "
        + "taking the foreground use pc.launch {app, file?}")
    }
    guard let kw = Args.nonEmpty(a, titleKey)?.lowercased() else {
      throw PcError("BAD_ARGS", "title or handle is required")
    }
    if let w = all.first(where: { $0.title.lowercased().contains(kw) }) { return w }
    if let w = all.first(where: { $0.app.lowercased().contains(kw) }) { return w }
    throw PcError("WINDOW_NOT_FOUND", "no window matches '\(kw)' in any desktop Space; if the app is not running, "
      + "start it with pc.launch")
  }

  static func byId(_ id: CGWindowID) -> WinInfo? { list().first { $0.id == id } ?? fromCG(id) }

  // MARK: 状态

  // 1.0.6 起没有「激活窗口」：pc.focus 只读（main.swift），宿主不再做 AXRaise / AXMain / AXFrontmost /
  // NSRunningApplication.activate / unhide。window_state 只写窗口自己的 AX 属性（最小化 / 位置 / 尺寸），
  // 应用因此自己跳到前台时由前台守卫还给用户并报 disturbed。

  private static var savedFrames: [CGWindowID: CGRect] = [:]

  static func setState(_ w: WinInfo, _ state: String) throws -> JSON {
    try Guard.requireAX()
    guard ["minimize", "maximize", "restore"].contains(state) else {
      throw PcError("BAD_ARGS", "state must be minimize/maximize/restore")
    }
    if state != "minimize", running(w.pid)?.isHidden == true {
      throw Bg.unavailable("app '\(w.app)' is hidden (cmd+H); unhiding it would bring it back onto the user's screen")
    }
    let el = try requireAXWindow(w)
    switch state {
    case "minimize":
      try AX.set(el, kAXMinimizedAttribute, kCFBooleanTrue)
    case "restore":
      // 纯 AX 取消最小化（不调 activate）
      if AX.bool(el, kAXMinimizedAttribute) == true { try AX.set(el, kAXMinimizedAttribute, kCFBooleanFalse) }
      if let f = savedFrames.removeValue(forKey: w.id) { setFrame(el, f) }
    case "maximize":
      if AX.bool(el, kAXMinimizedAttribute) == true {
        try AX.set(el, kAXMinimizedAttribute, kCFBooleanFalse)
        sleepMs(300)
      }
      let cur = axFrame(el) ?? w.box
      guard let vf = Displays.visibleFrame(containing: CGPoint(x: cur.midX, y: cur.midY)) else {
        throw PcError("NOT_SUPPORTED", "no screen found for the window")
      }
      if savedFrames[w.id] == nil { savedFrames[w.id] = cur }
      setFrame(el, vf)
    default:
      throw PcError("BAD_ARGS", "state must be minimize/maximize/restore")
    }
    sleepMs(150)
    var r: JSON = ["window": w.title, "handle": Int(w.id), "state": state]
    if let f = axFrame(el) { r["box"] = boxArray(f) }
    return r
  }

  private static func running(_ pid: pid_t) -> NSRunningApplication? {
    onMain { NSRunningApplication(processIdentifier: pid) }
  }

  private static func setFrame(_ el: AXUIElement, _ f: CGRect) {
    var p = f.origin, s = f.size
    if let pv = AXValueCreate(.cgPoint, &p) { AXUIElementSetAttributeValue(el, kAXPositionAttribute as CFString, pv) }
    if let sv = AXValueCreate(.cgSize, &s) { AXUIElementSetAttributeValue(el, kAXSizeAttribute as CFString, sv) }
    if let pv = AXValueCreate(.cgPoint, &p) { AXUIElementSetAttributeValue(el, kAXPositionAttribute as CFString, pv) }
  }
}
