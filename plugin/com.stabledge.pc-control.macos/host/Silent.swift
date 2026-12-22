// 静默操作（保护清单 §42）的纯逻辑：只依赖 Foundation / CoreGraphics，宿主与 host-tests 共用。
//   窗口发现：候选过滤、state 判定、排序、kCGWindowBounds ↔ AX 交叉校验、AX ↔ 窗口号回退匹配；
//   完全静默（1.0.6）：没有前台路径，mode 只认 auto / background；
//   前台守卫：操作前后对比后是否把前台还给用户、是否报 disturbed；
//   元素点击：AX 动作的尝试顺序；错误码映射。
import CoreGraphics
import Foundation

// MARK: - 窗口

/// 窗口状态：onscreen = 在当前桌面空间可见；other_space = 在别的桌面空间 / 别的全屏应用 / 台前调度侧栏；
/// minimized = 最小化到程序坞；hidden = 应用被隐藏（cmd+H）。
enum WinState: String {
  case onscreen
  case otherSpace = "other_space"
  case minimized
  case hidden
}

enum WinLogic {
  /// 小于 50×50 点的 layer 0 窗口当噪声（实测 macOS 12 预览在别的 Space 有 1680×24 的无标题条）。
  static let minSide: CGFloat = 50
  /// kCGWindowBounds 与 AX 框差多少点算不一致。
  static let boxTolerance: CGFloat = 2

  /// CGWindowList（.optionAll）里可能是应用窗口的条目：普通窗口层、不透明度 > 0、两边都 ≥ 50 点。
  static func isCandidate(layer: Int, alpha: Double, bounds: CGRect) -> Bool {
    layer == 0 && alpha > 0 && bounds.width >= minSide && bounds.height >= minSide
  }

  /// 状态判定：在屏优先；不在屏时 最小化 > 应用隐藏 > 其它 Space（也覆盖台前调度侧栏）。
  static func state(onscreen: Bool, minimized: Bool, appHidden: Bool) -> WinState {
    if onscreen { return .onscreen }
    if minimized { return .minimized }
    if appHidden { return .hidden }
    return .otherSpace
  }

  /// 列表排序用：当前 Space 在前，其次其它 Space，再最小化、隐藏。
  static func rank(_ s: WinState) -> Int {
    switch s {
    case .onscreen: return 0
    case .otherSpace: return 1
    case .minimized: return 2
    case .hidden: return 3
    }
  }

  /// 稳定排序：先按 rank，同 rank 保持原顺序（CGWindowList 的前到后）。
  static func ordered<T>(_ items: [T], state: (T) -> WinState) -> [T] {
    items.enumerated()
      .sorted { (rank(state($0.element)), $0.offset) < (rank(state($1.element)), $1.offset) }
      .map(\.element)
  }

  static func differs(_ a: CGRect, _ b: CGRect, tolerance: CGFloat = boxTolerance) -> Bool {
    abs(a.minX - b.minX) > tolerance || abs(a.minY - b.minY) > tolerance
      || abs(a.width - b.width) > tolerance || abs(a.height - b.height) > tolerance
  }

  /// 框是否落在某块显示器上（与任一显示器的交集两边都 ≥ 20 点）。显示器列表为空时不判断。
  static func plausible(_ r: CGRect, displays: [CGRect]) -> Bool {
    guard r.width > 0, r.height > 0, r.minX.isFinite, r.minY.isFinite else { return false }
    if displays.isEmpty { return true }
    return displays.contains { d in
      let i = r.intersection(d)
      return !i.isNull && i.width >= 20 && i.height >= 20
    }
  }

  /// 窗口框统一来源：优先 kCGWindowBounds（全局点、左上原点）；与 AX 差 > 2 点时以 AX 为准
  /// （台前调度侧栏里 CG 给的是缩略态），但 AX 框完全不在任何显示器上而 CG 框在时仍用 CG
  /// （实测 macOS 12 别的 Space 的窗口 AX 位置可能是 -1618 这类偏移）。两者都没有返回 nil。
  static func reconcileBox(cg: CGRect?, ax: CGRect?, displays: [CGRect]) -> (box: CGRect, source: String, mismatch: Bool)? {
    let cgOk = cg.flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil }
    let axOk = ax.flatMap { $0.width > 0 && $0.height > 0 && $0.minX.isFinite && $0.minY.isFinite ? $0 : nil }
    switch (cgOk, axOk) {
    case (nil, nil): return nil
    case let (c?, nil): return (c, "cg", false)
    case let (nil, a?): return (a, "ax", false)
    case let (c?, a?):
      if !differs(c, a) { return (c, "cg", false) }
      if !plausible(a, displays: displays) && plausible(c, displays: displays) { return (c, "cg", true) }
      return (a, "ax", true)
    }
  }

  /// 标题关系：2 = 相同；1 = 一方是另一方的前缀（实测 macOS 12 预览：CG「sample.pdf」、AX「sample.pdf – 1页」），
  /// 较短一方至少 2 个字符；0 = 不相容（任一为空也算 0）。
  static func titleRelation(_ cg: String, _ ax: String) -> Int {
    let c = cg.trimmingCharacters(in: .whitespaces), a = ax.trimmingCharacters(in: .whitespaces)
    guard !c.isEmpty, !a.isEmpty else { return 0 }
    if c == a { return 2 }
    if min(c.count, a.count) >= 2, a.hasPrefix(c) || c.hasPrefix(a) { return 1 }
    return 0
  }

  static func sameSize(_ a: CGRect, _ b: CGRect, tolerance: CGFloat = boxTolerance) -> Bool {
    abs(a.width - b.width) <= tolerance && abs(a.height - b.height) <= tolerance
  }

  /// `_AXUIElementGetWindow` 映射不到时的回退（B1，同一进程内），每个 AX 窗口按顺序试：
  /// 1. 框差 ≤ 2 点且标题相同（唯一）；2. 框差 ≤ 2 点且标题互为前缀（唯一）；
  /// 3. 框差 ≤ 2 点的只有一个且有一方没有标题（没有屏幕录制授权时 CG 不给标题）；
  /// 4. 尺寸差 ≤ 2 点（位置可能偏移：macOS 12 别的 Space 的 AX 位置会是 -1618 这类值）且标题相容（唯一）；
  /// 5. 只看标题：相同（唯一），再看互为前缀（唯一）。有歧义一律不猜。返回 AX 下标 → 窗口号。
  static func matchAX(cg: [(id: CGWindowID, title: String, frame: CGRect)],
                      ax: [(title: String, frame: CGRect?)]) -> [Int: CGWindowID] {
    var out: [Int: CGWindowID] = [:]
    var used = Set<CGWindowID>()
    for (i, a) in ax.enumerated() {
      let free = cg.filter { !used.contains($0.id) }
      var pick: CGWindowID?
      var ambiguous = false
      if let f = a.frame {
        let near = free.filter { !differs($0.frame, f) }
        let exact = near.filter { titleRelation($0.title, a.title) == 2 }
        let prefix = near.filter { titleRelation($0.title, a.title) == 1 }
        if exact.count == 1 {
          pick = exact[0].id
        } else if exact.count > 1 {
          ambiguous = true
        } else if prefix.count == 1 {
          pick = prefix[0].id
        } else if prefix.count > 1 {
          ambiguous = true
        } else if near.count == 1, near[0].title.isEmpty || a.title.isEmpty {
          pick = near[0].id
        } else if near.count > 1, a.title.isEmpty || near.allSatisfy({ $0.title.isEmpty }) {
          ambiguous = true
        }
        if pick == nil && !ambiguous {
          let sized = free.filter { sameSize($0.frame, f) && titleRelation($0.title, a.title) > 0 }
          if sized.count == 1 { pick = sized[0].id } else if sized.count > 1 { ambiguous = true }
        }
      }
      if pick == nil && !ambiguous {
        let exact = free.filter { titleRelation($0.title, a.title) == 2 }
        let prefix = free.filter { titleRelation($0.title, a.title) == 1 }
        if exact.count == 1 { pick = exact[0].id } else if exact.isEmpty && prefix.count == 1 { pick = prefix[0].id }
      }
      if let id = pick {
        out[i] = id
        used.insert(id)
      }
    }
    return out
  }

  /// 列表里保留哪些 CG 候选窗口（B1）：当前 Space 的都留；不在当前 Space 的，有 AX 对应就留，
  /// 没有 AX 对应（macOS 12 的 AXWindows 常常不含别的 Space 的窗口）时只要是普通应用且有标题也留（ax_mapped:false），
  /// 无标题的后台进程窗口（离屏缓冲等）才丢；onAnySpace = false（SLSCopySpacesForWindows 说它不在任何桌面空间，
  /// 即已 order out 的幽灵窗口）也丢，nil = 符号缺失不判断。
  static func keepCandidate(onscreen: Bool, axMapped: Bool, regularApp: Bool, title: String, onAnySpace: Bool? = nil) -> Bool {
    if onscreen || axMapped { return true }
    if onAnySpace == false { return false }
    return regularApp && !title.trimmingCharacters(in: .whitespaces).isEmpty
  }

  /// 截图前的状态检查：最小化 / 隐藏的窗口系统不保留画面，返回 (错误码, 说明)；其它 Space 不报错。
  static func captureError(_ s: WinState) -> (code: String, message: String)? {
    switch s {
    case .minimized:
      return ("WINDOW_MINIMIZED",
              "window is minimized (macOS keeps no image of it); its accessibility tree still works (pc.app_state {screenshot:false}). "
              + "Restoring it (pc.window_state {state: restore}) changes the user's screen: ask the user first")
    case .hidden:
      return ("WINDOW_HIDDEN",
              "the app is hidden (cmd+H; macOS keeps no image of it); its accessibility tree still works (pc.app_state {screenshot:false}). "
              + "Unhiding it changes the user's screen: ask the user first")
    case .onscreen, .otherSpace:
      return nil
    }
  }

  /// 后台输入做不到的窗口状态（最小化 / 隐藏），返回原因；其它 Space 可以后台投递。
  static func inputUnavailable(_ s: WinState) -> String? {
    switch s {
    case .minimized: return "minimized"
    case .hidden: return "hidden"
    case .onscreen, .otherSpace: return nil
    }
  }
}

// MARK: - 完全静默（1.0.6）

enum SilentLogic {
  /// HID 空闲计时与本宿主最后一次投递键鼠事件的时间差在这之内，视为那是我们自己发的事件。
  static let ownEventSlack = 0.35

  /// mode 参数：auto / background（等价，都是后台）与缺省 → nil；"foreground" → "BACKGROUND_UNAVAILABLE"
  /// （已不支持前台）；其它 → "BAD_ARGS"。
  static func modeError(_ mode: String?) -> String? {
    guard let m = mode?.trimmingCharacters(in: .whitespaces).lowercased(), !m.isEmpty else { return nil }
    switch m {
    case "auto", "background": return nil
    case "foreground": return "BACKGROUND_UNAVAILABLE"
    default: return "BAD_ARGS"
    }
  }

  /// 操作期间是否有真实（不是本宿主发的）键鼠输入：`secondsSinceInput` 来自
  /// CGEventSourceSecondsSinceLastEventType，`elapsed` 为操作已用时间，`secondsSinceOwnInput` 为本宿主最后一次投递距今。
  static func userInputDuring(secondsSinceInput: Double, elapsed: Double, secondsSinceOwnInput: Double?) -> Bool {
    guard secondsSinceInput.isFinite, secondsSinceInput >= 0, secondsSinceInput < elapsed else { return false }
    if let own = secondsSinceOwnInput, abs(secondsSinceInput - own) <= ownEventSlack { return false }
    return true
  }

  // MARK: 前台守卫

  struct GuardPlan: Equatable {
    var restoreFront = false
    /// 结果里附 disturbed（后台操作却打扰了用户）。
    var reportDisturbed = false
  }

  /// 操作前后对比后的处理（宿主没有前台路径，变化只可能来自被操作的应用自己或用户）：
  /// - 前台变了且新前台是本次操作过的应用，或期间没有真实输入 → 把前台还给用户；
  /// - 鼠标动了且期间没有真实输入（应用自己挪的）→ 只报 disturbed（宿主不再移动真实鼠标，不还原）；
  /// - 期间有真实输入且新前台不是我们操作的应用 → 是用户自己切的，不动、不报。
  static func guardPlan(frontChanged: Bool, newFrontTouched: Bool, cursorMoved: Bool, spaceChanged: Bool,
                        userInputDuringOp: Bool) -> GuardPlan {
    var p = GuardPlan()
    p.restoreFront = frontChanged && (newFrontTouched || !userInputDuringOp)
    let cursorOurs = cursorMoved && !userInputDuringOp
    let spaceOurs = spaceChanged && (!userInputDuringOp || p.restoreFront)
    p.reportDisturbed = p.restoreFront || cursorOurs || spaceOurs
    return p
  }

  // MARK: 元素点击

  enum ClickStep: Equatable {
    case action(String)
    case select
    case confirm
    case pointer
  }

  static let menuRoles: Set<String> = ["AXMenuButton", "AXPopUpButton", "AXMenuBarItem", "AXComboBox", "AXMenuItem"]

  /// 次要动作里「打开」类：AXOpen，或自定义动作名 Open / 打开 / 打開（AX 自定义动作形如 "Name:Open\nTarget:…"）。
  static func openAction(_ actions: [String]) -> String? {
    let names: Set<String> = ["open", "打开", "打開"]
    for a in actions {
      if a == "AXOpen" { return a }
      if let r = a.range(of: "Name:") {
        let n = a[r.upperBound...].split(separator: "\n").first.map(String.init) ?? ""
        if names.contains(n.trimmingCharacters(in: .whitespaces).lowercased()) { return a }
      }
    }
    return nil
  }

  /// pc.click {element} / ui_action invoke 的尝试顺序（R4）：
  /// 左键单击：AXPress → 打开类次要动作 → AXShowMenu（仅菜单类控件）→ 设 AXSelected → AXConfirm → 带窗口号的后台点击；
  /// 左键双击：打开类次要动作 → 后台点击；右键单击：AXShowMenu → 后台点击；其它 → 后台点击。
  static func clickPlan(actions: [String], role: String, button: String, clicks: Int, selectable: Bool) -> [ClickStep] {
    var out: [ClickStep] = []
    let b = button.lowercased()
    if b == "left" && clicks <= 1 {
      if actions.contains("AXPress") { out.append(.action("AXPress")) }
      if let o = openAction(actions) { out.append(.action(o)) }
      if menuRoles.contains(role), actions.contains("AXShowMenu") { out.append(.action("AXShowMenu")) }
      if selectable { out.append(.select) }
      if actions.contains("AXConfirm") { out.append(.confirm) }
    } else if b == "left" && clicks == 2 {
      if let o = openAction(actions) { out.append(.action(o)) }
    } else if b == "right" && clicks <= 1 {
      if actions.contains("AXShowMenu") { out.append(.action("AXShowMenu")) }
    }
    out.append(.pointer)
    return out
  }

  // MARK: 写值校验（B6）

  /// set_value 回读校验：完全相同（或数值相等）= "true"；去掉首尾空白 / 换行、统一 \r\n、NBSP、零宽字符后相同
  /// = "normalized"（Web 富文本编辑器空态常回读成 "\n" 或 " "）；否则 "false"（确实没写进去）。
  static func valueVerdict(expected: String, actual: String?) -> String {
    guard let a = actual else { return "false" }
    if a == expected { return "true" }
    if let x = Double(a.trimmingCharacters(in: .whitespaces)), let y = Double(expected.trimmingCharacters(in: .whitespaces)),
       x == y { return "true" }
    func norm(_ s: String) -> String {
      s.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        .replacingOccurrences(of: "\u{00A0}", with: " ")
        .replacingOccurrences(of: "\u{200B}", with: "").replacingOccurrences(of: "\u{FEFF}", with: "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return norm(a) == norm(expected) ? "normalized" : "false"
  }

  // MARK: AX 动作超时（B7）

  /// AXUIElementPerformAction 返回 kAXErrorCannotComplete（等应用回复超时）之后的判定：
  /// 回读时出现了模态框（sheet / 对话框）→ "pending"；应用已能正常回复（读得到元素属性）→ "done"（只是慢：
  /// 别的 Space / 被遮挡的窗口会被 App Nap 节流，回复超过消息超时）；回读仍然超时 → "pending"。
  static func timeoutVerdict(responsiveAfter: Bool, modalAfter: Bool) -> String {
    if modalAfter { return "pending" }
    return responsiveAfter ? "done" : "pending"
  }

  // MARK: 坐标命中保护（B8）

  /// StablEdge 自身的 bundle id：正式版 com.agent-desktop.app，内部版 / 开发版带后缀（.internal / .dev 等）。
  static func isHostBundle(_ b: String?) -> Bool {
    guard let b = b?.lowercased(), !b.isEmpty else { return false }
    return b == "com.agent-desktop.app" || b.hasPrefix("com.agent-desktop.app.") || b.hasPrefix("com.stabledge.")
  }

  /// 坐标操作没给 handle / app / title 时，点下面的窗口不能是 StablEdge 自身（pc-host 的祖先进程或 StablEdge 的
  /// bundle id）或用户当前的前台应用：返回 "host_app" / "foreground_app"（→ TARGET_IS_HOST），否则 nil。
  static func coordinateHit(hitPid: Int32, hitBundle: String?, hostPids: Set<Int32>, frontPid: Int32?) -> String? {
    if hostPids.contains(hitPid) || isHostBundle(hitBundle) { return "host_app" }
    if let f = frontPid, f == hitPid { return "foreground_app" }
    return nil
  }
}

// MARK: - 目标参数（B2）

/// 各方法的目标参数统一归一化：window 是 handle（数字）或 title（字符串）的别名；window_id / window_handle /
/// hwnd 也当 handle；pid / bundle_id 当 app。认不出的值报 BAD_ARGS，绝不静默退化成全屏 / 前台。
enum TargetArgs {
  static let handleAliases = ["window_id", "window_handle", "hwnd"]
  static let appAliases = ["pid", "bundle_id", "bundle"]

  private static func isBool(_ v: Any) -> Bool {
    guard let n = v as? NSNumber else { return false }
    return CFGetTypeID(n) == CFBooleanGetTypeID()
  }

  private static func present(_ v: Any?) -> Bool {
    guard let v = v, !(v is NSNull) else { return false }
    if let s = v as? String { return !s.trimmingCharacters(in: .whitespaces).isEmpty }
    return true
  }

  /// 数字句柄：非布尔的数字，或纯数字字符串。
  static func handleValue(_ v: Any) -> Int? {
    if let n = v as? NSNumber, !isBool(n) {
      let d = n.doubleValue
      guard d.isFinite, d >= 1, d <= Double(UInt32.max), d == d.rounded() else { return nil }
      return Int(d)
    }
    if let s = (v as? String)?.trimmingCharacters(in: .whitespaces), !s.isEmpty, s.allSatisfy(\.isNumber), let i = Int(s),
       i >= 1, i <= Int(UInt32.max) { return i }
    return nil
  }

  /// 返回归一化后的参数（handle 为 Int、title 为 String、去掉 window 与别名、空值去掉）或错误说明。
  static func normalize(_ a: [String: Any]) -> (args: [String: Any], error: String?) {
    var o = a
    for k in ["handle", "window", "title", "app"] + handleAliases + appAliases where o[k] != nil && !present(o[k]) {
      o[k] = nil
    }
    var handle: Int?
    if let v = o["handle"] {
      guard let h = handleValue(v) else { return (a, "handle must be a window number from pc.windows (got \(v))") }
      handle = h
    }
    for k in handleAliases {
      guard let v = o.removeValue(forKey: k) else { continue }
      guard let h = handleValue(v) else { return (a, "\(k) must be a window number (got \(v))") }
      if let cur = handle, cur != h { return (a, "handle \(cur) and \(k) \(h) disagree") }
      handle = h
    }
    if let v = o.removeValue(forKey: "window") {
      if let h = handleValue(v) {
        if let cur = handle, cur != h { return (a, "handle \(cur) and window \(h) disagree") }
        handle = h
      } else if let s = v as? String {
        if o["title"] == nil { o["title"] = s.trimmingCharacters(in: .whitespaces) }
      } else {
        return (a, "window must be a handle (number) or a title keyword (string)")
      }
    }
    if let h = handle { o["handle"] = h }
    if let t = o["title"], !(t is String) {
      guard let n = t as? NSNumber, !isBool(n) else { return (a, "title must be a string") }
      o["title"] = n.stringValue
    }
    for k in appAliases {
      guard let v = o.removeValue(forKey: k) else { continue }
      if o["app"] == nil { o["app"] = v }
    }
    if let v = o["app"], isBool(v) { return (a, "app must be a name, bundle id or pid") }
    return (o, nil)
  }

  /// 方法不认的目标参数（归一化之后的键）：给了就 BAD_ARGS，而不是被忽略后去截全屏 / 操作前台。
  static func unsupported(op: String, keys: Set<String>) -> [String] {
    let deny: [String]
    switch op {
    case "screenshot", "app_state", "focus", "window_state": deny = ["element", "ref"]
    case "move", "drag": deny = ["element", "ref"]
    case "pixel", "mouse_button": deny = ["handle", "title", "app", "element", "ref"]
    case "launch": deny = ["handle", "title", "element", "ref"]
    default: deny = []
    }
    return deny.filter { keys.contains($0) }
  }
}

// MARK: - launch 选新窗口（B4）

enum LaunchLogic {
  /// launch 之后新出现的窗口（启动前没有的窗口号）里选一个：标题含文件名（带扩展名，或去掉扩展名后 ≥ 2 个字符）的优先；
  /// 没给文件时取第一个新窗口。给了文件但新窗口标题都对不上时也取第一个新窗口（matched=false）。没有新窗口返回 nil。
  static func pick(newTitles: [String], files: [String]) -> (index: Int, matched: Bool)? {
    guard !newTitles.isEmpty else { return nil }
    if let i = titleMatch(newTitles, files: files) { return (i, true) }
    return (0, files.isEmpty)
  }

  /// 标题含某个文件名的第一个窗口下标。
  static func titleMatch(_ titles: [String], files: [String]) -> Int? {
    let keys = files.flatMap { f -> [String] in
      let name = (f as NSString).lastPathComponent.lowercased()
      let stem = (name as NSString).deletingPathExtension
      return stem.count >= 2 && stem != name ? [name, stem] : [name]
    }.filter { !$0.isEmpty }
    guard !keys.isEmpty else { return nil }
    for k in keys {
      if let i = titles.firstIndex(where: { $0.lowercased().contains(k) }) { return i }
    }
    return nil
  }
}
