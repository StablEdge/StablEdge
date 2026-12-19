// CoreGraphics 截图（macOS 12 版，-D PC_HOST_MACOS12）：ScreenCaptureKit 的截图接口要 macOS 14，
// 12 / 13 上改用窗口服务器合成（CGWindowListCreateImage 系列，14 起标记弃用但 12–15 都可用）。
// 对外接口、坐标、scale 与错误码和 CaptureSCK.swift 一致：
//   rect    当前桌面空间里在屏窗口合成的区域图，排除本进程窗口（软件光标、光晕、浮条）；跨屏逐屏截取再拼接。
//   window  .optionIncludingWindow 单独合成目标窗口（被遮挡、在别的桌面空间也能截到，不切 Space，§42），
//           .boundsIgnoreFraming 不带阴影；窗口已关闭报 WINDOW_NOT_FOUND（最小化 / 隐藏由 Screenshot.swift 先拦）。
#if PC_HOST_MACOS12
import CoreGraphics
import Foundation

extension Capture {
  /// 每点多于 1 像素时按原生分辨率取，否则按 1 像素 / 点取（省内存，pc.pixel 走这条）。
  static func resolution(_ scale: Double) -> CGWindowImageOption {
    scale > 1.0001 ? .bestResolution : .nominalResolution
  }

  static func emptyImage(_ what: String) -> PcError {
    mapError(NSError(domain: "CGWindowListCreateImage", code: -1,
                     userInfo: [NSLocalizedDescriptionKey: "\(what) returned no image"]))
  }

  /// 当前桌面空间里的在屏窗口（前 → 后），去掉本进程的窗口；本进程没有在屏窗口时返回 nil。
  static func onscreenWindowsExcludingSelf() -> [CGWindowID]? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
      return nil
    }
    let me = getpid()
    var ids: [CGWindowID] = []
    var excluded = false
    for d in list {
      guard let n = (d[kCGWindowNumber as String] as? NSNumber)?.uint32Value, n != 0 else { continue }
      if (d[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == me {
        excluded = true
        continue
      }
      ids.append(n)
    }
    return excluded ? ids : nil
  }

  /// CGImage(windowListFromArrayScreenBounds:) 要的是「元素为 CGWindowID 数值」的 CFArray（不是 CFNumber）。
  static func windowArray(_ ids: [CGWindowID]) -> CFArray? {
    var ptrs: [UnsafeRawPointer?] = ids.map { UnsafeRawPointer(bitPattern: UInt($0)) }
    return ptrs.withUnsafeMutableBufferPointer { CFArrayCreate(kCFAllocatorDefault, $0.baseAddress, $0.count, nil) }
  }

  /// 屏幕区域（全局点）按 scale 截取；跨屏时逐屏截取后拼到并集画布上，屏外部分为黑。
  static func rect(_ r: CGRect, scale: Double, displays ds: [DisplayInfo]) throws -> CGImage {
    try Guard.requireScreenRecording()
    let parts = try displayParts(r, ds)
    // 本进程有在屏窗口（软件光标 / 光晕 / 浮条）时只合成其余窗口；没有就整屏合成。
    let others = onscreenWindowsExcludingSelf()
    let array = others.flatMap(windowArray)
    if others != nil && array == nil { throw PcError("CAPTURE_FAILED", "cannot build the window list") }
    var shots: [(CGImage, CGRect)] = []
    for (_, sub) in parts {
      let opt = resolution(scale)
      let raw: CGImage?
      if let arr = array {
        raw = CGImage(windowListFromArrayScreenBounds: sub, windowArray: arr, imageOption: opt)
      } else {
        raw = CGWindowListCreateImage(sub, .optionOnScreenOnly, kCGNullWindowID, opt)
      }
      guard let img = raw, img.width > 0, img.height > 0 else { throw emptyImage("screen capture") }
      let w = max(1, Int((Double(sub.width) * scale).rounded())), h = max(1, Int((Double(sub.height) * scale).rounded()))
      shots.append((try resize(img, width: w, height: h), sub))
    }
    return try compose(shots, in: r, scale: scale)
  }

  /// 单窗口：窗口本身的内容（不含阴影、不含上层遮挡物）。返回图与窗口框（全局点）。
  static func window(_ id: CGWindowID, scale: Double) throws -> (CGImage, CGRect) {
    try Guard.requireScreenRecording()
    // 在别的桌面空间（含全屏应用、台前调度侧栏）的窗口窗口服务器一样能合成（方案 §2 对照实验）
    guard let c = Wins.cgWindow(id) else { throw windowGone(id) }
    let f = c.bounds
    guard f.width > 0, f.height > 0 else { throw emptyImage("window capture") }
    let opt: CGWindowImageOption = [.boundsIgnoreFraming, resolution(scale)]
    guard let img = CGWindowListCreateImage(.null, .optionIncludingWindow, id, opt), img.width > 0, img.height > 0 else {
      throw emptyImage("window capture")
    }
    let w = max(1, Int((Double(f.width) * scale).rounded())), h = max(1, Int((Double(f.height) * scale).rounded()))
    return (try resize(img, width: w, height: h), f)
  }
}
#endif
