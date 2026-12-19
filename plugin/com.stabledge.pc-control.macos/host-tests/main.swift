// 宿主纯函数的断言测试：与 host/Geometry.swift、host/TreeText.swift、host/Silent.swift 一起编译成独立可执行文件。
// 运行：node scripts/build-pc-control-macos.mjs --test
import CoreGraphics
import Foundation

var failures = 0
var checks = 0

func check(_ cond: @autoclosure () -> Bool, _ what: String, line: Int = #line) {
  checks += 1
  if !cond() {
    failures += 1
    FileHandle.standardError.write("FAIL [line \(line)] \(what)\n".data(using: .utf8)!)
  }
}

func near(_ a: Double, _ b: Double, _ eps: Double = 1e-6) -> Bool { abs(a - b) <= eps }

// ---------- gridStep ----------
check(Geo.gridStep(scale: 1.0, requested: nil) == 100, "scale 1 → 100（≥90px 一格）")
check(Geo.gridStep(scale: 2.0, requested: nil) == 50, "Retina 原生像素 → 50")
check(Geo.gridStep(scale: 1.2698, requested: nil) == 100, "1920 宽缩放 → 100")
check(Geo.gridStep(scale: 0.5, requested: nil) == 200, "缩小一半 → 200")
check(Geo.gridStep(scale: 0.001, requested: nil) == 5000, "极小 scale 兜底 5000")
check(Geo.gridStep(scale: 1.0, requested: 50) == 50, "请求值生效")
check(Geo.gridStep(scale: 1.0, requested: 5) == 20, "请求值过密时保证图上 ≥20px")
check(Geo.gridStep(scale: 1.0, requested: 0) == 100, "requested<=0 视为自动")

// ---------- gridLines ----------
let lines = Geo.gridLines(origin: 0, length: 1512, step: 100, scale: 1.0)
check(lines.count == 16, "1512 点宽 / 100 → 16 条（0..1500）")
check(lines.first!.value == 0 && lines.first!.pos == 0, "首条在原点")
check(lines.last!.value == 1500, "末条 1500")
let off = Geo.gridLines(origin: 130, length: 300, step: 100, scale: 2.0)
check(off.map(\.value) == [200, 300, 400], "非对齐原点从下一个整步开始")
check(off.map(\.pos) == [140, 340, 540], "像素位置 = (值-原点)*scale")
let neg = Geo.gridLines(origin: -1920, length: 1920, step: 500, scale: 1.0)
check(neg.map(\.value) == [-1500, -1000, -500], "左侧副屏负坐标（不含右边界 0）")
check(Geo.gridLines(origin: 0, length: 100, step: 0, scale: 1).isEmpty, "step 0 无线")

// ---------- outputScale ----------
check(near(Geo.outputScale(widthPoints: 1512, nativeScale: 2, maxWidth: 1920), 1920.0 / 1512.0), "超宽缩到 max_width")
check(near(Geo.outputScale(widthPoints: 800, nativeScale: 2, maxWidth: 1920), 2), "不超宽保留原生")
check(near(Geo.outputScale(widthPoints: 1512, nativeScale: 2, maxWidth: 0), 2), "maxWidth 0 = 原生")

// ---------- subtract / visiblePieces / unionArea ----------
let r = CGRect(x: 0, y: 0, width: 100, height: 100)
check(Geo.subtract(r, CGRect(x: 200, y: 200, width: 10, height: 10)) == [r], "不相交原样返回")
check(Geo.subtract(r, CGRect(x: -10, y: -10, width: 200, height: 200)).isEmpty, "完全覆盖为空")
let hole = Geo.subtract(r, CGRect(x: 25, y: 25, width: 50, height: 50))
check(hole.count == 4, "中间挖洞 → 4 块")
check(near(Geo.area(hole), 10000 - 2500), "挖洞面积")
check(near(Geo.unionArea(hole), Geo.area(hole)), "互斥块的并集面积 = 面积和")
let vis = Geo.visiblePieces(r, occluders: [CGRect(x: 0, y: 0, width: 50, height: 100), CGRect(x: 40, y: 0, width: 60, height: 50)])
check(near(Geo.area(vis), 2500), "两层遮挡后剩右下 1/4")
check(near(Geo.unionArea([r, CGRect(x: 50, y: 0, width: 100, height: 100)]), 15000), "重叠矩形并集不重复计数")
check(Geo.intersect(hole, CGRect(x: 0, y: 0, width: 25, height: 25)).count == 1, "裁剪到左上角只剩一块")
check(Geo.bounds(hole) == r, "外包框")

// ---------- labelAnchor / clampLabel ----------
let anchor = Geo.labelAnchor([CGRect(x: 50, y: 10, width: 40, height: 40), CGRect(x: 10, y: 10, width: 40, height: 40),
                              CGRect(x: 0, y: 0, width: 3, height: 3)])
check(anchor == CGRect(x: 10, y: 10, width: 40, height: 40), "同一行取最左，忽略过小块")
check(Geo.labelAnchor([]) == nil, "空块无锚点")
let c1 = Geo.clampLabel(x: 990, y: 990, w: 50, h: 20, canvasW: 1000, canvasH: 1000)
check(near(c1.0, 950) && near(c1.1, 980), "超出右下边往回推")
let c2 = Geo.clampLabel(x: 10, y: 10, w: 2000, h: 20, canvasW: 1000, canvasH: 1000)
check(near(c2.0, 0), "比画布宽时贴左")

// ---------- titleBarHeight ----------
check(near(Geo.titleBarHeight(windowTop: 33, windowHeight: 800, closeButtonCenterY: 47), 28), "关闭按钮中心 → 标题栏 28")
check(near(Geo.titleBarHeight(windowTop: 0, windowHeight: 100, closeButtonCenterY: 200), 50), "上限为窗口一半")
check(Geo.titleBarHeight(windowTop: 0, windowHeight: 800, closeButtonCenterY: nil) == 0, "无关闭按钮 → 0")
check(Geo.titleBarHeight(windowTop: 50, windowHeight: 800, closeButtonCenterY: 40) == 0, "异常值 → 0")

// ---------- 坐标换算 ----------
let o = CGPoint(x: 100, y: 33)
let img = Geo.toImage(CGPoint(x: 600, y: 533), origin: o, scale: 1.2698)
let back = Geo.toScreen(img, origin: o, scale: 1.2698)
check(near(Double(back.x), 600, 1e-9) && near(Double(back.y), 533, 1e-9), "屏幕↔图片往返一致")
check(Geo.toImage(o, origin: o, scale: 2) == .zero, "原点映射到图片 (0,0)")
check(Geo.cocoaToCG(CGRect(x: 0, y: 0, width: 1512, height: 25), primaryHeight: 982) == CGRect(x: 0, y: 957, width: 1512, height: 25),
      "Cocoa 底部条 → CG 底部")
check(Geo.cocoaToCG(CGRect(x: 1512, y: 982, width: 1920, height: 1080), primaryHeight: 982).minY == -1080, "上方副屏为负 y")

// ---------- TreeText.inline / node / short ----------
check(TreeText.inline("a\nb\tc\r\nd", max: 50) == "a b c d", "换行制表折成空格")
check(TreeText.inline(String(repeating: "x", count: 10), max: 4) == "xxxx…", "超长截断加省略号")
let n = TreeText.node(id: 3, type: "edit", name: "地址", traits: ["settable", "focused"], value: "say \"hi\"",
                      help: nil, ident: "url", actions: ["AXPress", "Raise"], box: CGRect(x: 1.4, y: 2.6, width: 100, height: 20))
check(n == "3 edit 地址 (settable, focused) Value: \"say \\\"hi\\\"\" ID: url Actions: Press, Raise @[1,3,100,20]", "节点行格式：\(n)")
check(TreeText.node(id: 1, type: "button", name: "", traits: [], value: nil, help: nil, ident: nil, actions: [], box: nil) == "1 button",
      "空字段全部省略")
check(TreeText.short("5 button OK @[1,2,3,4]") == "5 button OK", "short 去坐标")
check(TreeText.short("5 button OK") == "5 button OK", "无坐标原样")

// ---------- diff ----------
let old = [TreeLine(id: 1, depth: 0, text: "1 window A"), TreeLine(id: 2, depth: 1, text: "2 button OK"),
           TreeLine(id: 3, depth: 1, text: "3 text hi")]
let new = [TreeLine(id: 1, depth: 0, text: "1 window A"), TreeLine(id: 2, depth: 1, text: "2 button OK (focused)"),
           TreeLine(id: 4, depth: 1, text: "4 text bye @[0,0,1,1]")]
let d = TreeText.diff(old: old, new: new)
check(d.added.map(\.id) == [4] && d.removed.map(\.id) == [3] && d.changed.map(\.id) == [2], "增/删/改按编号识别")
check(TreeText.diff(old: old, new: old).isEmpty, "无变化")
check(TreeText.diff(old: old, new: [TreeLine(id: 2, depth: 0, text: "2 button OK")] + [old[0], old[2]]).changed.map(\.id) == [2],
      "层级变化算 changed")
check(TreeText.renderDiff(d, new: new) == "~ 2 button OK (focused)\n+ 4 text bye @[0,0,1,1]\n- 3 text hi", "diff 渲染顺序")
check(!TreeText.preferFull(d, total: 10), "3/10 差异不切全量")
check(TreeText.preferFull(d, total: 4), "3/4 差异切全量")
check(TreeText.render([TreeLine(id: 1, depth: 0, text: "a"), TreeLine(id: 2, depth: 2, text: "b")]) == "a\n\t\tb", "缩进渲染")

// ---------- 窗口发现（Silent.swift，§42） ----------
check(WinLogic.isCandidate(layer: 0, alpha: 1, bounds: CGRect(x: 4, y: 29, width: 1332, height: 904)), "普通窗口是候选")
check(!WinLogic.isCandidate(layer: 0, alpha: 1, bounds: CGRect(x: 0, y: 0, width: 1680, height: 24)), "1680×24 无标题条过滤（T10）")
check(!WinLogic.isCandidate(layer: 0, alpha: 0, bounds: CGRect(x: 0, y: 0, width: 500, height: 500)), "全透明过滤")
check(!WinLogic.isCandidate(layer: 25, alpha: 1, bounds: CGRect(x: 0, y: 0, width: 500, height: 500)), "非 0 层过滤")
check(WinLogic.isCandidate(layer: 0, alpha: 0.5, bounds: CGRect(x: 0, y: 0, width: 50, height: 50)), "50×50 边界值保留")
check(WinLogic.state(onscreen: true, minimized: false, appHidden: false) == .onscreen, "在屏 = onscreen")
check(WinLogic.state(onscreen: false, minimized: false, appHidden: false) == .otherSpace, "不在屏、未最小化、未隐藏 = other_space")
check(WinLogic.state(onscreen: false, minimized: true, appHidden: true) == .minimized, "最小化优先于隐藏")
check(WinLogic.state(onscreen: false, minimized: false, appHidden: true) == .hidden, "应用隐藏 = hidden")
check(WinState.otherSpace.rawValue == "other_space", "state 字段取值 other_space")
let ordered = WinLogic.ordered([("m", WinState.minimized), ("o1", .otherSpace), ("s1", .onscreen), ("h", .hidden), ("s2", .onscreen),
                                ("o2", .otherSpace)], state: { $0.1 }).map(\.0)
check(ordered == ["s1", "s2", "o1", "o2", "m", "h"], "当前 Space 在前（保持 z 序），再其它 Space / 最小化 / 隐藏：\(ordered)")

// ---------- box 交叉校验（R3） ----------
let screen = [CGRect(x: 0, y: 0, width: 1680, height: 1050)]
let cgBox = CGRect(x: 4, y: 29, width: 1332, height: 904)
let rb1 = WinLogic.reconcileBox(cg: cgBox, ax: CGRect(x: 5, y: 30, width: 1332, height: 904), displays: screen)
check(rb1?.box == cgBox && rb1?.source == "cg" && rb1?.mismatch == false, "差 ≤ 2 点用 kCGWindowBounds")
let rb2 = WinLogic.reconcileBox(cg: cgBox, ax: CGRect(x: -1618, y: 29, width: 1332, height: 904), displays: screen)
check(rb2?.box == cgBox && rb2?.source == "cg" && rb2?.mismatch == true, "AX 给出 -1618 这类屏外偏移时仍用 CG（R3）")
let stage = CGRect(x: 10, y: 200, width: 160, height: 110)
let real = CGRect(x: 300, y: 80, width: 1000, height: 700)
let rb3 = WinLogic.reconcileBox(cg: stage, ax: real, displays: screen)
check(rb3?.box == real && rb3?.source == "ax", "差 > 2 点且 AX 在屏：以 AX 为准（台前调度缩略态）")
check(WinLogic.reconcileBox(cg: nil, ax: real, displays: screen)?.source == "ax", "只有 AX")
check(WinLogic.reconcileBox(cg: cgBox, ax: nil, displays: screen)?.source == "cg", "只有 CG")
check(WinLogic.reconcileBox(cg: nil, ax: nil, displays: screen) == nil, "都没有 → nil")
check(WinLogic.reconcileBox(cg: .zero, ax: nil, displays: screen) == nil, "零尺寸不算")
check(!WinLogic.plausible(CGRect(x: -1618, y: 29, width: 1332, height: 904), displays: screen), "全在屏外不可信")
check(WinLogic.plausible(CGRect(x: -1618, y: 29, width: 1332, height: 904), displays: []), "无显示器信息时不判断")

// ---------- AX ↔ 窗口号回退匹配 ----------
let cgWins: [(id: CGWindowID, title: String, frame: CGRect)] = [
  (734, "1706.03762.pdf", cgBox), (735, "", CGRect(x: 0, y: 0, width: 1680, height: 24)),
  (736, "笔记", CGRect(x: 100, y: 100, width: 600, height: 400)),
]
let m1 = WinLogic.matchAX(cg: cgWins, ax: [(title: "笔记", frame: CGRect(x: 101, y: 100, width: 600, height: 400)),
                                            (title: "1706.03762.pdf", frame: cgBox), (title: "x", frame: nil)])
check(m1 == [0: 736, 1: 734], "标题 + 框匹配：\(m1)")
let m2 = WinLogic.matchAX(cg: [(id: 9, title: "", frame: real)], ax: [(title: "无标题权限", frame: real)])
check(m2 == [0: 9], "CG 无标题（无屏幕录制）时唯一框匹配")
let m3 = WinLogic.matchAX(cg: [(id: 1, title: "", frame: real), (id: 2, title: "", frame: real)], ax: [(title: "a", frame: real)])
check(m3.isEmpty, "框相同的多个无标题窗口不猜")
let m4 = WinLogic.matchAX(cg: [(id: 1, title: "A", frame: real)], ax: [(title: "A", frame: real), (title: "A", frame: real)])
check(m4 == [0: 1], "同一窗口号不重复分配")
// B1：macOS 12 预览别的 Space 的窗口，CG 标题「sample.pdf」、AX 标题「sample.pdf – 1页」
let pdfBox = CGRect(x: 33, y: 58, width: 1126, height: 904)
let b1 = WinLogic.matchAX(cg: [(id: 734, title: "1706.03762.pdf", frame: cgBox), (id: 1002, title: "sample.pdf", frame: pdfBox)],
                          ax: [(title: "sample.pdf – 1页", frame: CGRect(x: 34, y: 57, width: 1126, height: 904))])
check(b1 == [0: 1002], "标题前缀 + 框 ±2 匹配：\(b1)")
let b1b = WinLogic.matchAX(cg: [(id: 1002, title: "sample.pdf", frame: pdfBox)],
                           ax: [(title: "sample.pdf – 1页", frame: CGRect(x: -1618, y: 29, width: 1126, height: 904))])
check(b1b == [0: 1002], "AX 位置偏移（-1618）时按尺寸 + 标题前缀匹配：\(b1b)")
let b1c = WinLogic.matchAX(cg: [(id: 1002, title: "sample.pdf", frame: pdfBox)], ax: [(title: "sample.pdf – 1页", frame: nil)])
check(b1c == [0: 1002], "AX 没有框时按唯一标题前缀匹配")
let b1d = WinLogic.matchAX(cg: [(id: 1, title: "sample.pdf", frame: pdfBox), (id: 2, title: "sample.pdf", frame: cgBox)],
                           ax: [(title: "sample.pdf – 1页", frame: nil)])
check(b1d.isEmpty, "两个同名窗口只靠标题不猜")
let b1e = WinLogic.matchAX(cg: [(id: 1, title: "Mail", frame: pdfBox)], ax: [(title: "Notes", frame: pdfBox)])
check(b1e.isEmpty, "框相同但标题不相容不匹配")
check(WinLogic.titleRelation("sample.pdf", "sample.pdf – 1页") == 1 && WinLogic.titleRelation("A", "A") == 2, "标题关系")
check(WinLogic.titleRelation("a", "abc") == 0 && WinLogic.titleRelation("", "abc") == 0, "过短 / 空标题不算前缀")
check(WinLogic.keepCandidate(onscreen: false, axMapped: false, regularApp: true, title: "sample.pdf"),
      "别的 Space 的普通应用窗口映射不到 AX 也保留（ax_mapped:false）")
check(!WinLogic.keepCandidate(onscreen: false, axMapped: false, regularApp: true, title: " "), "无标题且无 AX 对应的离屏窗口丢弃")
check(!WinLogic.keepCandidate(onscreen: false, axMapped: false, regularApp: false, title: "x"), "后台进程的离屏窗口丢弃")
check(WinLogic.keepCandidate(onscreen: false, axMapped: true, regularApp: false, title: ""), "有 AX 对应就保留")
check(!WinLogic.keepCandidate(onscreen: false, axMapped: false, regularApp: true, title: "x", onAnySpace: false),
      "不在任何桌面空间（order out 的幽灵窗口）丢弃")
check(WinLogic.keepCandidate(onscreen: false, axMapped: false, regularApp: true, title: "x", onAnySpace: true), "在别的 Space 保留")
check(WinLogic.keepCandidate(onscreen: true, axMapped: false, regularApp: false, title: ""), "当前 Space 的都保留")

// ---------- 目标参数归一化（B2） ----------
func norm(_ a: [String: Any]) -> [String: Any]? {
  let r = TargetArgs.normalize(a)
  return r.error == nil ? r.args : nil
}
check(norm(["window": 1002])?["handle"] as? Int == 1002 && norm(["window": 1002])?["window"] == nil, "window 数字 = handle")
check(norm(["window": "预览"])?["title"] as? String == "预览", "window 字符串 = title")
check(norm(["window": "1002"])?["handle"] as? Int == 1002, "window 纯数字字符串 = handle")
check(norm(["handle": "1002"])?["handle"] as? Int == 1002, "handle 字符串数字")
check(norm(["window_id": 7])?["handle"] as? Int == 7 && norm(["hwnd": 7])?["handle"] as? Int == 7, "window_id / hwnd 别名")
check(norm(["pid": 123])?["app"] as? Int == 123 && norm(["bundle_id": "com.apple.Preview"])?["app"] as? String == "com.apple.Preview",
      "pid / bundle_id = app")
check(norm(["app": "a", "pid": 1])?["app"] as? String == "a", "app 优先于别名")
check(norm(["handle": 1, "window": 2]) == nil, "handle 与 window 冲突 → BAD_ARGS")
check(norm(["handle": "abc"]) == nil && norm(["handle": true]) == nil && norm(["handle": 1.5]) == nil, "非法 handle → BAD_ARGS")
check(norm(["window": true]) == nil && norm(["window": [1]]) == nil, "非法 window → BAD_ARGS")
check(norm(["handle": NSNull(), "window": ""])?.isEmpty == true, "空值去掉")
check(norm(["title": 42])?["title"] as? String == "42", "数字标题转字符串")
check(norm(["x": 1, "y": 2])?.count == 2, "非目标参数不动")
check(TargetArgs.unsupported(op: "screenshot", keys: ["handle", "ref"]) == ["ref"], "screenshot 不认 ref")
check(TargetArgs.unsupported(op: "pixel", keys: ["handle"]) == ["handle"], "pixel 不认窗口目标")
check(TargetArgs.unsupported(op: "click", keys: ["handle", "ref", "element"]).isEmpty, "click 全认")
check(TargetArgs.unsupported(op: "launch", keys: ["app"]).isEmpty && TargetArgs.unsupported(op: "launch", keys: ["handle"]) == ["handle"],
      "launch 只认 app / file")

// ---------- launch 选新窗口（B4） ----------
check(LaunchLogic.pick(newTitles: [], files: ["/tmp/sample.pdf"]) == nil, "没有新窗口 → nil（不回填旧窗口）")
check(LaunchLogic.pick(newTitles: ["检查器", "sample.pdf – 1页"], files: ["/tmp/sample.pdf"])! == (1, true), "标题含文件名优先")
check(LaunchLogic.pick(newTitles: ["无标题", "Sample"], files: ["/x/sample.pdf"])! == (1, true), "去扩展名也算")
check(LaunchLogic.pick(newTitles: ["无标题"], files: ["/x/sample.pdf"])! == (0, false), "对不上时取第一个新窗口，matched=false")
check(LaunchLogic.pick(newTitles: ["无标题"], files: [])! == (0, true), "没给文件取第一个新窗口")
check(LaunchLogic.titleMatch(["1706.03762.pdf"], files: ["/a/sample.pdf"]) == nil, "旧窗口标题对不上")

// ---------- set_value 校验（B6） ----------
check(SilentLogic.valueVerdict(expected: "abc", actual: "abc") == "true", "相同")
check(SilentLogic.valueVerdict(expected: "3", actual: "3.0") == "true", "数值相等")
check(SilentLogic.valueVerdict(expected: "", actual: "\n") == "normalized", "空串 ≈ 单个换行（Web 编辑器空态）")
check(SilentLogic.valueVerdict(expected: "", actual: " ") == "normalized", "空串 ≈ 空格")
check(SilentLogic.valueVerdict(expected: "hi", actual: "hi\n") == "normalized", "末尾换行")
check(SilentLogic.valueVerdict(expected: "a b", actual: "a\u{00A0}b") == "normalized", "NBSP")
check(SilentLogic.valueVerdict(expected: "", actual: "old text") == "false", "确实没清空")
check(SilentLogic.valueVerdict(expected: "x", actual: nil) == "false", "读不到")

// ---------- AX 动作超时判定（B7） ----------
check(SilentLogic.timeoutVerdict(responsiveAfter: true, modalAfter: false) == "done", "回读正常 → 不报 pending")
check(SilentLogic.timeoutVerdict(responsiveAfter: true, modalAfter: true) == "pending", "出现模态框 → pending")
check(SilentLogic.timeoutVerdict(responsiveAfter: false, modalAfter: false) == "pending", "仍无响应 → pending")

// ---------- 坐标命中保护（B8） ----------
check(SilentLogic.isHostBundle("com.agent-desktop.app") && SilentLogic.isHostBundle("com.agent-desktop.app.internal")
      && SilentLogic.isHostBundle("com.agent-desktop.app.dev"), "正式版 / 内部版 / 开发版")
check(!SilentLogic.isHostBundle("com.agent-desktop.installer") && !SilentLogic.isHostBundle("com.apple.Preview")
      && !SilentLogic.isHostBundle(nil), "其它应用不算宿主")
check(SilentLogic.coordinateHit(hitPid: 10, hitBundle: nil, hostPids: [10, 1], frontPid: 99) == "host_app", "按进程关系命中宿主")
check(SilentLogic.coordinateHit(hitPid: 10, hitBundle: "com.agent-desktop.app.internal", hostPids: [], frontPid: nil) == "host_app",
      "按 bundle id 命中宿主")
check(SilentLogic.coordinateHit(hitPid: 20, hitBundle: "com.apple.Safari", hostPids: [10], frontPid: 20) == "foreground_app",
      "命中用户前台应用")
check(SilentLogic.coordinateHit(hitPid: 30, hitBundle: "com.apple.Preview", hostPids: [10], frontPid: 20) == nil, "其它后台窗口放行")

// ---------- 错误码映射（R5） ----------
check(WinLogic.captureError(.minimized)?.code == "WINDOW_MINIMIZED", "最小化截图 → WINDOW_MINIMIZED")
check(WinLogic.captureError(.hidden)?.code == "WINDOW_HIDDEN", "隐藏截图 → WINDOW_HIDDEN")
check(WinLogic.captureError(.otherSpace) == nil, "其它 Space 截图不报错")
check(WinLogic.captureError(.onscreen) == nil, "在屏不报错")
check(WinLogic.inputUnavailable(.otherSpace) == nil && WinLogic.inputUnavailable(.minimized) == "minimized",
      "其它 Space 可后台输入，最小化不行")

// ---------- 完全静默：mode（1.0.6） ----------
check(SilentLogic.modeError(nil) == nil && SilentLogic.modeError("") == nil, "缺省 mode = 后台")
check(SilentLogic.modeError("auto") == nil && SilentLogic.modeError(" Background ") == nil, "auto / background 等价，都是后台")
check(SilentLogic.modeError("foreground") == "BACKGROUND_UNAVAILABLE", "foreground 已不支持 → BACKGROUND_UNAVAILABLE")
check(SilentLogic.modeError("FOREGROUND") == "BACKGROUND_UNAVAILABLE", "foreground 不分大小写")
check(SilentLogic.modeError("bogus") == "BAD_ARGS", "未知 mode → BAD_ARGS")

// ---------- 操作期间的真实输入（守卫用） ----------
check(SilentLogic.userInputDuring(secondsSinceInput: 0.5, elapsed: 2, secondsSinceOwnInput: nil), "操作 2 秒内 0.5 秒前有输入 = 用户")
check(!SilentLogic.userInputDuring(secondsSinceInput: 5, elapsed: 2, secondsSinceOwnInput: nil), "最后一次输入早于操作开始")
check(!SilentLogic.userInputDuring(secondsSinceInput: 0.5, elapsed: 2, secondsSinceOwnInput: 0.4), "最后一次事件是我们自己投递的")
check(SilentLogic.userInputDuring(secondsSinceInput: 0.5, elapsed: 2, secondsSinceOwnInput: 1.5), "我们 1.5 秒前投递、0.5 秒前有别的输入 = 用户")
check(!SilentLogic.userInputDuring(secondsSinceInput: .infinity, elapsed: 2, secondsSinceOwnInput: nil), "读不到计时不算")

// ---------- 前台守卫 ----------
let g1 = SilentLogic.guardPlan(frontChanged: true, newFrontTouched: true, cursorMoved: false, spaceChanged: true,
                               userInputDuringOp: true)
check(g1 == SilentLogic.GuardPlan(restoreFront: true, reportDisturbed: true),
      "后台操作的目标应用自激活（D6/T14）→ 还原前台并报 disturbed")
let g2 = SilentLogic.guardPlan(frontChanged: true, newFrontTouched: false, cursorMoved: true, spaceChanged: false,
                               userInputDuringOp: true)
check(g2 == SilentLogic.GuardPlan(), "期间用户自己切应用 / 动鼠标 → 不干预、不报")
let g3 = SilentLogic.guardPlan(frontChanged: false, newFrontTouched: false, cursorMoved: true, spaceChanged: false,
                               userInputDuringOp: false)
check(g3 == SilentLogic.GuardPlan(restoreFront: false, reportDisturbed: true), "无真实输入时鼠标被挪 → 只报 disturbed（不移动真实鼠标）")
let g4 = SilentLogic.guardPlan(frontChanged: true, newFrontTouched: false, cursorMoved: false, spaceChanged: false,
                               userInputDuringOp: false)
check(g4 == SilentLogic.GuardPlan(restoreFront: true, reportDisturbed: true), "无真实输入时前台变了 → 还原")
let g5 = SilentLogic.guardPlan(frontChanged: false, newFrontTouched: false, cursorMoved: false, spaceChanged: true,
                               userInputDuringOp: false)
check(g5 == SilentLogic.GuardPlan(restoreFront: false, reportDisturbed: true), "无真实输入时桌面被切 → 报 disturbed")
let g6 = SilentLogic.guardPlan(frontChanged: false, newFrontTouched: false, cursorMoved: false, spaceChanged: false,
                               userInputDuringOp: false)
check(g6 == SilentLogic.GuardPlan(), "无变化无报告（T11）")

// ---------- 元素点击顺序（R4） ----------
let open = "Name:Open\nTarget:0x0\nSelector:(null)"
check(SilentLogic.openAction(["AXShowMenu", open]) == open, "自定义动作 Open")
check(SilentLogic.openAction(["Name:打开\nTarget:0x0"]) != nil && SilentLogic.openAction(["AXShowMenu"]) == nil, "打开类识别")
check(SilentLogic.clickPlan(actions: ["AXPress", "AXShowMenu"], role: "AXButton", button: "left", clicks: 1, selectable: false)
      == [.action("AXPress"), .pointer], "按钮：AXPress 优先，AXShowMenu 不当单击")
check(SilentLogic.clickPlan(actions: ["AXShowMenu", open], role: "AXImage", button: "left", clicks: 1, selectable: true)
      == [.action(open), .select, .pointer], "缩略图：Open → AXSelected → 后台点击")
check(SilentLogic.clickPlan(actions: ["AXShowMenu"], role: "AXPopUpButton", button: "left", clicks: 1, selectable: false)
      == [.action("AXShowMenu"), .pointer], "弹出按钮：AXShowMenu")
check(SilentLogic.clickPlan(actions: ["AXConfirm"], role: "AXTextField", button: "left", clicks: 1, selectable: false)
      == [.confirm, .pointer], "AXConfirm")
check(SilentLogic.clickPlan(actions: ["AXShowMenu"], role: "AXRow", button: "right", clicks: 1, selectable: true)
      == [.action("AXShowMenu"), .pointer], "右键 = AXShowMenu")
check(SilentLogic.clickPlan(actions: ["AXPress", open], role: "AXCell", button: "left", clicks: 2, selectable: true)
      == [.action(open), .pointer], "双击 = 打开")
check(SilentLogic.clickPlan(actions: [], role: "AXGroup", button: "middle", clicks: 1, selectable: false) == [.pointer], "中键只能点")

if failures > 0 {
  print("host-tests: \(failures)/\(checks) FAILED")
  exit(1)
}
print("host-tests: \(checks) checks passed")
