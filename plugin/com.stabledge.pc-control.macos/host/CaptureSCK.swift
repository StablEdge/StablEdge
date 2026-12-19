// ScreenCaptureKit 截图（macOS 14 版）：屏幕区域（跨屏拼接）与单窗口（desktopIndependentWindow，被遮挡也能截到）。
// 整个文件只在 14 版编译；macOS 12 版（-D PC_HOST_MACOS12）不 import ScreenCaptureKit，改用 CaptureLegacy.swift。
#if !PC_HOST_MACOS12
import CoreGraphics
import Foundation
import ScreenCaptureKit

extension Capture {
  static func shareable(onScreenOnly: Bool) throws -> SCShareableContent {
    try Guard.requireScreenRecording()
    let sem = DispatchSemaphore(value: 0)
    let box = Box<(SCShareableContent?, Error?)>((nil, nil))
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: onScreenOnly) { c, e in
      box.value = (c, e)
      sem.signal()
    }
    if sem.wait(timeout: .now() + 8) == .timedOut { throw PcError("CAPTURE_FAILED", "ScreenCaptureKit did not answer in 8s") }
    if let e = box.value.1 { throw mapError(e) }
    guard let c = box.value.0 else { throw PcError("CAPTURE_FAILED", "no shareable content") }
    return c
  }

  static func shoot(_ filter: SCContentFilter, _ cfg: SCStreamConfiguration) throws -> CGImage {
    let sem = DispatchSemaphore(value: 0)
    let box = Box<(CGImage?, Error?)>((nil, nil))
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { img, e in
      box.value = (img, e)
      sem.signal()
    }
    if sem.wait(timeout: .now() + 10) == .timedOut { throw PcError("CAPTURE_FAILED", "capture timed out") }
    if let e = box.value.1 { throw mapError(e) }
    guard let img = box.value.0 else { throw PcError("CAPTURE_FAILED", "empty capture") }
    return img
  }

  static func config(width: Int, height: Int) -> SCStreamConfiguration {
    let cfg = SCStreamConfiguration()
    cfg.width = max(1, width)
    cfg.height = max(1, height)
    cfg.showsCursor = false
    cfg.scalesToFit = true
    cfg.captureResolution = .best
    cfg.ignoreShadowsSingleWindow = true
    return cfg
  }

  /// 屏幕区域（全局点）按 scale 截取；跨屏时逐屏截取后拼到并集画布上，屏外部分为黑。
  static func rect(_ r: CGRect, scale: Double, displays ds: [DisplayInfo]) throws -> CGImage {
    let content = try shareable(onScreenOnly: true)
    let parts = try displayParts(r, ds)
    var shots: [(CGImage, CGRect)] = []
    for (d, sub) in parts {
      guard let scd = content.displays.first(where: { $0.displayID == d.id }) else { continue }
      // 排除本进程窗口（软件光标浮层），截图里只有真实界面
      let mine = content.windows.filter { $0.owningApplication?.processID == getpid() }
      let filter = SCContentFilter(display: scd, excludingWindows: mine)
      let cfg = config(width: Int((Double(sub.width) * scale).rounded()), height: Int((Double(sub.height) * scale).rounded()))
      cfg.sourceRect = sub.offsetBy(dx: -d.bounds.minX, dy: -d.bounds.minY)
      shots.append((try shoot(filter, cfg), sub))
    }
    return try compose(shots, in: r, scale: scale)
  }

  /// 单窗口：窗口本身的内容（不含阴影、不含上层遮挡物）。返回图与窗口框（全局点）。
  /// 首选 SCScreenshotManager（desktopIndependentWindow，含别的桌面空间）；截不到 / 截出空白时换
  /// CoreGraphics 窗口合成（dlsym 的 CGWindowListCreateImage）再试（§42，方案 4.3 / D3），都不行才报错。
  static func window(_ id: CGWindowID, scale: Double) throws -> (CGImage, CGRect) {
    try Guard.requireScreenRecording()
    var sck: (CGImage, CGRect)?
    var sckError: PcError?
    do {
      let content = try shareable(onScreenOnly: false)
      if let scw = content.windows.first(where: { $0.windowID == id }) {
        let f = scw.frame
        let filter = SCContentFilter(desktopIndependentWindow: scw)
        let cfg = config(width: Int((Double(f.width) * scale).rounded()), height: Int((Double(f.height) * scale).rounded()))
        sck = (try shoot(filter, cfg), f)
      }
    } catch let e as PcError {
      if e.code == "PERMISSION_SCREEN_RECORDING" { throw e }
      sckError = e
    }
    if let s = sck, !looksBlank(s.0) { return s }
    if let cg = try cgWindowImage(id, scale: scale), sck == nil || !looksBlank(cg.0) { return cg }
    if let s = sck { return s }
    if Wins.cgWindow(id) == nil { throw windowGone(id) }
    throw sckError ?? PcError("CAPTURE_FAILED", "window \(id) could not be captured (ScreenCaptureKit and CoreGraphics both failed)")
  }
}
#endif
