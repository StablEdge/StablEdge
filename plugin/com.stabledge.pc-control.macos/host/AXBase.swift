// AX 基础：属性读取、批量取值、角色 → Windows 同名 type、错误映射。
import ApplicationServices
import CoreGraphics
import Foundation

/// AXUIElement 作字典键：按 CFEqual / CFHash 识别同一元素。
struct AXKey: Hashable {
  let el: AXUIElement
  static func == (a: AXKey, b: AXKey) -> Bool { CFEqual(a.el, b.el) }
  func hash(into h: inout Hasher) { h.combine(CFHash(el)) }
}

enum AX {
  static let systemWide = AXUIElementCreateSystemWide()

  // MARK: 单属性

  static func raw(_ el: AXUIElement, _ name: String) -> (CFTypeRef?, AXError) {
    var v: CFTypeRef?
    let e = AXUIElementCopyAttributeValue(el, name as CFString, &v)
    return (v, e)
  }

  static func value(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    let (v, e) = raw(el, name)
    return e == .success ? v : nil
  }

  static func string(_ el: AXUIElement, _ name: String) -> String? { str(value(el, name)) }
  static func bool(_ el: AXUIElement, _ name: String) -> Bool? { (value(el, name) as? NSNumber)?.boolValue }
  static func point(_ el: AXUIElement, _ name: String) -> CGPoint? { pointOf(value(el, name)) }
  static func size(_ el: AXUIElement, _ name: String) -> CGSize? { sizeOf(value(el, name)) }

  static func element(_ el: AXUIElement, _ name: String) -> AXUIElement? { asElement(value(el, name)) }

  static func elements(_ el: AXUIElement, _ name: String) -> [AXUIElement] {
    guard let arr = value(el, name) as? [AnyObject] else { return [] }
    return arr.compactMap { asElement($0) }
  }

  static func asElement(_ v: CFTypeRef?) -> AXUIElement? {
    guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
  }

  static func str(_ v: CFTypeRef?) -> String? {
    guard let v = v else { return nil }
    if let s = v as? String { return s }
    if let a = v as? NSAttributedString { return a.string }
    if let n = v as? NSNumber { return n.stringValue }
    if let u = v as? URL { return u.absoluteString }
    return nil
  }

  static func pointOf(_ v: CFTypeRef?) -> CGPoint? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
  }

  static func sizeOf(_ v: CFTypeRef?) -> CGSize? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
  }

  static func isErrorValue(_ v: AnyObject) -> Bool {
    guard CFGetTypeID(v) == AXValueGetTypeID() else { return false }
    return AXValueGetType(v as! AXValue) == .axError
  }

  static func settable(_ el: AXUIElement, _ name: String) -> Bool {
    var b: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(el, name as CFString, &b) == .success && b.boolValue
  }

  static func actions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let arr = names as? [String] else { return [] }
    return arr
  }

  static func set(_ el: AXUIElement, _ name: String, _ v: CFTypeRef) throws {
    let e = AXUIElementSetAttributeValue(el, name as CFString, v)
    if e != .success { throw fail(e, "set \(name)") }
  }

  static func pid(_ el: AXUIElement) -> pid_t? {
    var p: pid_t = 0
    return AXUIElementGetPid(el, &p) == .success ? p : nil
  }

  /// 元素是否还活着：读 AXRole，失效返回 STALE_REF。
  static func requireAlive(_ el: AXUIElement, _ label: String) throws {
    let (_, e) = raw(el, kAXRoleAttribute)
    if e == .invalidUIElement { throw PcError("STALE_REF", "element \(label) no longer exists; take a fresh ui_find/app_state") }
    if e == .apiDisabled { throw fail(e, "read") }
  }

  // MARK: 错误映射

  static func fail(_ e: AXError, _ what: String) -> PcError {
    switch e {
    case .invalidUIElement: return PcError("STALE_REF", "\(what): element no longer exists")
    case .actionUnsupported, .attributeUnsupported, .noValue, .parameterizedAttributeUnsupported:
      return PcError("NOT_SUPPORTED", "\(what) is not supported by this element; try action=click")
    case .apiDisabled:
      return PcError("PERMISSION_ACCESSIBILITY", "Accessibility permission is not granted to StablEdge")
    case .cannotComplete: return PcError("AX_TIMEOUT", "\(what): the app did not respond (busy or showing a modal dialog)")
    case .illegalArgument: return PcError("BAD_ARGS", "\(what): illegal argument")
    case .notImplemented: return PcError("NOT_SUPPORTED", "\(what): the app does not implement accessibility")
    default: return PcError("AX_ERROR", "\(what) failed (AXError \(e.rawValue))")
    }
  }

  // MARK: Electron / Chromium

  private static var enabledPids = Set<pid_t>()
  private static let chromium: Set<String> = [
    "com.google.Chrome", "com.google.Chrome.canary", "com.microsoft.edgemac", "com.brave.Browser",
    "org.chromium.Chromium", "company.thebrowser.Browser", "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
  ]

  /// 首次访问某 pid 时打开 Electron / Chromium 的辅助功能树（异步生成，首次可能稀疏）。返回是否本次刚打开。
  @discardableResult
  static func enableManual(_ pid: pid_t) -> Bool {
    if enabledPids.contains(pid) { return false }
    enabledPids.insert(pid)
    let app = AXUIElementCreateApplication(pid)
    let r1 = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    var r2 = AXError.attributeUnsupported
    if let b = Wins.appRef(pid)?.bundle, chromium.contains(b) {
      r2 = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }
    return r1 == .success || r2 == .success
  }

  // MARK: 角色 → type

  static func typeName(role: String, subrole: String?) -> String {
    switch subrole ?? "" {
    case "AXTabButton": return "tabitem"
    case "AXSearchField", "AXSecureTextField": return "edit"
    case "AXOutlineRow": return "treeitem"
    case "AXSwitch", "AXToggle": return "checkbox"
    case "AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXStandardWindow": return "window"
    case "AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton": return "button"
    default: break
    }
    switch role {
    case "AXButton", "AXMenuButton", "AXDisclosureTriangle", "AXColorWell": return "button"
    case "AXPopUpButton", "AXComboBox": return "combobox"
    case "AXTextField", "AXTextArea", "AXDateField", "AXTimeField": return "edit"
    case "AXStaticText", "AXHeading": return "text"
    case "AXCheckBox": return "checkbox"
    case "AXRadioButton": return "radiobutton"
    case "AXTabGroup": return "tab"
    case "AXList": return "list"
    case "AXTable", "AXGrid": return "table"
    case "AXOutline", "AXBrowser": return "tree"
    case "AXRow": return "listitem"
    case "AXCell": return "dataitem"
    case "AXColumn": return "header"
    case "AXMenuBar": return "menubar"
    case "AXMenu": return "menu"
    case "AXMenuItem", "AXMenuBarItem": return "menuitem"
    case "AXLink": return "hyperlink"
    case "AXWebArea": return "document"
    case "AXWindow", "AXSheet": return "window"
    case "AXGroup", "AXRadioGroup", "AXLayoutItem": return "group"
    case "AXScrollArea", "AXSplitGroup", "AXDrawer", "AXLayoutArea", "AXMatte", "AXRuler": return "pane"
    case "AXScrollBar": return "scrollbar"
    case "AXToolbar": return "toolbar"
    case "AXSlider": return "slider"
    case "AXIncrementor", "AXStepper": return "spinner"
    case "AXImage": return "image"
    case "AXProgressIndicator", "AXBusyIndicator", "AXLevelIndicator", "AXRelevanceIndicator": return "progressbar"
    case "AXSplitter": return "separator"
    case "AXValueIndicator", "AXGrowArea", "AXHandle": return "thumb"
    case "AXApplication": return "application"
    case "AXUnknown", "": return "unknown"
    default:
      let s = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
      return s.lowercased()
    }
  }
}

// MARK: - 批量取属性

/// 一次 IPC 取齐描述所需属性（AXUIElementCopyMultipleAttributeValues），大树必需。
struct ElemInfo {
  let el: AXUIElement
  var role = ""
  var subrole: String?
  var title: String?
  var desc: String?
  var value: CFTypeRef?
  var ident: String?
  var help: String?
  var placeholder: String?
  var pos: CGPoint?
  var size: CGSize?
  var enabled: Bool?
  var focused: Bool?
  var selected: Bool?
  var expanded: Bool?
  var disclosing: Bool?
  var children: [AXUIElement] = []
  var titleUI: AXUIElement?
  var hasSelected = false
  var hasExpanded = false

  static let attrs: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
    kAXIdentifierAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXFocusedAttribute,
    kAXSelectedAttribute, kAXExpandedAttribute, kAXDisclosingAttribute, kAXHelpAttribute,
    kAXPlaceholderValueAttribute, kAXTitleUIElementAttribute, kAXChildrenAttribute,
  ]

  static func fetch(_ el: AXUIElement) throws -> ElemInfo {
    var out: CFArray?
    let e = AXUIElementCopyMultipleAttributeValues(el, attrs as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
    if e != .success { throw AX.fail(e, "read element") }
    var info = ElemInfo(el: el)
    guard let vals = out as? [AnyObject], vals.count == attrs.count else { return info }
    func v(_ i: Int) -> CFTypeRef? { AX.isErrorValue(vals[i]) ? nil : vals[i] }
    guard let role = AX.str(v(0)) else {
      // 角色都读不到：多半元素已失效
      let (_, re) = AX.raw(el, kAXRoleAttribute)
      if re == .invalidUIElement { throw AX.fail(re, "read element") }
      return info
    }
    info.role = role
    info.subrole = AX.str(v(1))
    info.title = AX.str(v(2))
    info.desc = AX.str(v(3))
    info.value = v(4)
    info.ident = AX.str(v(5))
    info.pos = AX.pointOf(v(6))
    info.size = AX.sizeOf(v(7))
    info.enabled = (v(8) as? NSNumber)?.boolValue
    info.focused = (v(9) as? NSNumber)?.boolValue
    info.hasSelected = v(10) != nil
    info.selected = (v(10) as? NSNumber)?.boolValue
    info.hasExpanded = v(11) != nil || v(12) != nil
    info.expanded = (v(11) as? NSNumber)?.boolValue
    info.disclosing = (v(12) as? NSNumber)?.boolValue
    info.help = AX.str(v(13))
    info.placeholder = AX.str(v(14))
    info.titleUI = AX.asElement(v(15))
    info.children = (v(16) as? [AnyObject])?.compactMap { AX.asElement($0) } ?? []
    return info
  }

  var type: String { AX.typeName(role: role, subrole: subrole) }
  var isSecure: Bool { subrole == "AXSecureTextField" }

  var box: CGRect? {
    guard let p = pos, let s = size, s.width > 0, s.height > 0, p.x.isFinite, p.y.isFinite else { return nil }
    return CGRect(origin: p, size: s)
  }

  var center: CGPoint? { box.map { CGPoint(x: $0.midX, y: $0.midY) } }

  /// 值的文本形式（静态文本的值作为名称，不重复给 value）。
  var valueString: String? {
    if isSecure || role == "AXHeading" { return nil }  // 标题的 AXValue 是级别
    guard let v = value else { return nil }
    if CFGetTypeID(v) == AXUIElementGetTypeID() { return nil }
    // 滚动条 / 滑块的浮点值保留 3 位，省 token
    if let n = v as? NSNumber, !isBoolNumber(n), n.doubleValue != n.doubleValue.rounded() {
      return String(format: "%.3g", n.doubleValue)
    }
    return AX.str(v)
  }

  /// name：AXTitle → AXDescription → AXTitleUIElement 的值；静态文本用 AXValue；输入框退而取占位符。
  var name: String? {
    if role == "AXStaticText", let s = valueString, !s.isEmpty { return s }
    for c in [title, desc] { if let s = c, !s.isEmpty { return s } }
    if let t = titleUI {
      if let s = AX.string(t, kAXValueAttribute) ?? AX.string(t, kAXTitleAttribute), !s.isEmpty { return s }
    }
    if type == "edit", let p = placeholder, !p.isEmpty { return p }
    switch subrole ?? "" {
    case "AXCloseButton": return "close"
    case "AXMinimizeButton": return "minimize"
    case "AXZoomButton": return "zoom"
    case "AXFullScreenButton": return "fullscreen"
    default: return nil
    }
  }

  /// toggle 状态（复选框 / 单选 / 开关的 AXValue 0/1/2）。
  var toggle: String? {
    guard ["checkbox", "radiobutton"].contains(type), let n = value as? NSNumber else { return nil }
    switch n.intValue { case 0: return "off"; case 1: return "on"; default: return "mixed" }
  }

  /// 真正可展开的角色。WebKit 给所有元素都挂 AXExpanded=false，不过滤会满屏 "collapsed"。
  static let expandableRoles: Set<String> = [
    "AXRow", "AXDisclosureTriangle", "AXComboBox", "AXPopUpButton", "AXMenuButton", "AXOutline",
  ]

  var isExpandable: Bool { ElemInfo.expandableRoles.contains(role) }

  var expandState: String? {
    guard let e = expanded ?? disclosing else { return nil }
    if e { return "expanded" }
    return isExpandable ? "collapsed" : nil
  }
}
