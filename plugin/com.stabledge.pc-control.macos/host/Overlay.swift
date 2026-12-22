// 截图叠加层：坐标网格、准星标记、窗口框（移植 host.ps1 的 Draw-Grid / Draw-Marks / Annotate）。
// CGContext 左下原点：先画底图，再翻转为 y 向下画叠加；文字翻转 textMatrix 按基线绘制。
import CoreGraphics
import CoreText
import Foundation

final class Canvas {
  let ctx: CGContext
  let W: Int
  let H: Int

  init(_ img: CGImage) throws {
    W = img.width
    H = img.height
    ctx = try Capture.context(W, H)
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
    ctx.translateBy(x: 0, y: CGFloat(H))
    ctx.scaleBy(x: 1, y: -1)
  }

  func image() throws -> CGImage {
    guard let img = ctx.makeImage() else { throw PcError("CAPTURE_FAILED", "overlay render failed") }
    return img
  }

  static func rgba(_ r: Int, _ g: Int, _ b: Int, _ a: Int = 255) -> CGColor {
    CGColor(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: CGFloat(a) / 255)
  }

  static func font(_ name: String, _ size: CGFloat) -> CTFont { CTFontCreateWithName(name as CFString, size, nil) }

  private func line(_ s: String, _ font: CTFont, _ color: CGColor) -> (CTLine, Double, Double, Double) {
    let attrs: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
    ]
    let l = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs))
    var asc: CGFloat = 0, desc: CGFloat = 0, lead: CGFloat = 0
    let w = CTLineGetTypographicBounds(l, &asc, &desc, &lead)
    return (l, w, Double(asc), Double(desc))
  }

  /// 带底色的标签，超出画布时贴边（同 Draw-Label）。
  func label(_ s: String, x: Double, y: Double, font: CTFont, fg: CGColor, bg: CGColor, pad: Double = 1) {
    let (l, w, asc, desc) = line(s, font, fg)
    let bw = w + pad * 2, bh = asc + desc + pad * 2
    let (lx, ly) = Geo.clampLabel(x: x, y: y, w: bw, h: bh, canvasW: Double(W), canvasH: Double(H))
    ctx.setFillColor(bg)
    ctx.fill(CGRect(x: lx, y: ly, width: bw, height: bh))
    ctx.saveGState()
    ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    ctx.textPosition = CGPoint(x: lx + pad, y: ly + pad + asc)
    CTLineDraw(l, ctx)
    ctx.restoreGState()
  }

  // MARK: 网格

  /// 网格线标注的是坐标（默认屏幕点）；ox/oy = 图片左上角对应的坐标。
  func grid(ox: Double, oy: Double, scale: Double, step: Int, cross: Bool) -> (Int, Int) {
    let xs = Geo.gridLines(origin: ox, length: Double(W) / scale, step: step, scale: scale)
    let ys = Geo.gridLines(origin: oy, length: Double(H) / scale, step: step, scale: scale)
    let penA = Canvas.rgba(255, 0, 200, 150), penB = Canvas.rgba(0, 0, 0, 90)
    ctx.setLineWidth(1)
    for (_, ix) in xs {
      strokeLine(penB, Double(ix) + 1.5, 0, Double(ix) + 1.5, Double(H))
      strokeLine(penA, Double(ix) + 0.5, 0, Double(ix) + 0.5, Double(H))
    }
    for (_, iy) in ys {
      strokeLine(penB, 0, Double(iy) + 1.5, Double(W), Double(iy) + 1.5)
      strokeLine(penA, 0, Double(iy) + 0.5, Double(W), Double(iy) + 0.5)
    }
    let font = Canvas.font("Menlo-Bold", 11), small = Canvas.font("Menlo-Regular", 10)
    let bg = Canvas.rgba(0, 0, 0, 200), bg2 = Canvas.rgba(0, 0, 0, 150)
    let fgX = Canvas.rgba(255, 230, 0), fgY = Canvas.rgba(0, 230, 255), fgC = Canvas.rgba(255, 255, 255)
    for (v, ix) in xs {
      label("\(v)", x: Double(ix) + 2, y: 0, font: font, fg: fgX, bg: bg)
      label("\(v)", x: Double(ix) + 2, y: Double(H), font: font, fg: fgX, bg: bg)
    }
    for (v, iy) in ys {
      label("\(v)", x: 0, y: Double(iy) + 2, font: font, fg: fgY, bg: bg)
      label("\(v)", x: Double(W), y: Double(iy) + 2, font: font, fg: fgY, bg: bg)
    }
    if cross {
      for i in stride(from: 1, to: xs.count, by: 2) {
        for j in stride(from: 1, to: ys.count, by: 2) {
          if xs[i].pos > W - 70 || ys[j].pos > H - 30 { continue }
          label("\(xs[i].value),\(ys[j].value)", x: Double(xs[i].pos) + 2, y: Double(ys[j].pos) + 2,
                font: small, fg: fgC, bg: bg2)
        }
      }
    }
    return (xs.count, ys.count)
  }

  private func strokeLine(_ c: CGColor, _ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {
    ctx.setStrokeColor(c)
    ctx.beginPath()
    ctx.move(to: CGPoint(x: x1, y: y1))
    ctx.addLine(to: CGPoint(x: x2, y: y2))
    ctx.strokePath()
  }

  // MARK: 准星

  /// marks: [[x,y], [x,y,"标签"], {x,y,label}]，坐标与网格同单位。
  func marks(_ list: [Any], ox: Double, oy: Double, scale: Double, units: String) -> [JSON] {
    let red = Canvas.rgba(255, 40, 40), halo = Canvas.rgba(255, 255, 255, 200)
    let font = Canvas.font("PingFangSC-Semibold", 12)
    var out: [JSON] = []
    for (k, m) in list.enumerated() {
      var mx = 0.0, my = 0.0, lb = "\(k + 1)"
      if let arr = m as? [Any], arr.count >= 2 {
        mx = (arr[0] as? NSNumber)?.doubleValue ?? 0
        my = (arr[1] as? NSNumber)?.doubleValue ?? 0
        if arr.count > 2, let s = arr[2] as? String ?? (arr[2] as? NSNumber)?.stringValue { lb = s }
      } else if let d = m as? JSON {
        mx = Args.double(d, "x") ?? 0
        my = Args.double(d, "y") ?? 0
        if let s = Args.string(d, "label") { lb = s }
      } else { continue }
      let ix = (mx - ox) * scale, iy = (my - oy) * scale
      let inside = ix >= 0 && iy >= 0 && ix < Double(W) && iy < Double(H)
      out.append(["label": lb, units: [num(mx), num(my)], "image": [Int(ix.rounded()), Int(iy.rounded())], "visible": inside])
      if !inside { continue }
      let r = 10.0
      for (pen, width) in [(halo, 4.0), (red, 2.0)] {
        ctx.setStrokeColor(pen)
        ctx.setLineWidth(width)
        ctx.strokeEllipse(in: CGRect(x: ix - r, y: iy - r, width: 2 * r, height: 2 * r))
        strokeLine(pen, ix - r - 6, iy, ix - 3, iy)
        strokeLine(pen, ix + 3, iy, ix + r + 6, iy)
        strokeLine(pen, ix, iy - r - 6, ix, iy - 3)
        strokeLine(pen, ix, iy + 3, ix, iy + r + 6)
      }
      ctx.setLineWidth(1)
      label("\(lb) (\(fmt(mx)),\(fmt(my)))", x: ix + r + 4, y: iy - r - 16, font: font,
            fg: Canvas.rgba(255, 255, 255), bg: Canvas.rgba(220, 30, 30, 230))
    }
    return out
  }

  private func fmt(_ v: Double) -> String { v == v.rounded() ? "\(Int(v))" : String(format: "%.1f", v) }

  // MARK: 窗口框

  static let palette: [CGColor] = [
    rgba(230, 25, 75), rgba(0, 130, 200), rgba(60, 170, 60), rgba(245, 130, 48), rgba(145, 30, 180),
    rgba(0, 150, 150), rgba(220, 40, 200), rgba(170, 110, 40), rgba(90, 90, 230), rgba(128, 0, 0),
  ]

  /// 可见部分描边，左上可见块标 "[编号] 标题"；pieces 为图片像素坐标。
  func frame(pieces: [CGRect], box: CGRect, index: Int, title: String) {
    let c = Canvas.palette[(index - 1) % Canvas.palette.count]
    ctx.saveGState()
    ctx.clip(to: pieces)
    ctx.setStrokeColor(c)
    ctx.setLineWidth(3)
    ctx.stroke(box.insetBy(dx: 1.5, dy: 1.5))
    if let best = Geo.labelAnchor(pieces) {
      let short = title.count > 40 ? String(title.prefix(39)) + "~" : title
      label("[\(index)] \(short)", x: Double(best.minX) + 3, y: Double(best.minY) + 3,
            font: Canvas.font("PingFangSC-Semibold", 12), fg: Canvas.rgba(255, 255, 255),
            bg: c.copy(alpha: 225.0 / 255) ?? c, pad: 2)
    }
    ctx.restoreGState()
  }
}

enum Annotate {
  /// 截图范围内可见的应用窗口（index 1 = 最上层）；draw 时在 canvas 上框出可见部分。
  static func windows(_ canvas: Canvas?, ox: Double, oy: Double, scale: Double, width: Int, height: Int,
                      filter: String?) -> [JSON] {
    let cap = CGRect(x: ox, y: oy, width: Double(width) / scale, height: Double(height) / scale)
    let screens = Displays.list().map(\.bounds)
    let apps = Wins.runningApps()
    let front = Wins.frontmostPid()
    var frontWin: CGWindowID?
    var covered: [CGRect] = []
    var out: [JSON] = []
    var idx = 0, z = 0
    let flt = filter?.lowercased()
    for w in Wins.onscreen() {
      let app = Wins.isAppWindow(w)
      let sys = Wins.isSystemOccluder(w)
      if !app && !sys { continue }
      z += 1
      if app {
        if frontWin == nil && w.pid == front { frontWin = w.id }
        let vis = Geo.visiblePieces(w.bounds, occluders: covered).flatMap { p in screens.flatMap { Geo.intersect([p], $0) } }
        let ratio = Geo.area(vis) / max(1, Double(w.bounds.width * w.bounds.height))
        let visCap = Geo.intersect(vis, cap)
        let name = apps[w.pid]?.name ?? w.owner
        let title = w.name.isEmpty ? name : w.name
        let pass = flt == nil || title.lowercased().contains(flt!) || name.lowercased().contains(flt!)
        if pass && Geo.area(visCap) > 0 {
          idx += 1
          var d: JSON = ["index": idx, "handle": Int(w.id), "title": title, "process": name, "pid": Int(w.pid),
                         "box": boxArray(w.bounds), "z": z, "visible_ratio": (ratio * 100).rounded() / 100]
          if w.id == frontWin { d["foreground"] = true }
          out.append(d)
          if let c = canvas {
            let toImg = { (r: CGRect) in
              CGRect(x: (Double(r.minX) - ox) * scale, y: (Double(r.minY) - oy) * scale,
                     width: Double(r.width) * scale, height: Double(r.height) * scale)
            }
            c.frame(pieces: visCap.map(toImg), box: toImg(w.bounds), index: idx, title: title)
          }
        }
      }
      covered.append(w.bounds)
    }
    return out
  }
}
