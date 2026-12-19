// SkyLight 私有接口桥（Codex Computer Use 同款后台输入通道）。
// 全部符号运行时 dlopen + dlsym 解析：缺任何一个只让后台模式不可用，宿主照常启动，
// 调用方回退前台模式（真实鼠标 / HID 事件流）。
//
// 用到的私有符号（来源：Codex SkyComputerUseService 逆向、trycua/cua-driver、iFurySt/open-computer-use）：
//   SLEventPostToPid            把 CGEvent 定向投递给进程（经活动监视器，Chromium / Catalyst 才认）
//   CGEventSetWindowLocation    给事件写窗口坐标，后台窗口才能命中
//   SLEventSetIntegerValueField 写事件字段（40 = 目标 pid，51/91/92 = 窗口号，58 = 手势编号）
//   SLPSPostEventRecordTo       向目标进程投递 248 字节事件记录：合成激活 / 指定 key window，
//                               不改变 WindowServer 的前台应用、窗口层级与指针
//   _SLPSGetFrontProcess / GetProcessForPID / CGSMainConnectionID / SLSGetWindowOwner / SLSGetConnectionPSN
//                               取进程序列号（PSN）
//   _AXUIElementGetWindow       AX 窗口元素 → CGWindowID（缺失时按标题 + 框回退匹配，保护清单 §42）
//   SLSGetActiveSpace           当前桌面空间编号，只读（前台守卫判断操作是否切走了 Space，§42）
//   SLSCopySpacesForWindows     窗口所在的桌面空间，只读（pc.windows 区分「在别的 Space」与「已 order out 的
//                               幽灵窗口」；缺失时不过滤，§42 / 1.0.6 B1）
// 另：CGWindowListCreateImage 是公开符号，但 macOS 15 SDK 起标为 obsoleted，14 版构建无法直接引用；
// 作为 ScreenCaptureKit 截不到 / 截出空白时的回退，同样经 dlsym 解析（§42）。
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

enum Sky {
  private typealias PostToPid = @convention(c) (pid_t, CGEvent) -> Void
  private typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
  private typealias SetIntField = @convention(c) (CGEvent, UInt32, Int64) -> Void
  private typealias PostRecord = @convention(c) (UnsafeRawPointer, UnsafeRawPointer) -> Int32
  private typealias GetFront = @convention(c) (UnsafeMutableRawPointer) -> Int32
  private typealias PSNForPid = @convention(c) (pid_t, UnsafeMutableRawPointer) -> Int32
  private typealias MainConn = @convention(c) () -> UInt32
  private typealias WindowOwner = @convention(c) (UInt32, UInt32, UnsafeMutablePointer<UInt32>) -> Int32
  private typealias ConnPSN = @convention(c) (UInt32, UnsafeMutableRawPointer) -> Int32
  private typealias AXGetWindow = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
  private typealias ActiveSpace = @convention(c) (UInt32) -> UInt64
  private typealias ListCreateImage = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
  private typealias SpacesForWindows = @convention(c) (UInt32, Int32, CFArray) -> Unmanaged<CFArray>?

  private static let handle: UnsafeMutableRawPointer? =
    dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY | RTLD_GLOBAL)

  private static func sym<T>(_ name: String, _: T.Type) -> T? {
    _ = handle
    guard let p = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil } // RTLD_DEFAULT
    return unsafeBitCast(p, to: T.self)
  }

  private static let postToPidFn = sym("SLEventPostToPid", PostToPid.self)
  private static let setWindowLocationFn = sym("CGEventSetWindowLocation", SetWindowLocation.self)
  private static let setIntFieldFn = sym("SLEventSetIntegerValueField", SetIntField.self)
  private static let postRecordFn = sym("SLPSPostEventRecordTo", PostRecord.self)
  private static let getFrontFn = sym("_SLPSGetFrontProcess", GetFront.self)
  private static let psnForPidFn = sym("GetProcessForPID", PSNForPid.self)
  private static let mainConnFn = sym("CGSMainConnectionID", MainConn.self)
  private static let windowOwnerFn = sym("SLSGetWindowOwner", WindowOwner.self)
  private static let connPSNFn = sym("SLSGetConnectionPSN", ConnPSN.self)
  private static let axGetWindowFn = sym("_AXUIElementGetWindow", AXGetWindow.self)
  private static let activeSpaceFn = sym("SLSGetActiveSpace", ActiveSpace.self)
  private static let listCreateImageFn = sym("CGWindowListCreateImage", ListCreateImage.self)
  private static let spacesForWindowsFn = sym("SLSCopySpacesForWindows", SpacesForWindows.self)

  /// 窗口是否在某个桌面空间里（含别的 Space / 全屏应用）；false = 已 order out 的窗口（关闭后未释放等）。
  /// 符号缺失返回 nil（调用方不过滤）。选择子 7 = 所有空间。
  static func onAnySpace(_ id: CGWindowID) -> Bool? {
    guard let f = spacesForWindowsFn, let conn = mainConnFn else { return nil }
    guard let arr = f(conn(), 7, [NSNumber(value: id)] as CFArray)?.takeRetainedValue() else { return nil }
    return CFArrayGetCount(arr) > 0
  }

  /// AX 窗口元素的窗口号；符号缺失或取不到返回 nil（调用方按标题 + 框回退匹配）。
  static func axWindowID(_ el: AXUIElement) -> CGWindowID? {
    guard let f = axGetWindowFn else { return nil }
    var id: CGWindowID = 0
    return f(el, &id) == .success && id != 0 ? id : nil
  }

  static var axWindowIDAvailable: Bool { axGetWindowFn != nil }

  /// 当前桌面空间编号；符号缺失返回 nil（守卫不判断 Space 变化）。
  static func activeSpace() -> UInt64? {
    guard let f = activeSpaceFn, let conn = mainConnFn else { return nil }
    let s = f(conn())
    return s == 0 ? nil : s
  }

  /// CGWindowListCreateImage（公开但 15 SDK 起不可直接引用）：只截一个窗口，含其它 Space 的窗口。
  static func windowImage(_ id: CGWindowID, nominalResolution: Bool) -> CGImage? {
    guard let f = listCreateImageFn else { return nil }
    // .optionIncludingWindow = 1 << 3；.boundsIgnoreFraming = 1 << 0；.bestResolution = 1 << 3，.nominalResolution = 1 << 4
    let imageOpt: UInt32 = 1 | (nominalResolution ? (1 << 4) : (1 << 3))
    return f(.null, 1 << 3, id, imageOpt)?.takeRetainedValue()
  }

  /// 后台点击 / 滚动最少需要：定向投递 + 窗口坐标。
  static var mouseAvailable: Bool { setWindowLocationFn != nil }
  /// 后台键盘（Chromium / Electron）需要能给目标进程投递事件记录。
  static var focusAvailable: Bool {
    postRecordFn != nil && (psnForPidFn != nil || (mainConnFn != nil && windowOwnerFn != nil && connPSNFn != nil))
  }

  /// 最近一次 SLPSPostEventRecordTo 的返回值（1002 = 本进程没有可用的 WindowServer 连接）。
  private(set) static var lastRecordStatus: Int32 = 0

  static var status: JSON {
    [
      "background_mouse": mouseAvailable,
      "background_keyboard": focusAvailable,
      "symbols": [
        "SLEventPostToPid": postToPidFn != nil,
        "CGEventSetWindowLocation": setWindowLocationFn != nil,
        "SLEventSetIntegerValueField": setIntFieldFn != nil,
        "SLPSPostEventRecordTo": postRecordFn != nil,
        "_SLPSGetFrontProcess": getFrontFn != nil,
        "GetProcessForPID": psnForPidFn != nil,
        "SLSGetWindowOwner": windowOwnerFn != nil,
        "_AXUIElementGetWindow": axGetWindowFn != nil,
        "SLSGetActiveSpace": activeSpaceFn != nil,
        "CGWindowListCreateImage": listCreateImageFn != nil,
        "SLSCopySpacesForWindows": spacesForWindowsFn != nil,
      ],
      "last_record_status": Int(lastRecordStatus),
    ]
  }

  // MARK: 事件

  /// 写事件字段：优先 SkyLight，退回公开 CGEventSetIntegerValueField（字段号相同）。
  static func setField(_ e: CGEvent, _ field: UInt32, _ value: Int64) {
    if let f = setIntFieldFn {
      f(e, field, value)
    } else if let cf = CGEventField(rawValue: field) {
      e.setIntegerValueField(cf, value: value)
    }
  }

  static func setWindowLocation(_ e: CGEvent, _ p: CGPoint) {
    setWindowLocationFn?(e, p)
  }

  /// 定向投递：SkyLight 优先（Chromium / Catalyst 只认它），否则公开 postToPid。
  static func post(_ e: CGEvent, to pid: pid_t, skylight: Bool = true) {
    if skylight, let f = postToPidFn { f(pid, e) } else { e.postToPid(pid) }
  }

  // MARK: 进程序列号与事件记录

  typealias PSN = [UInt8] // 8 字节

  static func psn(pid: pid_t, window: CGWindowID?) -> PSN? {
    var buf = [UInt8](repeating: 0, count: 8)
    if let w = window, let conn = mainConnFn, let owner = windowOwnerFn, let cpsn = connPSNFn {
      var ownerConn: UInt32 = 0
      if owner(conn(), w, &ownerConn) == 0, ownerConn != 0,
         buf.withUnsafeMutableBytes({ cpsn(ownerConn, $0.baseAddress!) }) == 0 {
        return buf
      }
    }
    if let f = psnForPidFn, buf.withUnsafeMutableBytes({ f(pid, $0.baseAddress!) }) == 0 { return buf }
    return nil
  }

  static func frontPSN() -> PSN? {
    guard let f = getFrontFn else { return nil }
    var buf = [UInt8](repeating: 0, count: 8)
    return buf.withUnsafeMutableBytes({ f($0.baseAddress!) }) == 0 ? buf : nil
  }

  @discardableResult
  private static func postRecord(_ psn: PSN, _ record: [UInt8]) -> Bool {
    guard let f = postRecordFn else { return false }
    let st = psn.withUnsafeBytes { p in record.withUnsafeBytes { r in f(p.baseAddress!, r.baseAddress!) } }
    lastRecordStatus = st
    return st == 0
  }

  /// 合成激活 / 撤销记录：[0x04]=0xF8，[0x08]=0x0D，窗口号小端写在 0x3C..0x3F，[0x8A] 1=激活 2=撤销。
  static func focusRecord(_ wid: CGWindowID, activate: Bool) -> [UInt8] {
    var r = [UInt8](repeating: 0, count: 0xF8)
    r[0x04] = 0xF8
    r[0x08] = 0x0D
    withUnsafeBytes(of: wid.littleEndian) { for (i, b) in $0.enumerated() { r[0x3C + i] = b } }
    r[0x8A] = activate ? 0x01 : 0x02
    return r
  }

  /// yabai window_manager_make_key_window 的记录对：[0x08] 先 0x01 后 0x02。
  static func makeKeyRecord(_ wid: CGWindowID, kind: UInt8) -> [UInt8] {
    var r = [UInt8](repeating: 0, count: 0xF8)
    r[0x04] = 0xF8
    r[0x08] = kind
    r[0x3A] = 0x10
    for i in 0x20..<0x30 { r[i] = 0xFF }
    withUnsafeBytes(of: wid.littleEndian) { for (i, b) in $0.enumerated() { r[0x3C + i] = b } }
    return r
  }

  /// 只给目标进程发「激活」记录：目标应用以为自己是活跃应用（后台点击才会被 AppKit / Chromium 处理），
  /// 用户的前台应用收不到任何记录，前台、key window、指针都不变。
  @discardableResult
  static func activateWithoutRaise(pid: pid_t, window: CGWindowID) -> Bool {
    guard let p = psn(pid: pid, window: window) else { return false }
    return postRecord(p, focusRecord(window, activate: true))
  }

  /// 让目标窗口成为该应用进程内的 key window（Chromium 页面据此认为获得焦点，才接受键盘输入）。
  @discardableResult
  static func makeKeyWindow(pid: pid_t, window: CGWindowID) -> Bool {
    guard let p = psn(pid: pid, window: window) else { return false }
    var ok = postRecord(p, focusRecord(window, activate: true))
    ok = postRecord(p, makeKeyRecord(window, kind: 0x01)) && ok
    ok = postRecord(p, makeKeyRecord(window, kind: 0x02)) && ok
    return ok
  }
}
