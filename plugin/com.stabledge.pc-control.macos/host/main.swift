// pc-host：常驻原生宿主。每行一条 JSON 命令 {id, op, args, path?}，每行一条结果
// {id, ok, result} / {id, ok:false, error:"CODE: 说明"}；协议与 Windows 版 host.ps1 一致。
// stdin 在后台线程读行，命令投递到专用串行队列顺序处理；主线程跑 RunLoop（AppKit 调用回主线程）。
import AppKit
import ApplicationServices
import Foundation

let inputOps: Set<String> = ["move", "click", "mouse_button", "drag", "scroll", "type", "key", "hotkey"]
let axOps: Set<String> = ["ui_tree", "ui_find", "ui_at", "ui_focused", "ui_action", "app_state", "focus", "window_state"]
let lockedOk: Set<String> = ["ping", "info", "permissions", "clipboard_get", "clipboard_set", "windows", "cursor"]

func info() -> JSON {
  let ds = Displays.list()
  let p = Input.location()
  var r: JSON = [
    "units": "points",
    "screen": Displays.primary(ds).map { [num($0.bounds.width), num($0.bounds.height)] } ?? [],
    "virtual": boxArray(Displays.union(ds)),
    "monitors": ds.map(\.json),
    "mouse": [num(p.x), num(p.y)],
    "permissions": Guard.permissions(),
    "screen_locked": Guard.screenLocked(),
    "background_input": Sky.status,
    "software_cursor": SoftCursor.enabled,
    // 1.0.6 起完全静默：没有前台路径、没有前台策略
    "background_only": true,
  ]
  if let fg = Wins.list().first(where: \.foreground) {
    r["active_window"] = ["handle": Int(fg.id), "title": fg.title, "app": fg.app, "pid": Int(fg.pid)]
  } else if let pid = Wins.frontmostPid(), let app = Wins.appRef(pid) {
    r["active_window"] = ["handle": 0, "title": "", "app": app.name, "pid": Int(pid)]
  }
  return r
}

func permissionsOp(_ a: JSON) throws -> JSON {
  var r = Guard.permissions()
  r["background_input"] = Sky.status
  if Args.nonEmpty(a, "open") != nil {
    // 打开系统设置会把它切到前台（1.0.6 起不做）：请用户在 StablEdge 设置里自己点授权
    throw Bg.unavailable("opening System Settings would bring it to the front; ask the user to grant the permission "
      + "in StablEdge → Settings → System → Computer control permissions")
  }
  return r
}

func clipboardGet() -> JSON {
  onMain { ["text": NSPasteboard.general.string(forType: .string) ?? ""] }
}

func clipboardSet(_ a: JSON) -> JSON {
  let t = Args.string(a, "text") ?? ""
  let ok: Bool = onMain {
    NSPasteboard.general.clearContents()
    return NSPasteboard.general.setString(t, forType: .string)
  }
  return ["length": t.count, "ok": ok]
}

/// 软件光标：默认显示，cursor:false 本次不显示。
func cursorOn(_ a: JSON) -> Bool { a["cursor"] == nil || Args.bool(a, "cursor") }

func withSecureWarning(_ r: JSON) -> JSON {
  guard Guard.secureInput() else { return r }
  var o = r
  o["warning"] = "INPUT_BLOCKED: secure keyboard entry is on (a password field or app enabled it); typed keys may be swallowed"
  o["secure_input"] = true
  return o
}

/// 会动到别的应用的操作：受「用户点了关闭」拦截，成功后刷新视觉提示（Indicator.swift）。
func isMutating(_ op: String, _ a: JSON) -> Bool {
  inputOps.contains(op) || (op == "ui_action" && (Args.string(a, "action") ?? "invoke") != "get_value")
}

func controlsComputer(_ op: String, _ a: JSON) -> Bool {
  isMutating(op, a) || op == "window_state" || op == "launch"
}

/// 结果里的目标窗口（后台投递返回 `window`），没有就看参数里的 handle。
func indicatorTarget(_ r: JSON, _ a: JSON) -> (CGWindowID?, String?) {
  let w = r["window"] as? JSON
  let handle = (w?["handle"] as? NSNumber) ?? (a["handle"] as? NSNumber)
  return (handle.map { CGWindowID($0.uint32Value) }, w?["app"] as? String)
}

func dispatch(_ op: String, _ a: JSON, path: String?) throws -> JSON {
  let mutating = isMutating(op, a)
  if !lockedOk.contains(op) { try Guard.requireUnlocked() }
  if controlsComputer(op, a) { try Indicator.guardInput() }
  if mutating {
    try Guard.failsafe()
    try Guard.requireInput()
  }
  if axOps.contains(op) { try Guard.requireAX() }
  // element（app_state 编号）与 ref（ui_find 等的 "e12"）等价（B5）
  let element = AppState.hasAddress(a)
  if element && ["click", "type", "scroll", "key", "hotkey"].contains(op) { try Guard.requireAX() }
  // 1.0.6 完全静默：mode 只认 auto / background（等价），foreground → BACKGROUND_UNAVAILABLE
  if inputOps.contains(op) || op == "ui_action" { try InputMode.validate(a) }

  switch op {
  case "ping": return ["pong": true, "pid": Int(getpid()), "version": HOST_VERSION]
  case "info": return info()
  case "permissions": return try permissionsOp(a)
  case "screenshot": return try Shot.run(a, path: path)
  case "pixel": return try Shot.pixel(a)
  case "move":
    let p = try Args.point(a)
    let t = try Bg.mouseTarget(a, point: p)
    try Bg.hover(t, at: p, cursor: cursorOn(a))
    return ["hover": [num(p.x), num(p.y)], "method": "background", "window": t.json]
  case "click":
    if element { return try AppState.click(a) }
    let b = try Input.button(Args.string(a, "button"))
    let n = Args.int(a, "clicks", 1)
    guard Args.has(a, "x") else {
      throw Bg.unavailable("a click without x/y would land at the user's real mouse pointer")
    }
    let p = try Args.point(a)
    let t = try Bg.mouseTarget(a, point: p)
    try Bg.click(t, at: p, button: b, count: n, cursor: cursorOn(a))
    return ["clicked": [num(p.x), num(p.y)], "button": b.rawValue, "clicks": n, "method": "background",
            "window": t.json]
  case "mouse_button":
    _ = try Input.button(Args.string(a, "button"))
    throw Bg.unavailable("mouse_button presses / releases the user's real mouse button")
  case "drag":
    let b = try Input.button(Args.string(a, "button"))
    let p1 = try Args.point(a, "x1", "y1"), p2 = try Args.point(a, "x2", "y2")
    // 只有后台（§42，D7）：应用内拖动（画布、滑块、列表）。窗口服务器级拖拽（拖窗口、跨应用拖放、
    // 拖选文本）后台做不到，1.0.6 起也没有前台拖动
    let t = try Bg.mouseTarget(a, point: p1)
    try Bg.drag(t, from: p1, to: p2, button: b, durationMs: Args.int(a, "duration_ms", 400))
    return ["dragged": [num(p1.x), num(p1.y), num(p2.x), num(p2.y)], "method": "background", "window": t.json]
  case "scroll":
    if element { return try AppState.scroll(a) }
    let amount = Args.int(a, "amount", 0)
    let sp: CGPoint? = try Args.has(a, "x") ? Args.point(a) : nil
    let t = try Bg.mouseTarget(a, point: sp)
    let p = sp ?? CGPoint(x: t.box.midX, y: t.box.midY)
    try Bg.scroll(t, at: p, amount: amount, horizontal: Args.bool(a, "horizontal"), cursor: cursorOn(a))
    return ["scrolled": amount, "horizontal": Args.bool(a, "horizontal"), "at": [num(p.x), num(p.y)],
            "method": "background", "window": t.json]
  case "type":
    if element { return withSecureWarning(try AppState.type(a)) }
    let t = Args.string(a, "text") ?? ""
    let target = try Bg.keyboardTarget(a)
    try Bg.withKeyboard(target) { try Input.typeText(t, delayMs: Args.int(a, "delay_ms", 5)) }
    return withSecureWarning(["typed": t.count, "method": "background", "window": target.json])
  case "key":
    guard let k = Args.nonEmpty(a, "key") else { throw PcError("BAD_ARGS", "key is required") }
    let n = Args.int(a, "times", 1)
    // 媒体键是系统级事件，后台做不到
    if Input.mediaKeys[k.lowercased()] != nil { throw Input.mediaUnavailable(k) }
    if element {
      let (t, target) = try AppState.keyTarget(a)
      let how = try Bg.withKeyboard(target) { () throws -> String in
        AppState.focusElement(t)
        return try Input.pressKey(k, times: n)
      }
      return withSecureWarning(t.echo.merging(["key": k, "times": n, "via": how, "method": "background",
                                               "window": target.json]) { $1 })
    }
    let target = try Bg.keyboardTarget(a)
    let how = try Bg.withKeyboard(target) { try Input.pressKey(k, times: n) }
    return withSecureWarning(["key": k, "times": n, "via": how, "method": "background", "window": target.json])
  case "hotkey":
    guard let keys = (a["keys"] as? [Any])?.compactMap({ $0 as? String }), !keys.isEmpty else {
      throw PcError("BAD_ARGS", "keys must be a non-empty array, e.g. [\"cmd\", \"s\"]")
    }
    var addr: AppState.Addressed?
    let target: BgTarget
    if element {
      let (t, bt) = try AppState.keyTarget(a)
      addr = t
      target = bt
    } else {
      target = try Bg.keyboardTarget(a)
    }
    var echo: JSON = addr?.echo ?? [:]
    // AppKit 只给活跃应用分发菜单快捷键：cmd+单字符 改为直接按对应菜单项
    if let (item, title) = Bg.menuItem(pid: target.pid, keys: keys) {
      // 菜单动作发给进程内 key window 的第一响应者：先让目标窗口成为 key，否则动作落空
      try Bg.primeKeyboard(target, force: true)
      if let t = addr { AppState.focusElement(t) }
      let finished = try UIAction.perform(item, "AXPress")
      echo.merge(["hotkey": keys, "method": "background", "via": "menu", "menu_item": title, "window": target.json]) { $1 }
      if !finished { echo["pending"] = true }
      return echo
    }
    try Bg.withKeyboard(target) {
      if let t = addr { AppState.focusElement(t) }
      try Input.hotkey(keys)
    }
    echo.merge(["hotkey": keys, "method": "background", "via": "key_events", "window": target.json]) { $1 }
    return withSecureWarning(echo)
  case "windows":
    let kw = Args.nonEmpty(a, "filter")?.lowercased()
    var ws = Wins.list(onscreenOnly: Args.bool(a, "onscreen_only"))
      .filter { kw == nil || $0.title.lowercased().contains(kw!) || $0.app.lowercased().contains(kw!) }
    // 目标参数也当过滤条件（B2：不静默忽略）
    if let appArg = a["app"], !(appArg is NSNull) {
      let ref = try Wins.resolveApp(appArg)
      ws = ws.filter { $0.pid == ref.pid }
    }
    if let h = Args.int(a, "handle") { ws = ws.filter { Int($0.id) == h } }
    if let t = Args.nonEmpty(a, "title")?.lowercased() { ws = ws.filter { $0.title.lowercased().contains(t) } }
    var r: JSON = ["windows": ws.map(\.json)]
    if !AXIsProcessTrusted() {
      r["note"] = "Accessibility not granted: minimized / hidden windows are not listed and windows on other desktop Spaces may be missing"
    }
    if !CGPreflightScreenCaptureAccess() && !AXIsProcessTrusted() {
      r["note"] = "neither Accessibility nor Screen Recording granted: window titles are unavailable"
    }
    return r
  case "focus":
    // 1.0.6 起只读：不把窗口切到前台、不切桌面。窗口在别的桌面空间 / 被遮挡也能直接后台操作；
    // 用户要看到它就请用户自己切过去。窗口不存在仍报 WINDOW_NOT_FOUND。
    let w = try Wins.find(a)
    var e = Bg.unavailable("pc.focus is not supported: it would bring '\(w.app)' to the front"
      + (w.state == .onscreen ? "" : " and switch the user's desktop (the window is \(w.state.rawValue))")
      + ". The window can be operated as it is (screenshot / app_state / click / type with its handle); if the user "
      + "wants to see it, ask them to switch to it themselves")
    e.data?["window"] = w.json
    throw e
  case "launch": return try Launch.run(a)
  case "window_state":
    let w = try Wins.find(a)
    Fg.touch(w.pid)
    return try Wins.setState(w, (Args.string(a, "state") ?? "").lowercased())
  case "cursor":
    if Args.has(a, "enabled") { SoftCursor.enabled = Args.bool(a, "enabled") }
    if !SoftCursor.enabled { SoftCursor.hide() }
    return ["enabled": SoftCursor.enabled]
  case "clipboard_get": return clipboardGet()
  case "clipboard_set": return clipboardSet(a)
  case "ui_tree": return try UI.tree(a)
  case "ui_find": return try UI.find(a)
  case "ui_at": return try UI.at(a)
  case "ui_focused": return try UI.focused(a)
  case "ui_action": return try UIAction.run(a)
  case "app_state": return try AppState.run(a, path: path)
  case "indicator":
    switch Args.string(a, "action") ?? "status" {
    case "reset": return Indicator.reset()
    default: return Indicator.status()
    }
  default: throw PcError("UNKNOWN_OP", op)
  }
}

func handle(_ line: String) {
  var id: Any = NSNull()
  do {
    guard let obj = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? JSON else {
      throw PcError("BAD_ARGS", "command must be a JSON object")
    }
    id = obj["id"] ?? NSNull()
    let op = obj["op"] as? String ?? ""
    // 目标参数归一化（B2）：window → handle / title，window_id / hwnd → handle，pid / bundle_id → app；
    // 方法不认的目标参数报 BAD_ARGS，绝不忽略后去截全屏 / 操作前台
    let norm = TargetArgs.normalize(obj["args"] as? JSON ?? [:])
    if let e = norm.error { throw PcError("BAD_ARGS", e) }
    let args = norm.args
    let bad = TargetArgs.unsupported(op: op, keys: Set(args.keys))
    if !bad.isEmpty {
      throw PcError("BAD_ARGS", "\(op) does not take \(bad.joined(separator: " / ")); "
        + (op == "pixel" || op == "mouse_button" ? "it works on screen coordinates only"
           : "element / ref work with click / type / scroll / key / hotkey / ui_*; windows are addressed by handle / title / app"))
    }
    let result = try Fg.run(op, args) { try dispatch(op, args, path: obj["path"] as? String) }
    if controlsComputer(op, args) {
      let (window, app) = indicatorTarget(result, args)
      Indicator.touch(window: window, app: app)
    }
    emit(["id": id, "ok": true, "result": result])
  } catch let e as PcError {
    var f: JSON = ["id": id, "ok": false, "error": e.text]
    if let d = e.data { f["data"] = d }
    emit(f)
  } catch {
    emit(["id": id, "ok": false, "error": "HOST_ERROR: \(error.localizedDescription)"])
  }
}

signal(SIGPIPE, SIG_IGN)
// 卡死的应用不能拖死宿主：系统级元素上设置的超时对所有元素生效
AXUIElementSetMessagingTimeout(AX.systemWide, 2.0)

let work = DispatchQueue(label: "com.stabledge.pc-host.work")
emit(["id": 0, "ok": true, "result": ["ready": true, "pid": Int(getpid()), "version": HOST_VERSION]])

let reader = Thread {
  while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
    work.async { handle(line) }
  }
  work.async { exit(0) }
}
reader.start()
// 软件光标浮层需要 AppKit 应用对象：accessory = 无程序坞图标、不会被激活
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.run()
