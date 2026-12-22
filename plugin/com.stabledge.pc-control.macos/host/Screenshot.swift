// pc.screenshot / pc.pixel：参数与返回字段对齐 Windows 版；坐标单位是点，scale = 图片像素 / 点。
import ApplicationServices
import CoreGraphics
import Foundation

enum Shot {
  struct Captured {
    var img: CGImage
    var box: CGRect
    var window: JSON?
    var warning: String?
  }

  /// handle（= window 数字）| title（= window 字符串）| app（该应用的前台 / 主窗口）。目标参数先经
  /// TargetArgs.normalize（B2：以前 handle 被忽略、静默截了全屏）；给了窗口目标又给 region / monitor 报 BAD_ARGS，
  /// 解析不了报 WINDOW_NOT_FOUND，绝不退化成全屏。
  static func targetWindow(_ a0: JSON) throws -> WinInfo? {
    let n = TargetArgs.normalize(a0)
    if let e = n.error { throw PcError("BAD_ARGS", e) }
    let a = n.args
    let hasTarget = Args.has(a, "handle") || Args.has(a, "title") || Args.has(a, "app")
    if hasTarget && (Args.has(a, "region") || Args.has(a, "monitor")) {
      throw PcError("BAD_ARGS", "give either a window target (handle / title / app) or region / monitor, not both")
    }
    if let h = Args.int(a, "handle") {
      guard h > 0, h <= Int(UInt32.max), let w = Wins.byId(CGWindowID(h)) else {
        throw PcError("WINDOW_NOT_FOUND", "handle \(h) does not exist (window closed?); list windows again with pc.windows")
      }
      return w
    }
    if let s = Args.nonEmpty(a, "title") { return try Wins.find(["title": s]) }
    if let app = a["app"], !(app is NSNull) { return try Wins.find(["app": app]) }
    return nil
  }

  static func occluded(_ w: WinInfo, box: CGRect) -> Bool {
    for o in Wins.onscreen() {
      if o.id == w.id { return false }
      if (Wins.isAppWindow(o) || Wins.isSystemOccluder(o)) && o.bounds.intersects(box) { return true }
    }
    return false
  }

  /// 最小化 / 隐藏 → WINDOW_MINIMIZED / WINDOW_HIDDEN（系统不保留画面）；在别的桌面空间照常截（§42）。
  static func captureWindow(_ w: WinInfo, _ a: JSON, maxWidth: Int, ds: [DisplayInfo]) throws -> Captured {
    let state = w.state
    if let e = WinLogic.captureError(state) {
      throw PcError(e.code, e.message, data: ["state": state.rawValue, "handle": Int(w.id)])
    }
    var method = (Args.nonEmpty(a, "method") ?? "auto").lowercased()
    guard ["auto", "window", "print", "screen"].contains(method) else {
      throw PcError("BAD_ARGS", "method must be auto/window/screen")
    }
    if method != "screen" { method = "window" }
    var warning: String?
    if method == "screen" && state != .onscreen {
      // 屏幕合成只有当前桌面空间的内容；不切 Space，改用窗口合成
      method = "window"
      warning = "method=screen ignored: the window is on another desktop Space; captured it with method=window instead"
    }
    let scale0 = Geo.outputScale(widthPoints: Double(w.box.width), nativeScale: Displays.nativeScale(for: w.box, ds),
                                 maxWidth: maxWidth)
    var img: CGImage
    var box = w.box
    let occ = state == .onscreen && occluded(w, box: w.box)
    if method == "screen" {
      img = try Capture.rect(box, scale: scale0, displays: ds)
      if occ { warning = "method=screen on an occluded window: other windows covering it are in the image" }
    } else {
      (img, box) = try Capture.window(w.id, scale: scale0)
      if Capture.looksBlank(img) {
        // 已经换过截图通道（ScreenCaptureKit ↔ CoreGraphics）；不建议切前台（§42 D3）
        warning = "image looks blank: this app does not render while in the background"
          + (state == .otherSpace ? " / on another desktop Space" : "")
          + "; read it with pc.app_state {screenshot:false} instead. Bringing it to the front changes the user's "
          + "screen: only with the user's consent"
      }
    }
    var client = false
    if Args.bool(a, "client") {
      var cy: Double?
      if AXIsProcessTrusted(), let el = Wins.axWindow(pid: w.pid, id: w.id, title: w.title),
         let btn = AX.element(el, kAXCloseButtonAttribute), let f = Wins.axFrame(btn) {
        cy = Double(f.midY)
      }
      let th = Geo.titleBarHeight(windowTop: Double(box.minY), windowHeight: Double(box.height), closeButtonCenterY: cy)
      if th > 0 {
        let s = Double(img.width) / Double(box.width)
        let cut = Int((th * s).rounded())
        if cut < img.height, let cropped = img.cropping(to: CGRect(x: 0, y: cut, width: img.width, height: img.height - cut)) {
          img = cropped
          box = CGRect(x: box.minX, y: box.minY + th, width: box.width, height: box.height - th)
        }
      }
      client = true
    }
    var win: JSON = [
      "handle": Int(w.id), "title": w.title, "app": w.app, "box": boxArray(box), "method": method,
      "occluded": occ, "offscreen": !Displays.union(ds).contains(box), "client": client,
      "state": state.rawValue, "on_current_space": state == .onscreen,
    ]
    if client { win["client_approx"] = true }
    return Captured(img: img, box: box, window: win, warning: warning)
  }

  static func captureArea(_ a: JSON, maxWidth: Int, ds: [DisplayInfo]) throws -> Captured {
    var rect: CGRect
    if Args.has(a, "region") {
      guard let r = Args.rect(a["region"]) else { throw PcError("BAD_ARGS", "region must be [x, y, w, h] with w, h > 0") }
      rect = r.integral
    } else if Args.string(a, "monitor")?.lowercased() == "all" {
      rect = Displays.union(ds)
    } else {
      let m: DisplayInfo?
      if let i = Args.int(a, "monitor") { m = (i >= 0 && i < ds.count) ? ds[i] : nil } else { m = Displays.primary(ds) }
      guard let d = m else { throw PcError("BAD_ARGS", "monitor index out of range (0..\(ds.count - 1))") }
      rect = d.bounds
    }
    let scale = Geo.outputScale(widthPoints: Double(rect.width), nativeScale: Displays.nativeScale(for: rect, ds),
                                maxWidth: maxWidth)
    return Captured(img: try Capture.rect(rect, scale: scale, displays: ds), box: rect, window: nil, warning: nil)
  }

  static func run(_ a: JSON, path: String?) throws -> JSON {
    guard let path = path, !path.isEmpty else { throw PcError("BAD_ARGS", "no output path (worker must provide one)") }
    try Guard.requireScreenRecording()
    let ds = Displays.list()
    let maxWidth = Args.int(a, "max_width", 0)
    let cap: Captured
    if let w = try targetWindow(a) {
      cap = try captureWindow(w, a, maxWidth: maxWidth, ds: ds)
    } else {
      cap = try captureArea(a, maxWidth: maxWidth, ds: ds)
    }
    var img = cap.img
    let box = cap.box
    // 截图结果尺寸可能与请求差 1px：以实际像素反推 scale
    let scale = Double(img.width) / Double(max(1, box.width))
    var out: JSON = [
      "path": path, "origin": [num(box.minX), num(box.minY)], "size": [img.width, img.height],
      "scale": (scale * 10000).rounded() / 10000, "units": "points",
    ]
    if let w = cap.window {
      out["window"] = w
      out["on_current_space"] = w["on_current_space"] ?? true
    }
    if let wn = cap.warning { out["warning"] = wn }

    var units = "screen"
    var lx = Double(box.minX), ly = Double(box.minY)
    if cap.window != nil && Args.string(a, "grid_units") == "window" { units = "window"; lx = 0; ly = 0 }
    let gridV = a["grid"]
    let wantGrid = gridV != nil && !(gridV is NSNull) && !(isBoolNumber(gridV!) && !Args.bool(a, "grid"))
    let marks = a["marks"] as? [Any] ?? []
    let winsV = a["windows"]
    let wantWins = cap.window == nil && winsV != nil && !(winsV is NSNull) && !(isBoolNumber(winsV!) && !Args.bool(a, "windows"))
    if (wantGrid || !marks.isEmpty || wantWins) && Args.bool(a, "with_clean") {
      let clean = (path.hasSuffix(".png") ? String(path.dropLast(4)) : path) + "-clean.png"
      try Capture.savePNG(img, clean)
      out["clean_path"] = clean
    }
    if wantGrid || !marks.isEmpty || wantWins {
      let canvas = try Canvas(img)
      if wantGrid {
        let req: Double? = isBoolNumber(gridV!) ? nil : Args.double(a, "grid")
        let step = Geo.gridStep(scale: scale, requested: req)
        let cross = Args.string(a, "grid_labels") != "edges"
        let (nx, ny) = canvas.grid(ox: lx, oy: ly, scale: scale, step: step, cross: cross)
        out["grid"] = ["step": step, "lines": [nx, ny], "labels": cross ? "edges+cross" : "edges", "units": units]
      }
      if wantWins {
        out["windows"] = Annotate.windows(canvas, ox: Double(box.minX), oy: Double(box.minY), scale: scale,
                                          width: img.width, height: img.height, filter: winsV as? String)
      }
      if !marks.isEmpty { out["marks"] = canvas.marks(marks, ox: lx, oy: ly, scale: scale, units: units) }
      img = try canvas.image()
    }
    try Capture.savePNG(img, path)
    return out
  }

  static func pixel(_ a: JSON) throws -> JSON {
    let p = try Args.point(a)
    let ds = Displays.list()
    let r = CGRect(x: p.x.rounded(.down), y: p.y.rounded(.down), width: 1, height: 1)
    let img = try Capture.rect(r, scale: 1, displays: ds)
    guard let px = Capture.pixels(img, width: 1, height: 1) else { throw PcError("CAPTURE_FAILED", "cannot read pixel") }
    return [
      "pixel": [num(p.x), num(p.y)], "rgb": [Int(px[0]), Int(px[1]), Int(px[2])],
      "hex": String(format: "#%02X%02X%02X", px[0], px[1], px[2]),
    ]
  }
}
