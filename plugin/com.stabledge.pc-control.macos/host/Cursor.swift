// 软件光标：后台模式下用户的真实光标不动，另画一个只给人看的光标浮层，显示 Agent 正在点哪里
// （对应 Codex 的 "Software Cursor" 窗口）。浮层不接收鼠标、不激活、不进截图，层级紧贴目标窗口之上：
// 目标窗口被用户的窗口挡住时，软件光标也一起被挡住，不会盖在用户正在用的窗口上。
import AppKit
import QuartzCore

enum SoftCursor {
  /// PC_CONTROL_CURSOR=0 关闭；运行期可用 pc.cursor {enabled:false} 切换。
  static var enabled = ProcessInfo.processInfo.environment["PC_CONTROL_CURSOR"] != "0"

  static let size: CGFloat = 72
  /// 箭头尖端在浮层内的位置（左上原点）。
  static let tip = CGPoint(x: 24, y: 24)
  static let idleHideSeconds = 4.0

  // 以下只在主线程访问
  private static var panel: NSPanel?
  private static var ring: CAShapeLayer?
  private static var current: CGPoint?
  private static var timer: Timer?
  private static var hideItem: DispatchWorkItem?

  /// 动画时长：按距离，0.12–0.4 秒。
  static func duration(from a: CGPoint?, to b: CGPoint) -> Double {
    guard let a = a else { return 0.12 }
    let d = hypot(Double(b.x - a.x), Double(b.y - a.y))
    return min(0.4, max(0.12, d / 1800))
  }

  /// 移到 p（屏幕点，左上原点），层级放在 window 之上；调用线程等动画走完再返回（主线程不阻塞）。
  static func move(to p: CGPoint, above window: CGWindowID?) {
    guard enabled else { return }
    let dur: Double = onMain {
      let d = duration(from: current, to: p)
      start(to: p, above: window, duration: d)
      return d
    }
    sleepMs(Int(dur * 1000) + 15)
  }

  /// 点击反馈：尖端处一圈扩散的波纹。
  static func pulse() {
    guard enabled else { return }
    DispatchQueue.main.async {
      guard let ring = ring else { return }
      let scale = CABasicAnimation(keyPath: "transform.scale")
      scale.fromValue = 0.3
      scale.toValue = 1.0
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = 0.9
      fade.toValue = 0.0
      let g = CAAnimationGroup()
      g.animations = [scale, fade]
      g.duration = 0.35
      g.timingFunction = CAMediaTimingFunction(name: .easeOut)
      ring.add(g, forKey: "pulse")
    }
  }

  static func hide() {
    DispatchQueue.main.async {
      timer?.invalidate()
      panel?.orderOut(nil)
      current = nil
    }
  }

  // MARK: 主线程实现

  private static func primaryHeight() -> CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

  /// 尖端屏幕点（左上原点）→ 浮层 frame 原点（Cocoa 左下原点）。
  private static func origin(for p: CGPoint) -> CGPoint {
    CGPoint(x: p.x - tip.x, y: primaryHeight() - p.y - (size - tip.y))
  }

  private static func makePanel() -> NSPanel {
    let pnl = NSPanel(contentRect: NSRect(x: 0, y: 0, width: size, height: size),
                      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    pnl.isOpaque = false
    pnl.backgroundColor = .clear
    pnl.hasShadow = false
    pnl.ignoresMouseEvents = true
    pnl.isReleasedWhenClosed = false
    pnl.hidesOnDeactivate = false
    pnl.becomesKeyOnlyIfNeeded = true
    pnl.title = "Software Cursor"
    pnl.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    // 截图（ScreenCaptureKit）按 pid 排除本进程窗口；这里再声明不参与共享，双保险
    pnl.sharingType = .none

    let v = NSView(frame: NSRect(x: 0, y: 0, width: size, height: size))
    v.wantsLayer = true
    let root = v.layer!
    root.isGeometryFlipped = true

    // 尖端处的光晕与点击波纹（蓝色，与用户的系统光标区分开）
    let halo = CAShapeLayer()
    halo.path = CGPath(ellipseIn: CGRect(x: tip.x - 11, y: tip.y - 11, width: 22, height: 22), transform: nil)
    halo.fillColor = NSColor.systemBlue.withAlphaComponent(0.22).cgColor
    root.addSublayer(halo)

    let rg = CAShapeLayer()
    rg.frame = CGRect(x: tip.x - 22, y: tip.y - 22, width: 44, height: 44)
    rg.path = CGPath(ellipseIn: CGRect(x: 1, y: 1, width: 42, height: 42), transform: nil)
    rg.fillColor = nil
    rg.strokeColor = NSColor.systemBlue.cgColor
    rg.lineWidth = 2.5
    rg.opacity = 0
    root.addSublayer(rg)
    ring = rg

    // 箭头：深灰主体 + 白边 + 阴影
    let s: CGFloat = 1.25
    let shape: [(CGFloat, CGFloat)] = [(0, 0), (0, 17), (4.2, 13.2), (7.2, 20), (9.9, 18.8), (7, 12.3), (12.6, 12.3)]
    let pts = shape.map { CGPoint(x: tip.x + $0.0 * s, y: tip.y + $0.1 * s) }
    let path = CGMutablePath()
    path.addLines(between: pts)
    path.closeSubpath()
    let arrow = CAShapeLayer()
    arrow.path = path
    arrow.fillColor = NSColor(calibratedWhite: 0.16, alpha: 0.95).cgColor
    arrow.strokeColor = NSColor.white.cgColor
    arrow.lineWidth = 1.6
    arrow.lineJoin = .round
    arrow.shadowColor = NSColor.black.cgColor
    arrow.shadowOpacity = 0.35
    arrow.shadowRadius = 2.5
    arrow.shadowOffset = CGSize(width: 0, height: 1.5)
    root.addSublayer(arrow)

    pnl.contentView = v
    return pnl
  }

  private static func place(_ pnl: NSPanel, at p: CGPoint) {
    pnl.setFrameOrigin(origin(for: p))
  }

  private static func order(_ pnl: NSPanel, above window: CGWindowID?) {
    if let w = window {
      pnl.level = .normal
      pnl.order(.above, relativeTo: Int(w))
    } else {
      pnl.level = .floating
      pnl.orderFrontRegardless()
    }
  }

  private static func start(to p: CGPoint, above window: CGWindowID?, duration: Double) {
    let pnl = panel ?? makePanel()
    panel = pnl
    hideItem?.cancel()
    timer?.invalidate()
    pnl.alphaValue = 1
    let from = current ?? p
    if current == nil { place(pnl, at: p) }
    order(pnl, above: window)
    current = p

    // 二次贝塞尔：控制点向一侧偏 12% 距离，走一条略带弧度的路径
    let mid = CGPoint(x: (from.x + p.x) / 2, y: (from.y + p.y) / 2)
    let dx = p.x - from.x, dy = p.y - from.y
    let ctrl = CGPoint(x: mid.x - dy * 0.12, y: mid.y + dx * 0.12)
    let t0 = CACurrentMediaTime()
    if hypot(dx, dy) < 1 {
      place(pnl, at: p)
    } else {
      let tm = Timer(timeInterval: 1.0 / 60, repeats: true) { t in
        let raw = min(1, (CACurrentMediaTime() - t0) / duration)
        let u = CGFloat(raw < 0.5 ? 2 * raw * raw : 1 - pow(-2 * raw + 2, 2) / 2) // easeInOutQuad
        let a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u
        place(pnl, at: CGPoint(x: a * from.x + b * ctrl.x + c * p.x, y: a * from.y + b * ctrl.y + c * p.y))
        if raw >= 1 { t.invalidate() }
      }
      RunLoop.main.add(tm, forMode: .common)
      timer = tm
    }

    let item = DispatchWorkItem {
      NSAnimationContext.runAnimationGroup({ ctx in
        ctx.duration = 0.3
        pnl.animator().alphaValue = 0
      }, completionHandler: {
        if pnl.alphaValue == 0 {
          pnl.orderOut(nil)
          current = nil
        }
      })
    }
    hideItem = item
    DispatchQueue.main.asyncAfter(deadline: .now() + idleHideSeconds, execute: item)
  }
}
