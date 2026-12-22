// 显示器：CGDisplay 全局点坐标 + backingScale；按 x 从左到右编号。
import AppKit
import CoreGraphics
import Foundation

struct DisplayInfo {
  let index: Int
  let id: CGDirectDisplayID
  let bounds: CGRect
  let scale: Double
  let pixels: (Int, Int)
  let primary: Bool
  let name: String

  var json: JSON {
    [
      "index": index, "id": Int(id), "name": name, "primary": primary,
      "box": boxArray(bounds), "scale": scale, "pixels": [pixels.0, pixels.1],
    ]
  }
}

enum Displays {
  static func list() -> [DisplayInfo] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    let names: [CGDirectDisplayID: String] = onMain {
      var m: [CGDirectDisplayID: String] = [:]
      for s in NSScreen.screens {
        if let n = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
          m[n.uint32Value] = s.localizedName
        }
      }
      return m
    }
    let main = CGMainDisplayID()
    var raw: [(CGDirectDisplayID, CGRect, Double, (Int, Int))] = []
    for id in ids.prefix(Int(count)) {
      let b = CGDisplayBounds(id)
      let mode = CGDisplayCopyDisplayMode(id)
      let pw = mode?.pixelWidth ?? CGDisplayPixelsWide(id)
      let ph = mode?.pixelHeight ?? CGDisplayPixelsHigh(id)
      let scale = b.width > 0 ? Double(pw) / Double(b.width) : 1
      raw.append((id, b, scale, (pw, ph)))
    }
    raw.sort { ($0.1.minX, $0.1.minY) < ($1.1.minX, $1.1.minY) }
    return raw.enumerated().map { i, d in
      DisplayInfo(index: i, id: d.0, bounds: d.1, scale: d.2, pixels: d.3,
                  primary: d.0 == main, name: names[d.0] ?? "Display \(d.0)")
    }
  }

  static func union(_ ds: [DisplayInfo]? = nil) -> CGRect {
    Geo.bounds((ds ?? list()).map(\.bounds))
  }

  static func primary(_ ds: [DisplayInfo]) -> DisplayInfo? {
    ds.first(where: \.primary) ?? ds.first
  }

  /// 包含该点的显示器；都不含时取最近的。
  static func containing(_ p: CGPoint, _ ds: [DisplayInfo]) -> DisplayInfo? {
    if let d = ds.first(where: { $0.bounds.contains(p) }) { return d }
    return ds.min { dist($0.bounds, p) < dist($1.bounds, p) }
  }

  private static func dist(_ r: CGRect, _ p: CGPoint) -> Double {
    let dx = max(r.minX - p.x, 0, p.x - r.maxX)
    let dy = max(r.minY - p.y, 0, p.y - r.maxY)
    return Double(dx * dx + dy * dy)
  }

  /// 与矩形相交的显示器中最大的 backingScale（原生像素）。
  static func nativeScale(for rect: CGRect, _ ds: [DisplayInfo]) -> Double {
    let hits = ds.filter { $0.bounds.intersects(rect) }
    return (hits.isEmpty ? ds : hits).map(\.scale).max() ?? 1
  }

  /// 点所在屏幕的可用区域（去掉菜单栏与程序坞），CG 全局坐标。
  static func visibleFrame(containing p: CGPoint) -> CGRect? {
    onMain {
      let screens = NSScreen.screens
      guard let primary = screens.first else { return nil }
      let ph = Double(primary.frame.height)
      for s in screens {
        let cg = Geo.cocoaToCG(s.frame, primaryHeight: ph)
        if cg.contains(p) { return Geo.cocoaToCG(s.visibleFrame, primaryHeight: ph) }
      }
      return Geo.cocoaToCG(primary.visibleFrame, primaryHeight: ph)
    }
  }
}
