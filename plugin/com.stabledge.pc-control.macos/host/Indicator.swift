// 电脑控制视觉提示（mac 版专属，1.0.3）：Agent 后台操作时
// - 目标窗口外沿一圈「呼吸」的蓝色光晕（不接收鼠标、不进截图，层级紧贴目标窗口之上：用户把别的
//   窗口拖到上面时光晕也一起被挡住，不会盖在用户正在用的窗口上）；
// - 屏幕顶部居中一条小浮条「StablEdge 正在后台操作 xxx」+ 关闭按钮。点关闭 = 本轮停止电脑控制：
//   之后的输入类操作一律返回 USER_STOPPED，直到 pc.release / 宿主轮次结束（control.turn_end）重置。
// 与 Windows 版不同：没有暂停按钮、不接管用户的鼠标和前台（后台投递不变）。
import AppKit
import QuartzCore

/// 关闭按钮：非激活浮层里第一次点击就要生效（不先把窗口变成 key）。
private final class FirstMouseButton: NSButton {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private final class CloseTarget: NSObject {
  @objc func close(_ sender: Any?) { Indicator.userClosed() }
}

enum Indicator {
  /// PC_CONTROL_INDICATOR=0 关闭视觉提示（关闭按钮也随之没有）。
  static let enabled = ProcessInfo.processInfo.environment["PC_CONTROL_INDICATOR"] != "0"
  /// 最后一次操作后多久自动收起（兜底：宿主没发轮次结束、Agent 也没调 pc.release）。
  static let idleHideSeconds = 25.0
  static let followInterval = 0.4

  // 跨线程状态（工作线程读、主线程写）
  private static let lock = NSLock()
  private static var stoppedFlag = false

  static var stopped: Bool {
    lock.lock(); defer { lock.unlock() }
    return stoppedFlag
  }

  private static func setStopped(_ v: Bool) {
    lock.lock(); stoppedFlag = v; lock.unlock()
  }

  /// 输入类操作执行前调用：用户点过关闭就拒绝。
  static func guardInput() throws {
    if stopped {
      throw PcError("USER_STOPPED",
                    "the user clicked Close on the computer-control bar: stop operating the computer in this turn, "
                    + "reply to the user with what was done so far, and wait for a new request")
    }
  }

  /// 输入类操作成功后调用：显示 / 刷新光晕与浮条。
  static func touch(window: CGWindowID?, app: String?) {
    guard enabled, !stopped else { return }
    DispatchQueue.main.async { show(window: window, app: app) }
  }

  /// pc.release / control.turn_end：收起并清除「已关闭」状态。
  static func reset() -> JSON {
    let was = stopped
    setStopped(false)
    DispatchQueue.main.async { hideAll() }
    return ["reset": true, "was_stopped": was]
  }

  static func status() -> JSON { ["enabled": enabled, "stopped": stopped] }

  // MARK: 主线程

  private static var glow: NSPanel?
  private static var glowLayer: CAShapeLayer?
  private static var bar: NSPanel?
  private static var barLabel: NSTextField?
  private static var target: CGWindowID?
  private static var appName: String?
  private static var followTimer: Timer?
  private static var hideItem: DispatchWorkItem?
  private static let closeTarget = CloseTarget()

  private static let zh = (Locale.preferredLanguages.first ?? "").hasPrefix("zh")
  static let inset: CGFloat = 6
  static let radius: CGFloat = 12

  static func userClosed() {
    setStopped(true)
    hideAll()
    SoftCursor.hide()
  }

  private static func primaryHeight() -> CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

  /// CG（左上原点，主屏）→ Cocoa（左下原点）。
  private static func cocoa(_ r: CGRect) -> NSRect {
    NSRect(x: r.minX, y: primaryHeight() - r.maxY, width: r.width, height: r.height)
  }

  private static func windowBounds(_ id: CGWindowID) -> CGRect? {
    guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
          let d = list.first,
          (d[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false,
          let bd = d[kCGWindowBounds as String] as? NSDictionary,
          let b = CGRect(dictionaryRepresentation: bd as CFDictionary)
    else { return nil }
    return b
  }

  private static func show(window: CGWindowID?, app: String?) {
    if let w = window { target = w }
    if let a = app, !a.isEmpty { appName = a }
    hideItem?.cancel()
    layoutGlow()
    layoutBar()
    if followTimer == nil {
      let t = Timer(timeInterval: followInterval, repeats: true) { _ in layoutGlow() }
      RunLoop.main.add(t, forMode: .common)
      followTimer = t
    }
    let item = DispatchWorkItem { hideAll() }
    hideItem = item
    DispatchQueue.main.asyncAfter(deadline: .now() + idleHideSeconds, execute: item)
  }

  private static func hideAll() {
    hideItem?.cancel()
    hideItem = nil
    followTimer?.invalidate()
    followTimer = nil
    glow?.orderOut(nil)
    bar?.orderOut(nil)
    target = nil
    appName = nil
  }

  private static func basePanel(_ frame: NSRect, clickThrough: Bool, title: String) -> NSPanel {
    let p = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = false
    p.ignoresMouseEvents = clickThrough
    p.isReleasedWhenClosed = false
    p.hidesOnDeactivate = false
    p.becomesKeyOnlyIfNeeded = true
    p.title = title
    p.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    // 截图按 pid 排除本进程窗口；这里再声明不参与共享，双保险
    p.sharingType = .none
    return p
  }

  // MARK: 光晕

  private static func makeGlow() -> NSPanel {
    let p = basePanel(NSRect(x: 0, y: 0, width: 100, height: 100), clickThrough: true, title: "Computer Control Glow")
    let v = NSView(frame: p.contentRect(forFrameRect: p.frame))
    v.wantsLayer = true
    let border = CAShapeLayer()
    border.fillColor = nil
    border.strokeColor = NSColor.systemBlue.withAlphaComponent(0.9).cgColor
    border.lineWidth = 3
    border.shadowColor = NSColor.systemBlue.cgColor
    border.shadowOpacity = 0.9
    border.shadowRadius = 6
    border.shadowOffset = .zero
    let breathe = CABasicAnimation(keyPath: "opacity")
    breathe.fromValue = 1.0
    breathe.toValue = 0.45
    breathe.duration = 1.1
    breathe.autoreverses = true
    breathe.repeatCount = .infinity
    breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    border.add(breathe, forKey: "breathe")
    v.layer?.addSublayer(border)
    p.contentView = v
    glowLayer = border
    return p
  }

  private static func layoutGlow() {
    let p = glow ?? makeGlow()
    glow = p
    var rect: NSRect
    let level: NSWindow.Level
    if let w = target {
      guard let b = windowBounds(w) else {
        // 目标窗口最小化 / 关掉 / 切到别的桌面：光晕先收起，浮条保留
        p.orderOut(nil)
        return
      }
      rect = cocoa(b).insetBy(dx: -inset, dy: -inset)
      level = .normal
    } else {
      // 不知道目标窗口（前台模式的输入）：沿主屏可见区域一圈
      rect = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame ?? .zero
      level = .floating
    }
    if rect.isEmpty { return }
    p.setFrame(rect, display: false)
    if let layer = glowLayer {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      let bounds = CGRect(origin: .zero, size: rect.size)
      layer.frame = bounds
      layer.path = CGPath(roundedRect: bounds.insetBy(dx: inset / 2 + 1, dy: inset / 2 + 1),
                          cornerWidth: radius, cornerHeight: radius, transform: nil)
      CATransaction.commit()
    }
    p.level = level
    if let w = target {
      p.order(.above, relativeTo: Int(w))
    } else {
      p.orderFrontRegardless()
    }
  }

  // MARK: 浮条

  private static func barText() -> String {
    let name = appName ?? ""
    if zh { return name.isEmpty ? "StablEdge 正在后台操作电脑" : "StablEdge 正在后台操作「\(name)」" }
    return name.isEmpty ? "StablEdge is controlling this Mac in the background" : "StablEdge is controlling \(name) in the background"
  }

  private static func makeBar() -> NSPanel {
    let h: CGFloat = 34
    let p = basePanel(NSRect(x: 0, y: 0, width: 320, height: h), clickThrough: false, title: "Computer Control Bar")
    let fx = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 320, height: h))
    fx.material = .hudWindow
    fx.blendingMode = .behindWindow
    fx.state = .active
    fx.wantsLayer = true
    fx.layer?.cornerRadius = h / 2
    fx.layer?.masksToBounds = true
    fx.autoresizingMask = [.width, .height]

    let dot = NSView(frame: NSRect(x: 14, y: (h - 8) / 2, width: 8, height: 8))
    dot.wantsLayer = true
    dot.layer?.backgroundColor = NSColor.systemBlue.cgColor
    dot.layer?.cornerRadius = 4
    let pulse = CABasicAnimation(keyPath: "opacity")
    pulse.fromValue = 1.0
    pulse.toValue = 0.3
    pulse.duration = 0.8
    pulse.autoreverses = true
    pulse.repeatCount = .infinity
    dot.layer?.add(pulse, forKey: "pulse")
    fx.addSubview(dot)

    let label = NSTextField(labelWithString: barText())
    label.font = NSFont.systemFont(ofSize: 12.5, weight: .medium)
    label.textColor = .labelColor
    label.lineBreakMode = .byTruncatingMiddle
    label.frame = NSRect(x: 30, y: (h - 17) / 2, width: 240, height: 17)
    label.autoresizingMask = [.width]
    fx.addSubview(label)
    barLabel = label

    let button = FirstMouseButton(frame: NSRect(x: 320 - 32, y: (h - 22) / 2, width: 22, height: 22))
    button.bezelStyle = .regularSquare
    button.isBordered = false
    button.imagePosition = .imageOnly
    let closeTitle = zh ? "停止电脑控制" : "Stop computer control"
    button.image = NSImage(systemSymbolName: "xmark.circle.fill", accessibilityDescription: closeTitle)
    button.contentTintColor = .secondaryLabelColor
    button.toolTip = closeTitle
    button.setAccessibilityLabel(closeTitle)
    button.target = closeTarget
    button.action = #selector(CloseTarget.close(_:))
    button.autoresizingMask = [.minXMargin]
    fx.addSubview(button)

    p.contentView = fx
    p.level = .floating
    return p
  }

  private static func layoutBar() {
    let p = bar ?? makeBar()
    bar = p
    barLabel?.stringValue = barText()
    let textWidth = ceil(barLabel?.attributedStringValue.size().width ?? 200)
    let width = min(520, max(220, textWidth + 30 + 44))
    // 目标窗口所在屏幕的顶部居中（菜单栏下方）；不知道窗口时用主屏
    var screen = NSScreen.main ?? NSScreen.screens.first
    if let w = target, let b = windowBounds(w) {
      let c = cocoa(b)
      screen = NSScreen.screens.first { $0.frame.contains(NSPoint(x: c.midX, y: c.midY)) } ?? screen
    }
    guard let vf = screen?.visibleFrame else { return }
    let h = p.frame.height
    p.setFrame(NSRect(x: vf.midX - width / 2, y: vf.maxY - h - 8, width: width, height: h), display: true)
    p.orderFrontRegardless()
  }
}
