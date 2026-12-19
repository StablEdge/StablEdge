// ui_action：AX 动作优先，不支持时回退后台点击 / 后台键盘（没有前台路径）；结果 method 标明实际路径。
import ApplicationServices
import CoreGraphics
import Foundation

enum UIAction {
  struct Target {
    let el: AXUIElement
    let label: String
    let picked: JSON?
  }

  /// ref | element（app_state 编号）| 选择器（title/handle/app + name/type… + index）。
  static func target(_ a: JSON) throws -> Target {
    if let r = Args.nonEmpty(a, "ref") { return Target(el: try UI.get(r), label: r, picked: nil) }
    if Args.has(a, "element") {
      let (el, id) = try AppState.element(a)
      return Target(el: el, label: "element \(id)", picked: nil)
    }
    let idx = max(0, Args.int(a, "index", 0))
    var sel = a
    sel["max_nodes"] = Args.int(a, "max_nodes", 6000)
    let f = try UI.find(sel, maxResults: idx + 1)
    let ms = f["matches"] as? [JSON] ?? []
    guard ms.count > idx, let ref = ms[idx]["ref"] as? String else {
      throw PcError("ELEMENT_NOT_FOUND",
                    "no element matches the selector (found \(ms.count), scanned \(f["scanned"] ?? 0), truncated=\(f["truncated"] ?? false))")
    }
    return Target(el: try UI.get(ref), label: ref, picked: ms[idx])
  }

  /// 最近一次 AX 动作 / 写值超时后回读判定为已完成（应用只是回复慢）。done() 据此报 slow。
  private(set) static var lastSlow = false

  /// 执行 AX 动作：成功 true；等回复超时（kAXErrorCannotComplete）时先回读一次（B7）：应用已能正常回复、
  /// 没有模态框 → true（只是慢：别的 Space / 后台的应用被 App Nap 节流）；出了模态框或仍无响应 → false = pending。
  static func perform(_ el: AXUIElement, _ action: String) throws -> Bool {
    lastSlow = false
    let e = AXUIElementPerformAction(el, action as CFString)
    if e == .success { return true }
    if e == .cannotComplete { return settled(el) }
    throw AX.fail(e, action)
  }

  /// 超时后的回读：用新建的应用元素（短超时）最多约 1.2 秒轮询 AXFocusedWindow，读得到 = 应用已回复；
  /// 同时看焦点窗口是不是 sheet / 对话框 / AXModal，或带 sheet 子窗口。判定见 SilentLogic.timeoutVerdict。
  static func settled(_ el: AXUIElement) -> Bool {
    guard let pid = AX.pid(el) else { return false }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.3)
    let deadline = Date().addingTimeInterval(1.2)
    var responsive = false, modal = false
    repeat {
      let (v, err) = AX.raw(app, kAXFocusedWindowAttribute)
      if err == .success || err == .noValue {
        responsive = true
        if let w = AX.asElement(v) {
          let role = AX.string(w, kAXRoleAttribute) ?? "", sub = AX.string(w, kAXSubroleAttribute) ?? ""
          modal = role == "AXSheet" || sub == "AXDialog" || sub == "AXSystemDialog" || AX.bool(w, "AXModal") == true
            || AX.elements(w, kAXChildrenAttribute).contains { AX.string($0, kAXRoleAttribute) == "AXSheet" }
        }
        break
      }
      sleepMs(150)
    } while Date() < deadline
    let ok = SilentLogic.timeoutVerdict(responsiveAfter: responsive, modalAfter: modal) == "done"
    lastSlow = ok
    return ok
  }

  static func done(_ r: inout JSON, finished: Bool, method: String) {
    r["method"] = method
    if !finished {
      r["pending"] = true
      r["note"] = "the app has not returned yet and a modal dialog is open or the app is still busy; take a screenshot to check"
    } else if lastSlow {
      r["slow"] = true
      r["note"] = "the app answered late (throttled while in the background / on another desktop Space); a re-read showed "
        + "no modal dialog, so the action is treated as done"
    }
  }

  /// verified 的 JSON 值：true / "normalized" / false（B6）。
  static func verifiedJSON(_ v: String) -> Any {
    switch v {
    case "true": return true
    case "normalized": return "normalized"
    default: return false
    }
  }

  static func realClick(_ info: ElemInfo, button: String?, clicks: Int, _ a: JSON, _ r: inout JSON) throws {
    guard let c = info.center else {
      throw PcError("NO_CLICK_POINT", "element has no on-screen box (offscreen, collapsed or window minimized)")
    }
    try Guard.requireInput()
    let b = try Input.button(button)
    // 找不到后台通道就报 BACKGROUND_UNAVAILABLE（1.0.6 起没有前台回退）
    let t = try Bg.elementTarget(info.el, mouse: true)
    try Bg.click(t, at: c, button: b, count: clicks, cursor: cursorOn(a))
    r["method"] = "background_click"
    r["click_at"] = [num(c.x), num(c.y)]
    if !t.onscreen { r["on_current_space"] = false }
  }

  /// 「选中」路线：元素自己的 AXSelected，否则向上 ≤ 3 层找可设 AXSelectedRows / AXSelectedChildren 的父级
  /// 或可设 AXSelected 的行 / 单元格（预览侧栏缩略图这类没有 AXPress 的图像）。
  static func selectRoute(_ info: ElemInfo) -> (() throws -> String)? {
    let el = info.el
    if info.hasSelected && AX.settable(el, kAXSelectedAttribute) {
      return { try AX.set(el, kAXSelectedAttribute, kCFBooleanTrue); return "ax_selected" }
    }
    var cur = el
    for _ in 0..<3 {
      guard let p = AX.element(cur, kAXParentAttribute) else { break }
      let child = cur
      let childRole = AX.string(child, kAXRoleAttribute) ?? ""
      if childRole == "AXRow", AX.settable(p, kAXSelectedRowsAttribute) {
        return { try AX.set(p, kAXSelectedRowsAttribute, [child] as CFArray); return "ax_selected_rows" }
      }
      if AX.settable(p, kAXSelectedChildrenAttribute) {
        return { try AX.set(p, kAXSelectedChildrenAttribute, [child] as CFArray); return "ax_selected_children" }
      }
      let pr = AX.string(p, kAXRoleAttribute) ?? ""
      if pr == "AXRow" || pr == "AXCell", AX.settable(p, kAXSelectedAttribute) {
        return { try AX.set(p, kAXSelectedAttribute, kCFBooleanTrue); return "ax_selected_parent" }
      }
      cur = p
    }
    return nil
  }

  static func axMethodName(_ action: String) -> String {
    switch action {
    case "AXPress": return "ax_press"
    case "AXShowMenu": return "ax_show_menu"
    case "AXConfirm": return "ax_confirm"
    case "AXOpen": return "ax_open"
    default: return action.hasPrefix("AX") ? "ax_action" : "ax_open"
    }
  }

  /// 元素点击（pc.click {element} / ui_action invoke）：按 SilentLogic.clickPlan 依次尝试 AX 动作，
  /// 最后才是带窗口号的后台点击（再不行 BACKGROUND_UNAVAILABLE）。
  static func smartClick(_ info: ElemInfo, button: String, clicks: Int, _ a: JSON, _ r: inout JSON) throws {
    let route = selectRoute(info)
    let steps = SilentLogic.clickPlan(actions: AX.actions(info.el), role: info.role, button: button, clicks: clicks,
                                      selectable: route != nil)
    var tried: [String] = []
    for s in steps {
      switch s {
      case .action(let name):
        do {
          done(&r, finished: try perform(info.el, name), method: axMethodName(name))
          if name != "AXPress" { r["performed"] = name }
          if !tried.isEmpty { r["ax_tried"] = tried }
          return
        } catch {
          tried.append(name)
        }
      case .select:
        if let f = route, let m = try? f() {
          r["method"] = m
          if m == "ax_selected" { r["verified"] = AX.bool(info.el, kAXSelectedAttribute) == true }
          if !tried.isEmpty { r["ax_tried"] = tried }
          return
        }
        tried.append("AXSelected")
      case .confirm:
        do {
          done(&r, finished: try perform(info.el, "AXConfirm"), method: "ax_confirm")
          if !tried.isEmpty { r["ax_tried"] = tried }
          return
        } catch {
          tried.append("AXConfirm")
        }
      case .pointer:
        if !tried.isEmpty { r["ax_tried"] = tried }
        try realClick(info, button: button, clicks: clicks, a, &r)
        return
      }
    }
  }

  /// 聚焦 → 全选 → 输入（替换原内容）。后台：按键只投递给目标进程。
  static func typeInto(_ info: ElemInfo, _ text: String, _ a: JSON, _ r: inout JSON) throws {
    try Guard.requireInput()
    let t = try Bg.elementTarget(info.el, mouse: false)
    try Bg.withKeyboard(t) {
      AXUIElementSetAttributeValue(info.el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      sleepMs(50)
      try Bg.selectAll(info.el, t)
      // 清空：全选后删除（B6）；有内容时输入直接替换选区
      if text.isEmpty { _ = try Input.pressKey("backspace", times: 1) } else { try Input.typeText(text, delayMs: 5) }
    }
    r["method"] = "background_keyboard"
    r["typed"] = text.count
  }

  static func run(_ a: JSON) throws -> JSON {
    let act = Args.nonEmpty(a, "action")?.lowercased() ?? "invoke"
    let t = try target(a)
    try AX.requireAlive(t.el, t.label)
    Fg.touch(AX.pid(t.el))
    let info = try ElemInfo.fetch(t.el)
    let timeout = Float(max(200, Args.int(a, "timeout_ms", 3000))) / 1000
    AXUIElementSetMessagingTimeout(t.el, timeout)
    defer { AXUIElementSetMessagingTimeout(t.el, 0) }
    var r: JSON = ["action": act]
    if let ref = Args.nonEmpty(a, "ref") { r["ref"] = ref } else if t.picked == nil { r["element"] = Args.int(a, "element") }
    if act != "get_value" && act != "scroll_into_view" && act != "focus" && info.enabled == false {
      throw PcError("ELEMENT_DISABLED", "element \(t.label) is disabled")
    }
    let acts = AX.actions(t.el)
    switch act {
    case "invoke":
      try smartClick(info, button: "left", clicks: 1, a, &r)
    case "click":
      try realClick(info, button: Args.string(a, "button"), clicks: Args.int(a, "clicks", 1), a, &r)
    case "focus":
      // 不打扰（D5）：先把元素所在窗口设为进程内 key window（SkyLight 记录，不激活应用、不切桌面），
      // 再写 AXFocused；应用因此自己跳到前台时前台守卫会还给用户并报 disturbed。
      let bt = try Bg.elementTarget(t.el, mouse: false)
      try Bg.primeKeyboard(bt)
      try AX.set(t.el, kAXFocusedAttribute, kCFBooleanTrue)
      r["method"] = "ax_focused"
      r["window"] = bt.json
    case "set_value":
      let v = Args.string(a, "value") ?? ""
      if AX.settable(t.el, kAXValueAttribute) {
        let cur = info.value
        let newValue: CFTypeRef
        if let n = cur as? NSNumber, !isBoolNumber(n), let d = Double(v) { newValue = NSNumber(value: d) } else { newValue = v as CFString }
        let e = AXUIElementSetAttributeValue(t.el, kAXValueAttribute as CFString, newValue)
        if e == .success || e == .cannotComplete {
          lastSlow = false
          let finished = e == .success || settled(t.el)
          done(&r, finished: finished, method: "ax_value")
          let back = AX.str(AX.value(t.el, kAXValueAttribute))
          if let b = back { r["value"] = truncText(b, 200) }
          // B6：空串与 "\n" / 纯空白等价（Web 富文本编辑器的空态）→ "normalized"；确实没写进去 → 后台全选 + 删除 / 输入
          let verdict = SilentLogic.valueVerdict(expected: v, actual: back)
          if verdict == "false" && finished && !info.isSecure {
            r["ax_value_verified"] = false
            r["fallback"] = v.isEmpty ? "select_all+delete" : "select_all+type"
            do {
              var fr: JSON = [:]
              try typeInto(info, v, a, &fr)
              r["fallback_method"] = fr["method"]
              sleepMs(80)
              let back2 = AX.str(AX.value(t.el, kAXValueAttribute))
              if let b = back2 { r["value"] = truncText(b, 200) }
              r["verified"] = verifiedJSON(SilentLogic.valueVerdict(expected: v, actual: back2))
            } catch let fe as PcError {
              r["verified"] = false
              r["fallback_error"] = fe.text
            }
          } else {
            r["verified"] = verifiedJSON(verdict)
          }
        } else {
          try typeInto(info, v, a, &r)
        }
      } else {
        try typeInto(info, v, a, &r)
      }
    case "toggle":
      guard acts.contains("AXPress") else { throw PcError("NOT_SUPPORTED", "element does not support toggle; try action=click") }
      done(&r, finished: try perform(t.el, "AXPress"), method: "ax_press")
      sleepMs(50)
      if let n = AX.value(t.el, kAXValueAttribute) as? NSNumber {
        r["toggle"] = n.intValue == 0 ? "off" : n.intValue == 1 ? "on" : "mixed"
      }
    case "select":
      if info.hasSelected && AX.settable(t.el, kAXSelectedAttribute) {
        try AX.set(t.el, kAXSelectedAttribute, kCFBooleanTrue); r["method"] = "ax_selected"
      } else if let parent = AX.element(t.el, kAXParentAttribute), AX.settable(parent, kAXSelectedRowsAttribute) {
        try AX.set(parent, kAXSelectedRowsAttribute, [t.el] as CFArray); r["method"] = "ax_selected_rows"
      } else if let parent = AX.element(t.el, kAXParentAttribute), AX.settable(parent, kAXSelectedChildrenAttribute) {
        try AX.set(parent, kAXSelectedChildrenAttribute, [t.el] as CFArray); r["method"] = "ax_selected_children"
      } else if acts.contains("AXPress") {
        done(&r, finished: try perform(t.el, "AXPress"), method: "ax_press")
      } else {
        throw PcError("NOT_SUPPORTED", "element does not support select; try action=click")
      }
    case "expand", "collapse":
      let want = act == "expand"
      if AX.settable(t.el, kAXExpandedAttribute) {
        try AX.set(t.el, kAXExpandedAttribute, want ? kCFBooleanTrue : kCFBooleanFalse); r["method"] = "ax_expanded"
      } else if AX.settable(t.el, kAXDisclosingAttribute) {
        try AX.set(t.el, kAXDisclosingAttribute, want ? kCFBooleanTrue : kCFBooleanFalse); r["method"] = "ax_disclosing"
      } else if want && acts.contains("AXShowMenu") {
        done(&r, finished: try perform(t.el, "AXShowMenu"), method: "ax_show_menu")
      } else if want && acts.contains("AXPress") && (info.type == "combobox" || info.role == "AXDisclosureTriangle") {
        done(&r, finished: try perform(t.el, "AXPress"), method: "ax_press")
      } else if !want && acts.contains("AXCancel") {
        done(&r, finished: try perform(t.el, "AXCancel"), method: "ax_cancel")
      } else {
        throw PcError("NOT_SUPPORTED", "element does not support \(act); try action=click")
      }
    case "scroll_into_view":
      guard acts.contains("AXScrollToVisible") else {
        throw PcError("NOT_SUPPORTED", "element does not support scroll_into_view")
      }
      done(&r, finished: try perform(t.el, "AXScrollToVisible"), method: "ax_scroll_to_visible")
      if let b = Wins.axFrame(t.el) { r["box"] = boxArray(b) }
    case "perform":
      guard let name = Args.nonEmpty(a, "value") else { throw PcError("BAD_ARGS", "perform needs value (e.g. AXShowMenu)") }
      let full = acts.first { $0 == name || $0 == "AX" + name || $0.contains("Name:\(name)") } ?? name
      done(&r, finished: try perform(t.el, full), method: "ax_action")
      r["performed"] = full
    case "get_value":
      read(info, &r, maxChars: Args.int(a, "max_chars", 4000))
    default:
      throw PcError("BAD_ARGS",
                    "unknown ui action '\(act)' (invoke/click/focus/set_value/toggle/select/expand/collapse/scroll_into_view/perform/get_value)")
    }
    if let p = t.picked { r["element"] = p }
    return r
  }

  static func read(_ i: ElemInfo, _ r: inout JSON, maxChars: Int) {
    let maxC = maxChars > 0 ? maxChars : 4000
    r["type"] = i.type
    r["role"] = i.role
    if let n = i.name { r["name"] = n }
    if let v = i.valueString, i.toggle == nil {
      r["value"] = String(v.prefix(maxC))
      r["value_length"] = v.count
      r["readonly"] = !AX.settable(i.el, kAXValueAttribute)
      if i.type == "edit" { r["text"] = String(v.prefix(maxC)) }
    }
    if i.isSecure { r["secure"] = true; r["value"] = nil; r["text"] = nil }
    if i.type == "document" || i.role == "AXGroup" || i.role == "AXScrollArea" {
      r["text"] = collectText(i.el, maxChars: maxC)
    }
    if let t = i.toggle { r["toggle"] = t }
    if i.hasSelected { r["selected"] = i.selected ?? false }
    let sel = AX.elements(i.el, kAXSelectedChildrenAttribute) + AX.elements(i.el, kAXSelectedRowsAttribute)
    if !sel.isEmpty {
      r["selection"] = sel.prefix(50).map { el -> String in
        (try? ElemInfo.fetch(el))?.name ?? rowText(el) ?? ""
      }
    }
    if let e = i.expandState { r["expand"] = e }
    if let b = i.box { r["box"] = boxArray(b) }
  }

  /// 行没有名称时取第一个带文字的后代。
  static func rowText(_ el: AXUIElement) -> String? {
    let w = try? UI.walk(el, maxDepth: 4, maxNodes: 40, budgetMs: 500, offscreen: true,
                         keep: { ($0.name ?? "").isEmpty == false && !CFEqual($0.el, el) }, keepLimit: 1)
    return w?.nodes.first?.info.name
  }

  /// 文档类控件：收集后代静态文本（对应 UIA TextPattern 的 DocumentRange）。
  static func collectText(_ el: AXUIElement, maxChars: Int) -> String {
    guard let w = try? UI.walk(el, maxDepth: 60, maxNodes: 5000, budgetMs: 3000, offscreen: true,
                               keep: { $0.role == "AXStaticText" }, keepLimit: 5000) else { return "" }
    var out = ""
    for n in w.nodes {
      guard let s = n.info.valueString ?? n.info.title, !s.isEmpty else { continue }
      if !out.isEmpty { out += "\n" }
      out += s
      if out.count >= maxChars { return String(out.prefix(maxChars)) }
    }
    return out
  }
}
