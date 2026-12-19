// pc.launch（保护清单 §42，方案 D4）：启动应用 / 用应用打开文件，不抢前台、不切桌面空间。
// NSWorkspace.openApplication / open(_:withApplicationAt:) + OpenConfiguration.activates = false（10.15+，12 可用）；
// 替代 Agent 在 shell 里 `open -a`（会激活应用并切 Space）。应用若仍自激活，由前台守卫还原并报 disturbed。
import AppKit
import Foundation

enum Launch {
  static let searchDirs: [String] = [
    "/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
    (NSHomeDirectory() as NSString).appendingPathComponent("Applications"),
  ]

  static func expand(_ p: String) -> String { (p as NSString).expandingTildeInPath }

  /// 应用：.app 路径 / bundle id / 正在运行的应用（名称、pid）/ 应用目录里的名称（含本地化显示名，如「预览」）。
  static func resolveApp(_ v: Any) throws -> URL {
    if let n = v as? NSNumber, !isBoolNumber(n) {
      if let url = onMain({ NSRunningApplication(processIdentifier: n.int32Value)?.bundleURL }) { return url }
      throw PcError("WINDOW_NOT_FOUND", "no running app with pid \(n)")
    }
    guard let raw = (v as? String)?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else {
      throw PcError("BAD_ARGS", "app must be an app name, bundle id, .app path or pid")
    }
    let path = expand(raw)
    if path.hasPrefix("/") {
      guard FileManager.default.fileExists(atPath: path) else { throw PcError("BAD_ARGS", "no such app: \(path)") }
      return URL(fileURLWithPath: path)
    }
    if raw.contains("."), !raw.lowercased().hasSuffix(".app"),
       let url = onMain({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: raw) }) {
      return url
    }
    if let a = try? Wins.resolveApp(raw), let url = onMain({ NSRunningApplication(processIdentifier: a.pid)?.bundleURL }) {
      return url
    }
    let want = raw.lowercased().hasSuffix(".app") ? String(raw.lowercased().dropLast(4)) : raw.lowercased()
    var partial: URL?
    let fm = FileManager.default
    for dir in searchDirs {
      guard let items = try? fm.contentsOfDirectory(atPath: dir) else { continue }
      for item in items where item.hasSuffix(".app") {
        let full = (dir as NSString).appendingPathComponent(item)
        let base = String(item.dropLast(4)).lowercased()
        var shown = fm.displayName(atPath: full).lowercased()
        if shown.hasSuffix(".app") { shown = String(shown.dropLast(4)) }
        if base == want || shown == want { return URL(fileURLWithPath: full) }
        if partial == nil, base.contains(want) || shown.contains(want) { partial = URL(fileURLWithPath: full) }
      }
    }
    if let p = partial { return p }
    throw PcError("WINDOW_NOT_FOUND", "no installed app matches '\(raw)' (searched \(searchDirs.joined(separator: ", ")))")
  }

  static func files(_ a: JSON) throws -> [URL] {
    var raw: [String] = []
    if let s = Args.nonEmpty(a, "file") { raw.append(s) }
    if let arr = a["files"] as? [Any] { raw += arr.compactMap { $0 as? String }.filter { !$0.isEmpty } }
    return try raw.map { s in
      if let u = URL(string: s), let scheme = u.scheme, scheme != "file", scheme.count > 1 { return u }
      let p = expand(s.hasPrefix("file://") ? (URL(string: s)?.path ?? s) : s)
      guard FileManager.default.fileExists(atPath: p) else { throw PcError("BAD_ARGS", "no such file: \(p)") }
      return URL(fileURLWithPath: p)
    }
  }

  static func run(_ a: JSON) throws -> JSON {
    let urls = try files(a)
    var appURL: URL?
    if let v = a["app"], !(v is NSNull) { appURL = try resolveApp(v) }
    if appURL == nil {
      guard let first = urls.first else { throw PcError("BAD_ARGS", "give app and / or file") }
      appURL = onMain { NSWorkspace.shared.urlForApplication(toOpen: first) }
      if appURL == nil { throw PcError("NOT_SUPPORTED", "no app is registered to open \(first.lastPathComponent)") }
    }
    guard let app = appURL else { throw PcError("BAD_ARGS", "give app and / or file") }
    let bundle = Bundle(url: app)?.bundleIdentifier
    let wasRunning: Bool = onMain {
      guard let b = bundle else { return false }
      return !NSRunningApplication.runningApplications(withBundleIdentifier: b).isEmpty
    }
    let frontBefore = Wins.frontmostPid()
    // B4：启动前已有的窗口号（所有进程、所有 Space、含最小化），之后只从新窗口里选，不回填旧窗口
    let before = Set(Wins.all().map(\.id))

    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = false
    cfg.promptsUserIfNeeded = false
    cfg.addsToRecentItems = Args.bool(a, "add_to_recents")
    if Args.bool(a, "hidden") { cfg.hides = true }
    let sem = DispatchSemaphore(value: 0)
    let box = Box<(NSRunningApplication?, Error?)>((nil, nil))
    let done: (NSRunningApplication?, Error?) -> Void = { r, e in
      box.value = (r, e)
      sem.signal()
    }
    if urls.isEmpty {
      NSWorkspace.shared.openApplication(at: app, configuration: cfg, completionHandler: done)
    } else {
      NSWorkspace.shared.open(urls, withApplicationAt: app, configuration: cfg, completionHandler: done)
    }
    if sem.wait(timeout: .now() + 20) == .timedOut {
      throw PcError("HOST_ERROR", "the app did not finish launching in 20s")
    }
    if let e = box.value.1 {
      let ns = e as NSError
      throw PcError("NOT_SUPPORTED", "launch failed: \(ns.localizedDescription) (\(ns.domain) \(ns.code))")
    }
    let running = box.value.0
    let pid = running?.processIdentifier
    Fg.touch(pid)

    // 等新窗口（最多 3 秒）：标题含文件名的优先；等不到返回 window:null + note（B4）
    let fileNames = urls.map { $0.isFileURL ? $0.path : $0.absoluteString }
    var wins: [WinInfo] = []
    var fresh: [WinInfo] = []
    if let p = pid {
      let deadline = Date().addingTimeInterval(urls.isEmpty && wasRunning ? 0.5 : 3)
      repeat {
        sleepMs(150)
        wins = Wins.list().filter { $0.pid == p }
        fresh = wins.filter { !before.contains($0.id) }
        // 给了文件：等到标题对得上的新窗口（文档窗口标题可能晚一点才到）；没给文件：有新窗口就停
        if urls.isEmpty ? !fresh.isEmpty : LaunchLogic.titleMatch(fresh.map(\.title), files: fileNames) != nil { break }
      } while Date() < deadline
    }
    var r: JSON = [
      "launched": true, "app": running?.localizedName ?? app.deletingPathExtension().lastPathComponent,
      "path": app.path, "already_running": wasRunning, "activated": false,
    ]
    if let b = bundle { r["bundle_id"] = b }
    if let p = pid { r["pid"] = Int(p) }
    if !urls.isEmpty { r["files"] = urls.map { $0.isFileURL ? $0.path : $0.absoluteString } }
    // 新窗口在前，其后是该应用原有的窗口（new:true 标出新开的）
    let ordered = fresh + wins.filter { before.contains($0.id) }
    r["windows"] = ordered.prefix(8).map { w -> JSON in
      var j = w.json
      if !before.contains(w.id) { j["new"] = true }
      return j
    }
    if let pk = LaunchLogic.pick(newTitles: fresh.map(\.title), files: fileNames) {
      let w = fresh[pk.index]
      var j: JSON = ["handle": Int(w.id), "app": w.app, "title": w.title, "state": w.state.rawValue,
                     "on_current_space": w.state == .onscreen, "ax_mapped": w.axMapped]
      if !pk.matched { j["title_matches_file"] = false }
      r["window"] = j
    } else {
      r["window"] = NSNull()
      if pid == nil {
        r["note"] = "the app did not report a process; list its windows with pc.windows"
      } else if !urls.isEmpty, let i = LaunchLogic.titleMatch(wins.map(\.title), files: fileNames) {
        // 文件本来就开着：应用只是把已有的文档窗口提了上来，没有新窗口
        r["note"] = "no new window appeared within 3s; the file seems to be open already in window \(wins[i].id) "
          + "('\(wins[i].title)'), see windows"
        r["existing_window"] = ["handle": Int(wins[i].id), "title": wins[i].title, "state": wins[i].state.rawValue]
      } else if urls.isEmpty && wasRunning {
        r["note"] = "the app was already running and opened no new window; its existing windows are in windows"
      } else {
        r["note"] = "no new window appeared within 3s (the app may still be loading, or opened the file in a tab); "
          + "call pc.windows {app} in a moment"
      }
    }
    r["front_unchanged"] = Wins.frontmostPid() == frontBefore
    return r
  }
}
