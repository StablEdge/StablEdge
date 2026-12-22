// 不打扰用户（保护清单 §42）：前台守卫。
//
// 1.0.6 起插件完全静默：宿主没有任何前台路径（不移动真实鼠标、不往 HID 事件流发事件、不激活应用 / 窗口、
// 不切桌面空间），后台做不到的一律 BACKGROUND_UNAVAILABLE，没有前台策略 / confirm_foreground / pc.policy。
//
// 前台守卫：会动别的应用的操作前后各采样一次前台应用、当前桌面空间（SLSGetActiveSpace，拿不到就不判断）、
// 鼠标位置；后台事件意外让被操作的应用自己激活时把前台还给用户，并在结果附 disturbed。
// 这里的 restoreFront 是宿主里唯一会改前台的代码，只用来把前台还给操作前的应用（守护测试白名单）。
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

enum Fg {
  // MARK: 用户输入

  /// 本宿主最后一次投递键鼠事件的时间（若投递事件也计入 HID 空闲计时，据此排除）。
  private static var lastOwnInput: Date?

  static func noteOwnInput() { lastOwnInput = Date() }

  static func secondsSinceInput() -> Double {
    guard let any = CGEventType(rawValue: ~0) else { return .infinity }
    return CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: any)
  }

  /// start 之后是否有真实（不是本宿主发的）键鼠输入。
  static func userInput(since start: Date) -> Bool {
    SilentLogic.userInputDuring(secondsSinceInput: secondsSinceInput(), elapsed: Date().timeIntervalSince(start),
                                secondsSinceOwnInput: lastOwnInput.map { Date().timeIntervalSince($0) })
  }

  // MARK: 单次调用上下文

  final class Ctx {
    let op: String
    let start = Date()
    let front: pid_t?
    let mouse: CGPoint
    let space: UInt64?
    var touched = Set<pid_t>()

    init(op: String) {
      self.op = op
      front = Wins.frontmostPid()
      mouse = Input.location()
      space = Sky.activeSpace()
    }
  }

  /// 宿主命令在单一串行队列执行，同一时刻只有一个上下文。
  private(set) static var ctx: Ctx?

  /// 记下本次操作过的应用：它在操作后跑到前台 = 被我们的后台事件激活，要还给用户。
  static func touch(_ pid: pid_t?) {
    if let p = pid { ctx?.touched.insert(p) }
  }

  // MARK: 守卫

  /// 需要守卫的调用：会动别的应用的操作 + 启动应用。
  static func guarded(_ op: String, _ a: JSON) -> Bool {
    controlsComputer(op, a) || op == "launch"
  }

  static func run(_ op: String, _ a: JSON, _ body: () throws -> JSON) throws -> JSON {
    guard guarded(op, a) else { return try body() }
    let c = Ctx(op: op)
    ctx = c
    defer { ctx = nil }
    do {
      var r = try body()
      for (k, v) in settle(c) { r[k] = v }
      return r
    } catch var e as PcError {
      let extra = settle(c)
      if !extra.isEmpty {
        var d = e.data ?? [:]
        for (k, v) in extra { d[k] = v }
        e.data = d
      }
      throw e
    }
  }

  private static func moved(_ a: CGPoint, _ b: CGPoint) -> Bool { abs(a.x - b.x) > 1 || abs(a.y - b.y) > 1 }

  /// 操作后对比，按 SilentLogic.guardPlan 还原前台；返回要合并进结果的字段。
  static func settle(_ c: Ctx) -> JSON {
    var front = Wins.frontmostPid()
    var mouse = Input.location()
    var space = Sky.activeSpace()
    // 被操作的应用自激活（菜单动作等）往往晚几十毫秒：暂未变化时再看一次
    if front == c.front, !moved(mouse, c.mouse) {
      sleepMs(120)
      front = Wins.frontmostPid()
      mouse = Input.location()
      space = Sky.activeSpace()
    }
    let frontChanged = c.front != nil && front != nil && front != c.front
    let cursorMoved = moved(mouse, c.mouse)
    let spaceChanged = c.space != nil && space != nil && space != c.space
    let byUser = userInput(since: c.start)
    let plan = SilentLogic.guardPlan(
      frontChanged: frontChanged, newFrontTouched: front.map { c.touched.contains($0) } ?? false,
      cursorMoved: cursorMoved, spaceChanged: spaceChanged, userInputDuringOp: byUser)
    guard plan.reportDisturbed else { return [:] }
    // 应用自己挪了鼠标：宿主不移动真实鼠标，不还原，restored 为 false
    var restored = !(cursorMoved && !byUser)
    if plan.restoreFront, let p = c.front { restored = restoreFront(p) && restored }
    var d: JSON = [
      "front_changed": frontChanged, "space_changed": spaceChanged, "cursor_moved": cursorMoved, "restored": restored,
    ]
    if plan.restoreFront, let p = c.front, let app = Wins.appRef(p) { d["returned_to"] = app.name }
    return ["disturbed": d]
  }

  /// 把前台还给操作前的应用 pid：AX 设应用 AXFrontmost，不行再 NSRunningApplication.activate。
  /// 只在守卫发现被操作的应用自己抢了前台时调用（宿主唯一允许的改前台调用）。
  @discardableResult
  static func restoreFront(_ pid: pid_t) -> Bool {
    if Wins.frontmostPid() == pid { return true }
    AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    for _ in 0..<6 {
      sleepMs(50)
      if Wins.frontmostPid() == pid { return true }
    }
    if let r: NSRunningApplication = onMain({ NSRunningApplication(processIdentifier: pid) }) {
      _ = onMain { () -> Bool in
        #if PC_HOST_MACOS12
        if #available(macOS 14.0, *) { return r.activate() }
        return r.activate(options: [.activateIgnoringOtherApps])
        #else
        return r.activate()
        #endif
      }
      for _ in 0..<6 {
        sleepMs(50)
        if Wins.frontmostPid() == pid { return true }
      }
    }
    return Wins.frontmostPid() == pid
  }
}
