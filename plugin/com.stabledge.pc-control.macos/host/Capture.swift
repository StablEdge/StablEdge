// 截图共用部分：位图、跨屏拼接、缩放、PNG、像素读取、错误映射。
// 取图后端按变体二选一（scripts/build-pc-control-macos.mjs 传 -D，保护清单 §39）：
//   CaptureSCK.swift     ScreenCaptureKit（macOS 14 版，默认）
//   CaptureLegacy.swift  CoreGraphics 窗口合成（macOS 12 版，-D PC_HOST_MACOS12）
// 两者都实现 `Capture.rect(_:scale:displays:)` 与 `Capture.window(_:scale:)`，调用方不区分。
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum Capture {
  static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  static let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue

  static func context(_ w: Int, _ h: Int) throws -> CGContext {
    guard let ctx = CGContext(data: nil, width: max(1, w), height: max(1, h), bitsPerComponent: 8, bytesPerRow: 0,
                              space: colorSpace, bitmapInfo: bitmapInfo) else {
      throw PcError("CAPTURE_FAILED", "cannot allocate a \(w)x\(h) bitmap")
    }
    return ctx
  }

  static func mapError(_ e: Error) -> PcError {
    let ns = e as NSError
    // SCStreamErrorUserDeclined = -3801；没有授权时 SCShareableContent 也会失败
    if ns.code == -3801 || !CGPreflightScreenCaptureAccess() {
      return PcError("PERMISSION_SCREEN_RECORDING",
                     "Screen Recording is not granted to StablEdge (grant it in Settings > System > Computer control permissions; if already granted, restart StablEdge)")
    }
    return PcError("CAPTURE_FAILED", "\(ns.domain) \(ns.code): \(ns.localizedDescription)")
  }

  /// 区域与各显示器的交集（全局点）；全在屏外报 BAD_ARGS。
  static func displayParts(_ r: CGRect, _ ds: [DisplayInfo]) throws -> [(DisplayInfo, CGRect)] {
    let parts = ds.compactMap { d -> (DisplayInfo, CGRect)? in
      let sub = r.intersection(d.bounds)
      return (sub.isNull || sub.width <= 0 || sub.height <= 0) ? nil : (d, sub)
    }
    if parts.isEmpty { throw PcError("BAD_ARGS", "region \(boxArray(r)) is outside every display") }
    return parts
  }

  /// 逐屏截得的分块（图, 全局点矩形）按 scale 拼到区域 r 的画布上，屏外部分为黑；
  /// 只有一块且正好覆盖 r 时原样返回。
  static func compose(_ shots: [(CGImage, CGRect)], in r: CGRect, scale: Double) throws -> CGImage {
    let W = Int((Double(r.width) * scale).rounded()), H = Int((Double(r.height) * scale).rounded())
    if shots.count == 1, shots[0].1 == r { return shots[0].0 }
    let ctx = try context(W, H)
    ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
    ctx.interpolationQuality = .high
    for (img, sub) in shots {
      let x = Double(sub.minX - r.minX) * scale, yTop = Double(sub.minY - r.minY) * scale
      let w = Double(sub.width) * scale, h = Double(sub.height) * scale
      ctx.draw(img, in: CGRect(x: x, y: Double(H) - yTop - h, width: w, height: h))
    }
    guard let out = ctx.makeImage() else { throw PcError("CAPTURE_FAILED", "compose failed") }
    return out
  }

  static func resize(_ img: CGImage, width: Int, height: Int) throws -> CGImage {
    if img.width == width && img.height == height { return img }
    let ctx = try context(width, height)
    ctx.interpolationQuality = .high
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let out = ctx.makeImage() else { throw PcError("CAPTURE_FAILED", "resize failed") }
    return out
  }

  static func savePNG(_ img: CGImage, _ path: String) throws {
    let url = URL(fileURLWithPath: path)
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
      throw PcError("CAPTURE_FAILED", "cannot write \(path)")
    }
    CGImageDestinationAddImage(dest, img, nil)
    if !CGImageDestinationFinalize(dest) { throw PcError("CAPTURE_FAILED", "cannot write \(path)") }
  }

  /// 读像素：RGBA 8 位。
  static func pixels(_ img: CGImage, width: Int, height: Int) -> [UInt8]? {
    var buf = [UInt8](repeating: 0, count: width * height * 4)
    let info = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    let ok = buf.withUnsafeMutableBytes { p -> Bool in
      guard let ctx = CGContext(data: p.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                bytesPerRow: width * 4, space: colorSpace, bitmapInfo: info) else { return false }
      ctx.interpolationQuality = .none
      ctx.draw(img, in: CGRect(x: 0, y: 0, width: width, height: height))
      return true
    }
    return ok ? buf : nil
  }

  /// 窗口服务器单窗口合成（CGWindowListCreateImage，经 dlsym，见 SkyLight.swift）：任何桌面空间里的窗口都能截，
  /// 不切 Space（方案 4.3 实测 macOS 12）。14 版作为 ScreenCaptureKit 截不到 / 截出空白时的回退；符号缺失返回 nil。
  static func cgWindowImage(_ id: CGWindowID, scale: Double) throws -> (CGImage, CGRect)? {
    guard let c = Wins.cgWindow(id), c.bounds.width > 0, c.bounds.height > 0 else { return nil }
    guard let img = Sky.windowImage(id, nominalResolution: scale <= 1.0001), img.width > 0, img.height > 0 else {
      return nil
    }
    let w = max(1, Int((Double(c.bounds.width) * scale).rounded()))
    let h = max(1, Int((Double(c.bounds.height) * scale).rounded()))
    return (try resize(img, width: w, height: h), c.bounds)
  }

  static func windowGone(_ id: CGWindowID) -> PcError {
    PcError("WINDOW_NOT_FOUND", "window \(id) does not exist (closed?); list windows again with pc.windows")
  }

  /// 空白图检测：16×16 采样全同色（对应 Windows 版 Blank）。
  static func looksBlank(_ img: CGImage) -> Bool {
    guard let px = pixels(img, width: 16, height: 16) else { return false }
    for i in stride(from: 4, to: px.count, by: 4) {
      for c in 0..<3 where abs(Int(px[i + c]) - Int(px[c])) > 2 { return false }
    }
    return true
  }
}
