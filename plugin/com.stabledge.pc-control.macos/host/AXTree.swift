// ui_tree / ui_find / ui_at / ui_focused / ui_action：字段与 Windows 版 Describe 同名。
import ApplicationServices
import CoreGraphics
import Foundation

enum UI {
  // MARK: refs

  private static var refs: [String: AXUIElement] = [:]
  private static var seq = 0

  static func register(_ el: AXUIElement) -> String {
    if refs.count > 20000 { refs.removeAll() }
    seq += 1
    let id = "e\(seq)"
    refs[id] = el
    return id
  }

  static func get(_ id: String) throws -> AXUIElement {
    guard let el = refs[id] else {
      throw PcError("UNKNOWN_REF", "'\(id)' is not a live ref; take a fresh ui_tree/ui_find/ui_at")
    }
    return el
  }

  // MARK: 描述

  static let interactiveTypes: Set<String> = [
    "button", "edit", "checkbox", "radiobutton", "combobox", "listitem", "menuitem", "tabitem", "hyperlink",
    "slider", "spinner", "treeitem", "document", "dataitem",
  ]
  static let primaryActions: Set<String> = ["AXPress", "AXScrollToVisible"]

  /// 次要动作（AXShowMenu 等），自定义动作取 "Name:" 段。
  static func secondary(_ acts: [String]) -> [String] {
    var out: [String] = []
    for a in acts where !primaryActions.contains(a) {
      if a.hasPrefix("AX") { out.append(a) } else if let r = a.range(of: "Name:") {
        let rest = a[r.upperBound...]
        out.append(String(rest.split(separator: "\n").first ?? Substring(rest)))
      }
      if out.count >= 8 { break }
    }
    return out
  }

  struct Caps {
    let actions: [String]
    let settable: Bool
    let can: [String]
  }

  static func caps(_ i: ElemInfo) -> Caps {
    let acts = AX.actions(i.el)
    let t = i.type
    let mayHaveValue = i.value != nil || t == "edit" || t == "slider" || t == "combobox"
    let settable = mayHaveValue && t != "text" && AX.settable(i.el, kAXValueAttribute)
    var can: [String] = []
    if acts.contains("AXPress") { can.append("invoke") }
    if settable { can.append("set_value") }
    if t == "checkbox" || t == "radiobutton" { can.append("toggle") }
    if i.hasSelected { can.append("select") }
    if (i.hasExpanded && i.isExpandable) || i.expanded == true || t == "combobox"
      || (acts.contains("AXShowMenu") && i.role == "AXMenuButton") { can.append("expand") }
    if acts.contains("AXScrollToVisible") { can.append("scroll_into_view") }
    if t == "edit" || t == "document" { can.append("read_text") }
    return Caps(actions: acts, settable: settable, can: can)
  }

  static func describe(_ i: ElemInfo, depth: Int, caps c: Caps? = nil) -> JSON {
    let cp = c ?? caps(i)
    var d: JSON = ["ref": register(i.el), "type": i.type, "role": i.role]
    if depth >= 0 { d["depth"] = depth }
    d["name"] = truncText(i.name, 120)
    d["aid"] = truncText(i.ident.flatMap { $0.isEmpty ? nil : $0 }, 80)
    d["class"] = i.subrole
    if let b = i.box { d["box"] = boxArray(b) }
    if i.enabled == false { d["disabled"] = true }
    if i.focused == true { d["focused"] = true }
    if !cp.can.isEmpty { d["can"] = cp.can }
    let sec = secondary(cp.actions)
    if !sec.isEmpty { d["actions"] = sec }
    if i.role != "AXStaticText", let v = i.valueString, !v.isEmpty, i.toggle == nil { d["value"] = truncText(v, 200) }
    if let t = i.toggle { d["toggle"] = t }
    if let e = i.expandState { d["expand"] = e }
    if i.selected == true { d["selected"] = true }
    if i.isSecure { d["secure"] = true }
    return d
  }

  static func interactive(_ i: ElemInfo, _ c: Caps) -> Bool {
    !c.can.filter { $0 != "read_text" }.isEmpty || interactiveTypes.contains(i.type)
  }

  // MARK: 遍历

  struct Node {
    let info: ElemInfo
    let depth: Int
  }

  /// 可见子节点：表格 / 大纲优先 AXVisibleRows，列表优先 AXVisibleChildren。
  static func children(_ i: ElemInfo, offscreen: Bool) -> [AXUIElement] {
    if !offscreen {
      // 关闭着的菜单没有屏幕位置：不展开（否则整个菜单栏的所有菜单项都会被遍历）
      if i.role == "AXMenu" && i.box == nil { return [] }
      if i.role == "AXTable" || i.role == "AXOutline" {
        let rows = AX.elements(i.el, kAXVisibleRowsAttribute)
        if !rows.isEmpty {
          let header = AX.element(i.el, kAXHeaderAttribute)
          return (header.map { [$0] } ?? []) + rows
        }
      } else if i.role == "AXList" {
        let vis = AX.elements(i.el, kAXVisibleChildrenAttribute)
        if !vis.isEmpty { return vis }
      }
    }
    return i.children
  }

  /// 深度优先、文档顺序，带节点 / 时间预算。不含屏幕外时按祖先滚动区裁剪（近似 UIA 的 IsOffscreen）。
  static func walk(_ root: AXUIElement, maxDepth: Int, maxNodes: Int, budgetMs: Int, offscreen: Bool,
                   keep: ((ElemInfo) -> Bool)? = nil, keepLimit: Int = 0) throws
    -> (nodes: [Node], truncated: Bool, scanned: Int) {
    let start = Date()
    var out: [Node] = []
    var scanned = 0
    var truncated = false
    let rootInfo = try ElemInfo.fetch(root)
    if rootInfo.role.isEmpty { try AX.requireAlive(root, "root") }
    var stack: [(ElemInfo?, AXUIElement, Int, CGRect?)] = [(rootInfo, root, 0, offscreen ? nil : rootInfo.box)]
    while let (pre, el, depth, clip) = stack.popLast() {
      if scanned >= maxNodes || Int(Date().timeIntervalSince(start) * 1000) > budgetMs { truncated = true; break }
      guard let info = pre ?? (try? ElemInfo.fetch(el)), !info.role.isEmpty else { continue }
      scanned += 1
      if !offscreen, depth > 0, let c = clip, let b = info.box, !b.intersects(c) { continue }
      if keep == nil || keep!(info) {
        out.append(Node(info: info, depth: depth))
        if keep != nil && out.count >= keepLimit { break }
      }
      if depth >= maxDepth { continue }
      var nextClip = clip
      if !offscreen, info.role == "AXScrollArea" || info.role == "AXWebArea", let b = info.box {
        nextClip = nextClip.map { $0.intersection(b) } ?? b
      }
      for k in children(info, offscreen: offscreen).reversed() { stack.append((nil, k, depth + 1, nextClip)) }
    }
    return (out, truncated, scanned)
  }

  // MARK: 根

  struct Root {
    let el: AXUIElement
    let pid: pid_t?
    let fresh: Bool
  }

  /// ref | handle/title 窗口 | app（名称 / bundle id / pid）| 默认系统焦点应用的焦点窗口；menu_bar 取应用菜单栏。
  static func root(_ a: JSON) throws -> Root {
    if let r = Args.nonEmpty(a, "ref") { let el = try get(r); return Root(el: el, pid: AX.pid(el), fresh: false) }
    if Args.has(a, "element") { let (el, _) = try AppState.element(a); return Root(el: el, pid: AX.pid(el), fresh: false) }
    if Args.has(a, "handle") || Args.nonEmpty(a, "title") != nil {
      let w = try Wins.find(a)
      let fresh = AX.enableManual(w.pid)
      let el = try Wins.requireAXWindow(w)
      return Root(el: el, pid: w.pid, fresh: fresh)
    }
    let pid: pid_t
    if let app = a["app"], !(app is NSNull) {
      pid = try Wins.resolveApp(app).pid
    } else if let fa = AX.element(AX.systemWide, kAXFocusedApplicationAttribute), let p = AX.pid(fa) {
      pid = p
    } else if let p = Wins.frontmostPid() {
      pid = p
    } else {
      throw PcError("WINDOW_NOT_FOUND", "no foreground app")
    }
    let fresh = AX.enableManual(pid)
    let app = AXUIElementCreateApplication(pid)
    if Args.bool(a, "menu_bar") {
      guard let mb = AX.element(app, kAXMenuBarAttribute) else { throw PcError("NOT_SUPPORTED", "app has no menu bar") }
      return Root(el: mb, pid: pid, fresh: fresh)
    }
    let win = AX.element(app, kAXFocusedWindowAttribute) ?? AX.element(app, kAXMainWindowAttribute)
      ?? Wins.axWindows(pid).first
    return Root(el: win ?? app, pid: pid, fresh: fresh)
  }

  static func sparseHint(_ r: Root, count: Int) -> String? {
    guard r.fresh, count < 8 else { return nil }
    return "accessibility tree was just enabled for this app (Electron/Chromium builds it asynchronously); retry in ~1s"
  }

  // MARK: 操作

  static func tree(_ a: JSON) throws -> JSON {
    let start = Date()
    let r = try root(a)
    let interactiveOnly = Args.bool(a, "interactive_only")
    let w = try walk(r.el, maxDepth: Args.int(a, "max_depth", 30), maxNodes: Args.int(a, "max_nodes", 400),
                     budgetMs: Args.int(a, "timeout_ms", 6000), offscreen: Args.bool(a, "include_offscreen"))
    var list: [JSON] = []
    for n in w.nodes {
      let c = caps(n.info)
      if interactiveOnly && n.depth > 0 && !interactive(n.info, c) { continue }
      list.append(describe(n.info, depth: n.depth, caps: c))
    }
    var res: JSON = ["elements": list, "count": list.count, "scanned": w.scanned, "truncated": w.truncated,
                     "elapsed_ms": Int(Date().timeIntervalSince(start) * 1000)]
    if w.truncated {
      res["hint"] = "budget hit: narrow with ui_find, or ui_tree {ref} on a sub-element, or raise max_nodes/timeout_ms"
    }
    if let h = sparseHint(r, count: list.count) { res["hint"] = h }
    return res
  }

  static func matcher(_ a: JSON) throws -> (ElemInfo) -> Bool {
    let name = Args.nonEmpty(a, "name")?.lowercased()
    let contains = Args.nonEmpty(a, "name_contains")?.lowercased()
    let aid = Args.nonEmpty(a, "automation_id")?.lowercased()
    let type = Args.nonEmpty(a, "type")?.lowercased()
    let cls = Args.nonEmpty(a, "class")?.lowercased()
    let role = Args.nonEmpty(a, "role")?.lowercased()
    if [name, contains, aid, type, cls, role].allSatisfy({ $0 == nil }) {
      throw PcError("BAD_ARGS", "give at least one of name/name_contains/automation_id/type/class/role")
    }
    return { i in
      let n = (i.name ?? "").trimmingCharacters(in: .whitespaces).lowercased()
      if let x = name, n != x { return false }
      if let x = contains, !n.contains(x) { return false }
      if let x = aid, (i.ident ?? "").lowercased() != x { return false }
      if let x = cls, (i.subrole ?? "").lowercased() != x { return false }
      if let x = type, i.type != x { return false }
      if let x = role, i.role.lowercased() != x && i.role.lowercased() != "ax" + x { return false }
      return true
    }
  }

  static func find(_ a: JSON, maxResults: Int? = nil) throws -> JSON {
    let start = Date()
    let m = try matcher(a)
    let r = try root(a)
    let w = try walk(r.el, maxDepth: Args.int(a, "max_depth", 40), maxNodes: Args.int(a, "max_nodes", 6000),
                     budgetMs: Args.int(a, "timeout_ms", 8000), offscreen: Args.bool(a, "include_offscreen"),
                     keep: m, keepLimit: max(1, maxResults ?? Args.int(a, "max_results", 20)))
    let list = w.nodes.map { describe($0.info, depth: $0.depth) }
    var res: JSON = ["matches": list, "count": list.count, "scanned": w.scanned, "truncated": w.truncated,
                     "elapsed_ms": Int(Date().timeIntervalSince(start) * 1000)]
    if let h = sparseHint(r, count: w.scanned) { res["hint"] = h }
    return res
  }

  static func at(_ a: JSON) throws -> JSON {
    let p = try Args.point(a)
    var el: AXUIElement?
    let e = AXUIElementCopyElementAtPosition(AX.systemWide, Float(p.x), Float(p.y), &el)
    guard e == .success, let hit = el else { throw AX.fail(e, "element at (\(p.x),\(p.y))") }
    if let pid = AX.pid(hit) { AX.enableManual(pid) }
    var res: JSON = ["element": describe(try ElemInfo.fetch(hit), depth: -1)]
    var chain: [JSON] = []
    var cur = AX.element(hit, kAXParentAttribute)
    while let p = cur, chain.count < 12 {
      guard let info = try? ElemInfo.fetch(p), info.role != "AXApplication", !info.role.isEmpty else { break }
      chain.append(describe(info, depth: -1))
      cur = AX.element(p, kAXParentAttribute)
    }
    res["ancestors"] = chain
    return res
  }

  static func focused(_ a: JSON) throws -> JSON {
    guard let el = AX.element(AX.systemWide, kAXFocusedUIElementAttribute) else {
      throw PcError("AX_ERROR", "nothing has keyboard focus")
    }
    var res: JSON = ["element": describe(try ElemInfo.fetch(el), depth: -1)]
    if let w = AX.element(el, kAXWindowAttribute), let id = Wins.axWindowID(w) { res["window_handle"] = Int(id) }
    if let pid = AX.pid(el), let app = Wins.appRef(pid) { res["app"] = app.json }
    return res
  }
}
