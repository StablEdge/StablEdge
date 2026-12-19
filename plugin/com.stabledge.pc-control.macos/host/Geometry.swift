// 纯几何函数（只依赖 Foundation / CoreGraphics），宿主与 host-tests 共用。
import CoreGraphics
import Foundation

enum Geo {
  /// 与 Windows 版 host.ps1 相同的网格步长候选。
  static let niceSteps: [Int] = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000]

  /// requested 为 nil 或 <= 0：自动选最小的「图上 ≥ 90px 一格」步长；
  /// 否则用请求值，但保证图上至少 20px 一格。
  static func gridStep(scale: Double, requested: Double?) -> Int {
    guard let req = requested, req > 0 else {
      for s in niceSteps where Double(s) * scale >= 90 { return s }
      return 5000
    }
    let floorStep = Int((20.0 / max(scale, 0.0001)).rounded(.up))
    return max(Int(req.rounded()), floorStep)
  }

  /// 网格线：返回 (屏幕坐标值, 图片像素位置)。origin/length 为点，scale = 图片像素/点。
  static func gridLines(origin: Double, length: Double, step: Int, scale: Double) -> [(value: Int, pos: Int)] {
    guard step > 0, length > 0 else { return [] }
    var out: [(Int, Int)] = []
    var v = (origin / Double(step)).rounded(.up) * Double(step)
    while v < origin + length {
      out.append((Int(v), Int(((v - origin) * scale).rounded())))
      v += Double(step)
    }
    return out
  }

  /// 输出缩放：原生像素宽超过 maxWidth 时缩到 maxWidth；maxWidth <= 0 表示原生像素。
  static func outputScale(widthPoints: Double, nativeScale: Double, maxWidth: Int) -> Double {
    let native = max(nativeScale, 0.01)
    if maxWidth > 0, widthPoints * native > Double(maxWidth) { return Double(maxWidth) / widthPoints }
    return native
  }

  /// r 减去 o，返回互不重叠的矩形块（最多 4 块）。
  static func subtract(_ r: CGRect, _ o: CGRect) -> [CGRect] {
    let i = r.intersection(o)
    if i.isNull || i.width <= 0 || i.height <= 0 { return [r] }
    var out: [CGRect] = []
    if i.minY > r.minY { out.append(CGRect(x: r.minX, y: r.minY, width: r.width, height: i.minY - r.minY)) }
    if i.maxY < r.maxY { out.append(CGRect(x: r.minX, y: i.maxY, width: r.width, height: r.maxY - i.maxY)) }
    if i.minX > r.minX { out.append(CGRect(x: r.minX, y: i.minY, width: i.minX - r.minX, height: i.height)) }
    if i.maxX < r.maxX { out.append(CGRect(x: i.maxX, y: i.minY, width: r.maxX - i.maxX, height: i.height)) }
    return out
  }

  static func subtract(_ pieces: [CGRect], _ o: CGRect) -> [CGRect] {
    pieces.flatMap { subtract($0, o) }
  }

  /// 可见部分：自身矩形逐个减去上层遮挡物。
  static func visiblePieces(_ r: CGRect, occluders: [CGRect]) -> [CGRect] {
    var pieces = [r]
    for o in occluders {
      pieces = subtract(pieces, o)
      if pieces.isEmpty { break }
    }
    return pieces
  }

  static func intersect(_ pieces: [CGRect], _ clip: CGRect) -> [CGRect] {
    pieces.compactMap {
      let i = $0.intersection(clip)
      return (i.isNull || i.width <= 0 || i.height <= 0) ? nil : i
    }
  }

  /// pieces 必须互不重叠（visiblePieces 的输出满足）。
  static func area(_ pieces: [CGRect]) -> Double {
    pieces.reduce(0) { $0 + Double($1.width * $1.height) }
  }

  /// 多个块的并集：多块时逐个与 union 相减后求和，保证不重复计数。
  static func unionArea(_ rects: [CGRect]) -> Double {
    var disjoint: [CGRect] = []
    for r in rects {
      var pieces = [r]
      for d in disjoint { pieces = subtract(pieces, d) }
      disjoint.append(contentsOf: pieces)
    }
    return area(disjoint)
  }

  static func bounds(_ rects: [CGRect]) -> CGRect {
    rects.reduce(CGRect.null) { $0.union($1) }
  }

  /// 取最上、再最左的块（用于窗口框标签位置），忽略过小的块。
  static func labelAnchor(_ pieces: [CGRect], minSize: Double = 8) -> CGRect? {
    var best: CGRect?
    for p in pieces where Double(p.width) >= minSize && Double(p.height) >= minSize {
      guard let b = best else { best = p; continue }
      if p.minY < b.minY - 0.5 || (abs(p.minY - b.minY) < 0.5 && p.minX < b.minX) { best = p }
    }
    return best
  }

  /// 标签贴边：超出画布时往回推，再不小于 0。
  static func clampLabel(x: Double, y: Double, w: Double, h: Double, canvasW: Double, canvasH: Double) -> (Double, Double) {
    var lx = x, ly = y
    if lx + w > canvasW { lx = canvasW - w }
    if ly + h > canvasH { ly = canvasH - h }
    return (max(0, lx), max(0, ly))
  }

  /// macOS 没有独立客户区：按关闭按钮中心估算标题栏高度 = 2 × (按钮中心 y − 窗口上沿)。
  static func titleBarHeight(windowTop: Double, windowHeight: Double, closeButtonCenterY: Double?) -> Double {
    guard let cy = closeButtonCenterY else { return 0 }
    let h = 2 * (cy - windowTop)
    if !h.isFinite || h <= 0 { return 0 }
    return min(h, min(120, windowHeight / 2))
  }

  /// 屏幕点 → 图片像素。
  static func toImage(_ p: CGPoint, origin: CGPoint, scale: Double) -> CGPoint {
    CGPoint(x: (p.x - origin.x) * scale, y: (p.y - origin.y) * scale)
  }

  /// 图片像素 → 屏幕点。
  static func toScreen(_ p: CGPoint, origin: CGPoint, scale: Double) -> CGPoint {
    CGPoint(x: origin.x + p.x / scale, y: origin.y + p.y / scale)
  }

  /// Cocoa（左下原点）矩形 → CG 全局（左上原点）。primaryHeight 为主屏高度。
  static func cocoaToCG(_ r: CGRect, primaryHeight: Double) -> CGRect {
    CGRect(x: r.minX, y: primaryHeight - Double(r.maxY), width: r.width, height: r.height)
  }
}
