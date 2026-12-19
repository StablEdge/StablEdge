// pc.app_state（Codex get_app_state 的移植）：截图 + 编号文本控件树；同窗口再次调用只回增量。
// 编号按窗口会话稳定（CFEqual / CFHash 识别同一元素），供 click/type/scroll/ui_action 的 element 寻址。
import ApplicationServices
import CoreGraphics
import Foundation

final class Session {
  let key: String
  let pid: pid_t
  let windowId: CGWindowID?
  var ids: [AXKey: Int] = [:]
  var elems: [Int: AXUIElement] = [:]
  var next = 0
  var initial: [TreeLine]?
  var last: [TreeLine]?
  var used = Date()

  init(key: String, pid: pid_t, windowId: CGWindowID?) {
    self.key = key
    self.pid = pid
    self.windowId = windowId
  }

  func number(_ el: AXUIElement) -> Int {
    let k = AXKey(el: el)
    if let n = ids[k] { elems[n] = el; return n }
    let n = next
    next += 1
    ids[k] = n
    elems[n] = el
    return n
  }
}

enum AppState {
  private static var sessions: [String: Session] = [:]
  private static var lastKey: String?

  struct Target {
    let root: AXUIElement
    let pid: pid_t
    let app: AppRef?
    let win: WinInfo?
    let fresh: Bool
  }

  /// 目标（参数已经 TargetArgs.normalize：window 归到 handle / title）：handle | title | app | 前台应用。
  /// handle 与 pc.windows / pc.screenshot 共用 Wins.find + Wins.axWindow 的解析（B1/B3），AX 窗口拿不到时
  /// 报 AX_WINDOW_UNAVAILABLE（窗口存在，只是应用没通过辅助功能暴露它），不再报 WINDOW_NOT_FOUND。
  static func target(_ a: JSON) throws -> Target {
    var win: WinInfo?
    if Args.has(a, "handle") {
      win = try Wins.find(["handle": a["handle"]!])
    } else if let t = Args.nonEmpty(a, "title") {
      win = try Wins.find(["title": t])
    }
    if let w = win {
      let fresh = AX.enableManual(w.pid)
      let el = try Wins.requireAXWindow(w)
      return Target(root: el, pid: w.pid, app: Wins.appRef(w.pid), win: w, fresh: fresh)
    }
    let pid: pid_t
    if let app = a["app"], !(app is NSNull) {
      pid = try Wins.resolveApp(app).pid
    } else if let p = Wins.frontmostPid() {
      pid = p
    } else {
      throw PcError("WINDOW_NOT_FOUND", "no foreground app")
    }
    let fresh = AX.enableManual(pid)
    let appEl = AXUIElementCreateApplication(pid)
    let axw = AX.element(appEl, kAXFocusedWindowAttribute) ?? AX.element(appEl, kAXMainWindowAttribute)
      ?? Wins.axWindows(pid).first
    var info: WinInfo?
    if let w = axw, let id = Wins.axWindowID(w) {
      // byId 覆盖任何桌面空间（box 经 kCGWindowBounds ↔ AX 校正，不再出现 -1618 这类偏移，§42）
      info = Wins.byId(id) ?? WinInfo(id: id, pid: pid, app: Wins.appRef(pid)?.name ?? "", bundle: nil,
                                       title: AX.string(w, kAXTitleAttribute) ?? "", box: Wins.axFrame(w) ?? .zero,
                                       onscreen: false, minimized: AX.bool(w, kAXMinimizedAttribute) ?? false,
                                       hidden: Wins.appRef(pid)?.hidden ?? false, foreground: false, boxSource: "ax")
    }
    return Target(root: axw ?? appEl, pid: pid, app: Wins.appRef(pid), win: info, fresh: fresh)
  }

  static func session(for t: Target) -> Session {
    let key = t.win.map { "w\($0.id)" } ?? "p\(t.pid)"
    let s = sessions[key] ?? Session(key: key, pid: t.pid, windowId: t.win?.id)
    sessions[key] = s
    s.used = Date()
    lastKey = key
    if sessions.count > 8, let old = sessions.values.min(by: { $0.used < $1.used }) { sessions[old.key] = nil }
    return s
  }

  // MARK: 文本树

  static let flattenTypes: Set<String> = ["group", "unknown", "pane", "application", "dataitem"]

  /// 文本树里不列的低价值动作（几乎每个元素都有）；ui_tree 的 JSON 仍完整给出。
  static let quietActions: Set<String> = [
    "AXShowMenu", "AXCancel", "AXPick", "AXShowDefaultUI", "AXShowAlternateUI",
    "AXScrollLeftByPage", "AXScrollRightByPage", "AXScrollUpByPage", "AXScrollDownByPage",
  ]

  static func build(_ s: Session, root: AXUIElement, maxNodes: Int, budgetMs: Int, offscreen: Bool)
    -> (lines: [TreeLine], truncated: Bool, scanned: Int) {
    let start = Date()
    // 只标记系统真实焦点（部分应用把容器的 AXFocused 透传给每个子项）
    let sysFocus = AX.element(AX.systemWide, kAXFocusedUIElementAttribute)
    var lines: [TreeLine] = []
    var scanned = 0
    var truncated = false
    var stack: [(AXUIElement, Int, CGRect?, Bool)] = [(root, 0, nil, true)]
    while let (el, depth, clip, isRoot) = stack.popLast() {
      if lines.count >= maxNodes || scanned >= maxNodes * 6 || Int(Date().timeIntervalSince(start) * 1000) > budgetMs {
        truncated = true
        break
      }
      guard let info = try? ElemInfo.fetch(el), !info.role.isEmpty else { continue }
      scanned += 1
      if !offscreen, !isRoot, let c = clip, let b = info.box, !b.intersects(c) { continue }
      let caps = UI.caps(info)
      let sec = UI.secondary(caps.actions).filter { !quietActions.contains($0) }
      let name = info.name.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
      var value: String?
      if info.role != "AXStaticText" && info.toggle == nil, let v = info.valueString, !v.isEmpty { value = v }
      let t = info.type
      let bare = name == nil && value == nil && sec.isEmpty && !caps.can.contains("invoke") && !caps.settable
      var printed = true
      if !isRoot && bare && (flattenTypes.contains(t) || t == "text" || t == "image") { printed = false }
      var childDepth = depth
      if printed {
        var traits: [String] = []
        if info.enabled == false { traits.append("disabled") }
        if caps.settable { traits.append("settable") }
        if let f = sysFocus, CFEqual(f, el) { traits.append("focused") }
        if info.selected == true { traits.append("selected") }
        if let e = info.expandState { traits.append(e) }
        if let tg = info.toggle { traits.append(tg) }
        if info.isSecure { traits.append("secure") }
        let n = s.number(el)
        let help = info.help.flatMap { $0 == name ? nil : $0 }
        lines.append(TreeLine(id: n, depth: depth, text: TreeText.node(
          id: n, type: t, name: name, traits: traits, value: value, help: help, ident: info.ident,
          actions: sec, box: info.box)))
        childDepth = depth + 1
      }
      var nextClip = clip
      if !offscreen, let b = info.box, isRoot || info.role == "AXScrollArea" || info.role == "AXWebArea" {
        nextClip = nextClip.map { $0.intersection(b) } ?? b
      }
      for k in UI.children(info, offscreen: offscreen).reversed() { stack.append((k, childDepth, nextClip, false)) }
    }
    return (lines, truncated, scanned)
  }

  // MARK: 操作

  static func run(_ a: JSON, path: String?) throws -> JSON {
    try Guard.requireAX()
    let start = Date()
    let t = try target(a)
    let s = session(for: t)
    let b = build(s, root: t.root, maxNodes: max(10, Args.int(a, "max_nodes", 800)),
                  budgetMs: Args.int(a, "timeout_ms", 6000), offscreen: Args.bool(a, "include_offscreen"))
    let lines = b.lines

    var header: [String] = []
    if let app = t.app {
      header.append("App=\(app.name) (bundle \(app.bundle ?? "-"), pid \(app.pid))")
    }
    if let w = t.win {
      let bx = [w.box.minX, w.box.minY, w.box.width, w.box.height].map { String(Int(Double($0).rounded())) }
      var line = "Window: \"\(TreeText.inline(w.title, max: 120))\" handle=\(w.id) box=[\(bx.joined(separator: ","))]"
      if w.state != .onscreen { line += " state=\(w.state.rawValue)" }
      header.append(line)
    }

    // 增量：默认相对上一次；"initial" 相对首次；false / full 给全量
    let diffArg = a["diff"]
    let wantInitial = (diffArg as? String) == "initial"
    let noDiff = Args.bool(a, "full") || (diffArg.map { isBoolNumber($0) && !Args.bool(a, "diff") } ?? false)
    let base = noDiff ? nil : (wantInitial ? s.initial : s.last)
    var mode = "full"
    var body = TreeText.render(lines)
    if let old = base {
      let d = TreeText.diff(old: old, new: lines)
      if d.isEmpty {
        mode = "unchanged"
        body = "控件树自上次以来无变化"
      } else if !TreeText.preferFull(d, total: lines.count) {
        mode = "delta"
        body = "相对\(wantInitial ? "首次" : "上一次") app_state 的变化（+ 新增 / - 消失 / ~ 变化）：\n" + TreeText.renderDiff(d, new: lines)
      }
    }
    s.last = lines
    if s.initial == nil { s.initial = lines }

    var footer: [String] = []
    var focusedId: Int?
    if let f = AX.element(AX.systemWide, kAXFocusedUIElementAttribute), let n = s.ids[AXKey(el: f)],
       let l = lines.first(where: { $0.id == n }) {
      focusedId = n
      footer.append("焦点控件: " + TreeText.short(l.text))
    }
    if b.truncated {
      footer.append("（已截断：超出 max_nodes / timeout_ms，可调大或改用 pc.ui_find 精确查找）")
    }
    if t.win == nil {
      footer.append("（该应用没有打开的窗口，只列出菜单栏；需要窗口时用菜单项（pc.ui_action）新建，或 pc.launch {app, file} 在后台打开文件）")
    }
    if t.fresh && lines.count < 8 {
      footer.append("（该应用的辅助功能树刚开启，Electron / Chromium 异步生成，约 1 秒后重试）")
    }

    var res: JSON = [
      "text": (header + [body] + footer).joined(separator: "\n"),
      "mode": mode, "count": lines.count, "scanned": b.scanned, "truncated": b.truncated,
      "elapsed_ms": Int(Date().timeIntervalSince(start) * 1000),
    ]
    if let app = t.app { res["app"] = app.json }
    if let w = t.win {
      res["window"] = ["handle": Int(w.id), "title": w.title, "box": boxArray(w.box), "state": w.state.rawValue,
                       "on_current_space": w.state == .onscreen, "box_source": w.boxSource]
    }
    if let f = focusedId { res["focused_element"] = f }

    let wantShot = a["screenshot"].map { !(isBoolNumber($0) && !Args.bool(a, "screenshot")) } ?? true
    if wantShot, let w = t.win, let p = path, !p.isEmpty {
      var sa: JSON = ["handle": Int(w.id), "max_width": Args.int(a, "max_width", 1280)]
      for k in ["grid", "grid_labels", "marks", "method"] where a[k] != nil { sa[k] = a[k]! }
      do {
        res["screenshot"] = try Shot.run(sa, path: p)
      } catch let e as PcError {
        res["screenshot_error"] = e.text
      }
    }
    return res
  }

  /// element 编号 → AX 元素：给了 handle / title / app 用对应会话，否则用最近一次 app_state 的会话。
  static func element(_ a: JSON) throws -> (AXUIElement, Int) {
    guard let id = Args.int(a, "element") else { throw PcError("BAD_ARGS", "element must be a number from pc.app_state") }
    var s: Session?
    if let h = Args.int(a, "handle") ?? (a["window"] as? NSNumber)?.intValue {
      s = sessions["w\(h)"]
    } else if let t = Args.nonEmpty(a, "title") {
      let w = try Wins.find(["title": t])
      s = sessions["w\(w.id)"]
    } else if let app = a["app"], !(app is NSNull), let ref = try? Wins.resolveApp(app) {
      s = sessions.values.filter { $0.pid == ref.pid }.max { $0.used < $1.used }
    } else if let k = lastKey {
      s = sessions[k]
    }
    guard let sess = s else { throw PcError("UNKNOWN_REF", "no pc.app_state session for this target; call pc.app_state first") }
    guard let el = sess.elems[id] else {
      throw PcError("UNKNOWN_REF", "element \(id) is not in the last pc.app_state of this window; take a fresh pc.app_state")
    }
    sess.used = Date()
    try AX.requireAlive(el, "element \(id)")
    Fg.touch(sess.pid)
    return (el, id)
  }

  // MARK: 编号 / ref 寻址的输入

  /// 元素寻址（B5）：ref（ui_find / ui_tree / ui_at 的 "e12"）与 element（app_state 编号）等价，同一套后续路径。
  struct Addressed {
    let el: AXUIElement
    let label: String
    /// 结果里回显的键值：["ref": "e12"] 或 ["element": 12]。
    let echo: JSON
  }

  static func hasAddress(_ a: JSON) -> Bool { Args.has(a, "element") || Args.nonEmpty(a, "ref") != nil }

  static func addressed(_ a: JSON) throws -> Addressed {
    if let r = Args.nonEmpty(a, "ref") {
      let el = try UI.get(r)
      try AX.requireAlive(el, r)
      Fg.touch(AX.pid(el))
      return Addressed(el: el, label: "ref \(r)", echo: ["ref": r])
    }
    let (el, id) = try element(a)
    return Addressed(el: el, label: "element \(id)", echo: ["element": id])
  }

  /// 元素动作的 AX 消息超时：别的 Space / 被遮挡的应用会被 App Nap 节流，默认 2 秒不够（B7）。
  static func withActionTimeout<T>(_ el: AXUIElement, _ a: JSON, _ f: () throws -> T) rethrows -> T {
    AXUIElementSetMessagingTimeout(el, Float(max(200, Args.int(a, "timeout_ms", 3000))) / 1000)
    defer { AXUIElementSetMessagingTimeout(el, 0) }
    return try f()
  }

  /// 按 SilentLogic.clickPlan 依次尝试（R4）：AXPress → 打开类次要动作 → AXShowMenu（菜单类）→ AXSelected →
  /// AXConfirm → 带窗口号的后台点击；都不行报 BACKGROUND_UNAVAILABLE。
  static func click(_ a: JSON) throws -> JSON {
    let t = try addressed(a)
    let info = try ElemInfo.fetch(t.el)
    if info.enabled == false { throw PcError("ELEMENT_DISABLED", "\(t.label) is disabled") }
    let button = (Args.string(a, "button") ?? "left").lowercased()
    let clicks = Args.int(a, "clicks", 1)
    var r: JSON = t.echo
    try withActionTimeout(t.el, a) { try UIAction.smartClick(info, button: button, clicks: clicks, a, &r) }
    if r["method"] as? String == "background_click" {
      r["button"] = button
      r["clicks"] = clicks
    }
    return r
  }

  static func type(_ a: JSON) throws -> JSON {
    let t = try addressed(a)
    let el = t.el
    let info = try ElemInfo.fetch(el)
    if info.enabled == false { throw PcError("ELEMENT_DISABLED", "\(t.label) is disabled") }
    let text = Args.string(a, "text") ?? ""
    var r = t.echo
    r["typed"] = text.count
    let bt = try Bg.elementTarget(el, mouse: false)
    try Bg.withKeyboard(bt) {
      AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      sleepMs(50)
      try Input.typeText(text, delayMs: Args.int(a, "delay_ms", 5))
    }
    r["method"] = "background_keyboard"
    r["window"] = bt.json
    return r
  }

  static func scroll(_ a: JSON) throws -> JSON {
    let t = try addressed(a)
    guard let c = try ElemInfo.fetch(t.el).center else {
      throw PcError("NO_CLICK_POINT", "\(t.label) has no on-screen box")
    }
    let amount = Args.int(a, "amount", 0)
    let horizontal = Args.bool(a, "horizontal")
    var r = t.echo
    r["scrolled"] = amount
    r["horizontal"] = horizontal
    r["at"] = [num(c.x), num(c.y)]
    let bt = try Bg.elementTarget(t.el, mouse: true)
    try Bg.scroll(bt, at: c, amount: amount, horizontal: horizontal, cursor: cursorOn(a))
    r["method"] = "background"
    r["window"] = bt.json
    return r
  }

  /// pc.key / pc.hotkey {ref | element}（B2：以前元素被忽略、按键发给了前台应用）：元素所在窗口作后台键盘目标，
  /// 按键前（Bg.withKeyboard 里）用 focusElement 把焦点设到元素（AX，不切前台）。没有后台通道时报 BACKGROUND_UNAVAILABLE。
  static func keyTarget(_ a: JSON) throws -> (Addressed, BgTarget) {
    let t = try addressed(a)
    return (t, try Bg.elementTarget(t.el, mouse: false))
  }

  static func focusElement(_ t: Addressed) {
    AXUIElementSetAttributeValue(t.el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    sleepMs(50)
  }
}
