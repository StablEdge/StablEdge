// @vitest-environment node
/**
 * macOS 版「电脑控制」插件的合并守护：domode 只维护 Windows 版 plugin/com.stabledge.pc-control/，
 * 这里保证 mac 版与之同 id、同操作名（超集），且 macOS 打包确实换成 mac 版 payload。
 * 见 docs/MacOS-only/macos-merge-protection-checklist.md §10；macOS 12 版变体（plugin/com.stabledge.pc-control.macos12/）
 * 的结构守护见文末「macOS 12 版变体」一组（§39）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MAC_DIR = path.join(ROOT, "plugin", "com.stabledge.pc-control.macos");
const MAC12_DIR = path.join(ROOT, "plugin", "com.stabledge.pc-control.macos12");
const WIN_DIR = path.join(ROOT, "plugin", "com.stabledge.pc-control");
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
const readJson = (...p) => JSON.parse(read(...p));

/** 解析 main.mjs 里 `const OPS = { ... };` 的键。 */
function opsOf(dir) {
  const src = read(dir, "payload", "worker", "main.mjs");
  const block = /const OPS = \{([\s\S]*?)\n\};/.exec(src);
  expect(block, `${dir} main.mjs 找不到 const OPS = {...}`).toBeTruthy();
  return [...block[1].matchAll(/^\s*"(pc\.[a-z_]+)"\s*:/gm)].map((m) => m[1]);
}

function skillName(dir) {
  const m = /^---\n[\s\S]*?^name:\s*(\S+)\s*$/m.exec(read(dir, "payload", "agent", "SKILL.md"));
  return m?.[1];
}

describe("macOS pc-control 与 Windows 版对齐", () => {
  it("mac 版操作是 Windows 版的超集（domode 给 Windows 加操作时这里会提醒跟进）", () => {
    const win = opsOf(WIN_DIR);
    const mac = opsOf(MAC_DIR);
    expect(win.length).toBeGreaterThan(10);
    expect(win.filter((op) => !mac.includes(op))).toEqual([]);
    expect(mac).toContain("pc.app_state");
  });

  it("清单同 id / worker / isolation / SKILL 名；平台只含 macOS", () => {
    const win = readJson(WIN_DIR, "plugin.json");
    const mac = readJson(MAC_DIR, "plugin.json");
    expect(mac.plugin_id).toBe(win.plugin_id);
    expect(mac.workers.map((w) => w.id)).toEqual(win.workers.map((w) => w.id));
    expect(mac.workers.map((w) => w.isolation)).toEqual(win.workers.map((w) => w.isolation));
    expect(mac.workers.map((w) => w.entrypoint)).toEqual(win.workers.map((w) => w.entrypoint));
    expect(mac.contributions.skills).toEqual(win.contributions.skills);
    expect(skillName(MAC_DIR)).toBe(skillName(WIN_DIR));
    expect(mac.platforms.length).toBeGreaterThan(0);
    expect(mac.platforms.every((p) => p.startsWith("macos-"))).toBe(true);
    expect(win.platforms.some((p) => p.startsWith("macos-"))).toBe(false);
  });

  it("清单带多语言名称（否则切换界面语言后插件名仍是中文）", () => {
    const { i18n, version } = readJson(MAC_DIR, "plugin.json");
    const locales = i18n.languages.map((l) => l.locale);
    expect(locales).toEqual(expect.arrayContaining(["zh-CN", "zh-TW", "en-US"]));
    expect(locales).toContain(i18n.default_locale);
    expect(i18n.languages.find((l) => l.locale === "en-US").display_name).toMatch(/^[\x20-\x7e]+$/);
    expect(read(MAC_DIR, "host", "Core.swift")).toContain(`let HOST_VERSION = "${version}"`);
  });

  it("Skill 的 policy 说明按宿主实际行为：省略按声明推导 unrestricted、MISMATCH 带 :明细按前缀识别（与 Windows 版同步）", () => {
    // 宿主：security/server/routes/plugin_worker.rs::declared_policy（省略 → worker_execution_policy，
    // dev_unrestricted → unrestricted）；plugin_worker/broker/validation.rs::ensure_isolation_policy（CODE:detail）。
    const win = read(WIN_DIR, "payload", "agent", "SKILL.md");
    const mac = read(MAC_DIR, "payload", "agent", "SKILL.md");
    for (const s of [
      "当前版本的应用省略 policy 时会按本插件的声明推导为\n`unrestricted`",
      "或在较早版本的应用上省略了 policy",
      "按前缀识别",
      '`PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH:worker isolation "dev_unrestricted" requires policy "unrestricted", got "sandbox"`',
      "按上文传了 `unrestricted` 的调用都返回 403",
    ]) {
      expect(win, `Windows 版 Skill 已改写？${s}`).toContain(s);
      expect(mac, s).toContain(s);
    }
    expect(mac).not.toContain("省略即 `sandbox`）");
    expect(mac).not.toContain("传了 `sandbox` 或省略了 policy");
  });

  it("tauri.macos.conf.json 把内置插件资源换成 mac 版", () => {
    const base = readJson(ROOT, "src-tauri", "tauri.conf.json");
    const mac = readJson(ROOT, "src-tauri", "tauri.macos.conf.json");
    const winKeys = Object.keys(base.bundle.resources).filter((k) =>
      k.startsWith("../plugin/com.stabledge.pc-control/"),
    );
    expect(winKeys.sort()).toEqual([
      "../plugin/com.stabledge.pc-control/payload/",
      "../plugin/com.stabledge.pc-control/plugin.json",
    ]);
    const res = mac.bundle.resources;
    for (const k of winKeys) {
      expect(res[k], `${k} 需在 macOS 配置里置 null`).toBeNull();
      const macKey = k.replace("/com.stabledge.pc-control/", "/com.stabledge.pc-control.macos/");
      expect(res[macKey]).toBe(base.bundle.resources[k]);
    }
    expect(res["../plugin/com.stabledge.pc-control.macos/payload/"]).toBe(
      "builtin-plugins/com.stabledge.pc-control/payload/",
    );
  });

  it("beforeDev/BuildCommand 先编译 pc-host，再接基础配置原命令", () => {
    const base = readJson(ROOT, "src-tauri", "tauri.conf.json").build;
    const mac = readJson(ROOT, "src-tauri", "tauri.macos.conf.json").build;
    // 打包时还要在 pc-host 之后编译合盖助手（保护清单 §47）；开发态不需要。
    const extra = {
      beforeDevCommand: "",
      beforeBuildCommand: "node scripts/build-lid-helper-macos.mjs && ",
    };
    for (const key of ["beforeDevCommand", "beforeBuildCommand"]) {
      expect(mac[key].startsWith("node scripts/build-pc-control-macos.mjs && ")).toBe(true);
      expect(mac[key], `${key} 与 tauri.conf.json 不同步`).toBe(
        `node scripts/build-pc-control-macos.mjs && ${extra[key]}${base[key]}`,
      );
    }
  });

  it("pc-host 产物不入库；源码与测试在 payload 之外", () => {
    expect(read(ROOT, ".gitignore")).toContain("plugin/com.stabledge.pc-control.macos/payload/worker/pc-host");
    expect(fs.existsSync(path.join(MAC_DIR, "host", "main.swift"))).toBe(true);
    expect(fs.existsSync(path.join(MAC_DIR, "payload", "worker", "host.ps1"))).toBe(false);
    const payload = fs.readdirSync(path.join(MAC_DIR, "payload"), { recursive: true }).map(String);
    expect(payload.filter((f) => f.endsWith(".swift"))).toEqual([]);
  });

  it("发布脚本跑本组守护与 Swift host-tests，并在 tauri build 前构建 / 签名 pc-host", () => {
    const rel = read(ROOT, "scripts", "release.mjs");
    expect(rel).toContain('"plugin/com.stabledge.pc-control.macos/tests/macosPcControl.test.js"');
    expect(rel).toContain('"plugin/com.stabledge.pc-control.macos/tests/worker.test.js"');
    expect(rel).toContain('"scripts/build-pc-control-macos.mjs", "--test"');
    expect(rel).toMatch(/buildMacosPcControlHost\(signed \? process\.env\.APPLE_DEVELOPER_ID_APPLICATION : null\)/);
    expect(read(ROOT, "scripts", "check-bundle.mjs")).toContain("checkMacosPcControl(appAbs");
  });

  it("宿主不使用 AppleScript / Apple Events（避免额外授权与 entitlement）", () => {
    const hostDir = path.join(MAC_DIR, "host");
    for (const f of fs.readdirSync(hostDir).filter((n) => n.endsWith(".swift"))) {
      const src = read(hostDir, f);
      expect(src, f).not.toMatch(/NSAppleScript|osascript|AEDeterminePermission|OSAScript/);
    }
    const worker = read(MAC_DIR, "payload", "worker", "main.mjs");
    expect(worker).not.toMatch(/osascript/);
    expect(worker, "main.mjs 不要写空 catch（eslint no-empty）").not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
  });

  it("私有接口只限执行方案 §12 白名单（新增符号先改文档和这里）", () => {
    const allowed = new Set([
      // §42：三项都经 dlsym，缺失降级（标题 + 框匹配 / 不判断 Space 变化 / 只用 ScreenCaptureKit）；
      // CGWindowListCreateImage 是公开符号，只因 15 SDK 起不可直接引用而走 dlsym
      "_AXUIElementGetWindow",
      "SLSGetActiveSpace",
      "CGWindowListCreateImage",
      "SLEventPostToPid",
      "CGEventSetWindowLocation",
      "SLEventSetIntegerValueField",
      "SLPSPostEventRecordTo",
      "_SLPSGetFrontProcess",
      "GetProcessForPID",
      "CGSMainConnectionID",
      "SLSGetWindowOwner",
      "SLSGetConnectionPSN",
      // 1.0.6（B1）：判断 AX 映射不到的离屏窗口是否在某个 Space 上；缺失时返回 nil，按旧规则取舍
      "SLSCopySpacesForWindows",
    ]);
    const hostDir = path.join(MAC_DIR, "host");
    for (const f of fs.readdirSync(hostDir).filter((n) => n.endsWith(".swift"))) {
      const src = read(hostDir, f);
      const used = [...src.matchAll(/(?:\bsym|@_silgen_name)\(\s*"([^"]+)"/g)].map((m) => m[1]);
      for (const name of used) expect(allowed.has(name), `${f}: 私有符号 ${name} 不在白名单`).toBe(true);
      for (const m of src.matchAll(/dlopen\(\s*"([^"]+)"/g)) {
        expect(m[1], `${f}: 只允许 dlopen SkyLight`).toBe(
          "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
        );
      }
      if (f !== "SkyLight.swift") expect(src, `${f}: dlsym 只能出现在 SkyLight.swift`).not.toMatch(/\bdlsym\(/);
      // §42：私有符号一律运行时解析，不再链接期绑定（缺失时宿主仍能启动）
      expect(src, `${f}: 不要用 @_silgen_name 绑私有符号`).not.toMatch(/@_silgen_name/);
      // 抢用户前台，后台输入方案明确禁止
      expect(src, f).not.toMatch(/SetFrontProcess/);
    }
  });
});

/** 去掉开头的 `//` 注释行与空行后的源码。 */
function codeLines(src) {
  return src
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("//"));
}

describe("静默操作与跨桌面空间窗口（保护清单 §42）", () => {
  const hostDir = path.join(MAC_DIR, "host");

  it("窗口枚举用 .optionAll（含别的 Space），列表带 state / on_current_space / box_source", () => {
    const win = read(hostDir, "Windows.swift");
    expect(win).toContain("copy([.optionAll, .excludeDesktopElements])");
    expect(win).toMatch(/static func list\(onscreenOnly: Bool = false\)/);
    expect(win).toContain("WinLogic.isCandidate(");
    expect(win).toContain("WinLogic.reconcileBox(");
    expect(win).toContain('"on_current_space": state == .onscreen');
    expect(win).toContain('"box_source": boxSource');
    // list() 不再用只含当前 Space 的 onscreen()
    const listBody = /static func list\(onscreenOnly[\s\S]*?\n {2}\}\n/.exec(win)[0];
    expect(listBody).not.toMatch(/\bonscreen\(\)/);
  });

  it("纯逻辑 Silent.swift 进 host-tests；1.0.6 起没有前台策略，mode 只认 auto / background", () => {
    const build = read(ROOT, "scripts", "build-pc-control-macos.mjs");
    expect(build).toMatch(/PURE_SOURCES = \[[^\]]*"Silent\.swift"/);
    const silent = read(hostDir, "Silent.swift");
    for (const s of ["static func modeError(", "static func userInputDuring(", "static func guardPlan("]) {
      expect(silent).toContain(s);
    }
    expect(silent).not.toMatch(/SilentPolicy|FgDecision|static func decide\(/);
    for (const f of ["Silent.swift", "Geometry.swift", "TreeText.swift"]) {
      expect(read(hostDir, f), `${f} 要能单独编进 host-tests`).not.toMatch(/^import (AppKit|ApplicationServices)/m);
    }
    // 策略文件与读写已删除
    for (const f of fs.readdirSync(hostDir).filter((n) => n.endsWith(".swift"))) {
      expect(codeLines(read(hostDir, f)).join("\n"), f).not.toMatch(/pc-policy\.json|policyFileName|confirm_foreground|foreground_required|USER_ACTIVE/);
    }
  });

  it("完全静默（白名单式）：宿主源码里没有移动真实鼠标 / 全局事件流 / 切前台 / 取消隐藏的调用", () => {
    const forbidden = [
      [/CGWarpMouseCursorPosition/, "移动真实鼠标"],
      [/CGAssociateMouseAndMouseCursorPosition/, "解绑真实鼠标"],
      [/CGDisplayMoveCursorToPoint/, "移动真实鼠标"],
      [/\.post\(tap:/, "全局事件流投递"],
      [/cghidEventTap|kCGHIDEventTap|cgSessionEventTap|kCGSessionEventTap|cgAnnotatedSessionEventTap/, "全局事件流"],
      [/\bCGEventPost\(/, "全局事件流投递"],
      [/kAXRaiseAction|"AXRaise"/, "AXRaise 把窗口提到最前"],
      [/kAXMainAttribute as CFString, kCFBooleanTrue/, "设为主窗口"],
      [/\.unhide\(\)/, "取消隐藏"],
      [/bringToFront/, "切前台"],
      [/NSApp\.activate|NSApplication\.shared\.activate/, "激活宿主自身"],
      [/SetFrontProcess/, "抢前台"],
    ];
    // 改前台只允许出现在 Foreground.swift 的 restoreFront（把前台还给用户）
    const restoreOnly = [/\.activate\(/, /kAXFrontmostAttribute/];
    for (const f of fs.readdirSync(hostDir).filter((n) => n.endsWith(".swift"))) {
      const code = codeLines(read(hostDir, f)).join("\n");
      for (const [re, why] of forbidden) expect(code, `${f}: ${why}（${re}）`).not.toMatch(re);
      if (f !== "Foreground.swift") {
        for (const re of restoreOnly) expect(code, `${f}: ${re} 只能出现在 Foreground.restoreFront`).not.toMatch(re);
      }
    }
    const fg = read(hostDir, "Foreground.swift");
    const restore = /static func restoreFront\(_ pid: pid_t\) -> Bool \{[\s\S]*?\n {2}\}\n/.exec(fg)?.[0];
    expect(restore, "Foreground.swift 需有 restoreFront").toBeTruthy();
    const outside = fg.replace(restore, "");
    expect(codeLines(outside).join("\n")).not.toMatch(/\.activate\(|kAXFrontmostAttribute/);
    // 键鼠事件没有目标进程时不发全局事件流，直接 BACKGROUND_UNAVAILABLE
    expect(read(hostDir, "Input.swift")).toMatch(
      /guard let pid = targetPid else \{ throw Bg\.unavailable\(/,
    );
    // BACKGROUND_UNAVAILABLE 告诉模型请用户自己操作，不再有放行字段
    const bg = read(hostDir, "BgInput.swift");
    expect(bg).toContain('data: ["reason": why, "user_action_required": true]');
    expect(bg).not.toMatch(/fallbackGate|fallbackReason|lastUnavailable/);
    // pc.launch 不激活应用
    expect(read(hostDir, "Launch.swift")).toContain("cfg.activates = false");
  });

  it("main.swift：mode 统一校验；mouse_button / 媒体键 / 无坐标 click / focus / permissions open 都报 BACKGROUND_UNAVAILABLE；没有 pc.policy", () => {
    const main = read(hostDir, "main.swift");
    expect(main).toContain("try Fg.run(op, args)");
    expect(main).toContain("try InputMode.validate(a)");
    expect(main).toMatch(/case "mouse_button":\s*\n[^\n]*\n\s*throw Bg\.unavailable\(/);
    expect(main).toMatch(/guard Args\.has\(a, "x"\) else \{\s*\n\s*throw Bg\.unavailable\(/);
    expect(main).toContain("if Input.mediaKeys[k.lowercased()] != nil { throw Input.mediaUnavailable(k) }");
    // pc.focus 只读：找窗口，带上窗口信息报 BACKGROUND_UNAVAILABLE
    const focus = /case "focus":[\s\S]*?case "launch"/.exec(main)[0];
    expect(focus).toContain("let w = try Wins.find(a)");
    expect(focus).toContain('e.data?["window"] = w.json');
    expect(focus).toContain("throw e");
    expect(main).toMatch(/if Args\.nonEmpty\(a, "open"\) != nil \{[\s\S]*?throw Bg\.unavailable\(/);
    expect(main).toContain('case "launch": return try Launch.run(a)');
    expect(main).toContain('"background_only": true');
    expect(main).not.toMatch(/case "policy"|foreground_policy|InputMode\.from\(/);
    const silent = read(hostDir, "Silent.swift");
    expect(silent).toMatch(/case "foreground"[^\n]*"BACKGROUND_UNAVAILABLE"|"foreground"[\s\S]{0,80}BACKGROUND_UNAVAILABLE/);
    // window_state 的还原只写 AXMinimized，应用被隐藏时报 BACKGROUND_UNAVAILABLE
    const win = read(hostDir, "Windows.swift");
    expect(win).toContain("try AX.set(el, kAXMinimizedAttribute, kCFBooleanFalse)");
    expect(win).toMatch(/isHidden == true \{\s*\n\s*throw Bg\.unavailable\(/);
    expect(win).not.toMatch(/static func focus|focusDetailed|waitFront/);
  });

  it("主程序没有「电脑控制前台策略」设置项与命令（已回退，Windows 行为不变）", () => {
    expect(fs.existsSync(path.join(ROOT, "src-tauri", "src", "commands", "pc_control_policy.rs"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "src", "platform", "pcControlPolicy.ts"))).toBe(false);
    const sys = path.join(ROOT, "src", "features", "settings", "tabs", "system");
    expect(fs.existsSync(path.join(sys, "PcControlPolicySection.tsx"))).toBe(false);
    expect(read(sys, "SystemTab.tsx")).not.toContain("PcControlPolicySection");
    expect(read(ROOT, "src-tauri", "src", "commands", "mod.rs")).not.toContain("pc_control_policy");
  });

  it("1.0.6 B1/B3：窗口以 CG 为主，AX 映射失败不丢弃（ax_mapped），按 handle 取 AX 窗口失败报 AX_WINDOW_UNAVAILABLE", () => {
    const win = read(hostDir, "Windows.swift");
    const listBody = /static func list\(onscreenOnly[\s\S]*?\n {2}\}\n/.exec(win)[0];
    expect(listBody).toContain("WinLogic.keepCandidate(");
    expect(listBody).toContain("Sky.onAnySpace(");
    expect(win).toContain('"ax_mapped": axMapped');
    expect(win).toContain("axExtraWindows(");
    expect(win).toContain("static func requireAXWindow");
    expect(win).toContain('"AX_WINDOW_UNAVAILABLE"');
    expect(read(hostDir, "AppState.swift")).toContain("requireAXWindow(");
    expect(read(hostDir, "AXTree.swift")).toContain("requireAXWindow(");
    // matchAX 分层回退（标题前缀 / 尺寸）在纯逻辑里，有 host-tests
    const silent = read(hostDir, "Silent.swift");
    for (const s of ["static func titleRelation(", "static func keepCandidate(", "static func matchAX("]) {
      expect(silent).toContain(s);
    }
  });

  it("1.0.6 B2：目标参数统一归一（window/handle/title/app 别名），不认识的报 BAD_ARGS，截图不退化全屏", () => {
    const main = read(hostDir, "main.swift");
    expect(main).toContain("TargetArgs.normalize(");
    expect(main).toContain("TargetArgs.unsupported(");
    const shot = read(hostDir, "Screenshot.swift");
    expect(shot).toContain("TargetArgs.normalize(");
    const silent = read(hostDir, "Silent.swift");
    expect(silent).toMatch(/enum TargetArgs\b/);
    for (const k of ['"window_id"', '"hwnd"', '"bundle_id"']) expect(silent).toContain(k);
  });

  it("1.0.6 B4：launch 快照启动前的窗口，只报新窗口（优先标题含文件名），没有就 window:null", () => {
    const launch = read(hostDir, "Launch.swift");
    expect(launch).toContain("LaunchLogic.pick(");
    expect(launch).toContain('j["new"] = true');
    expect(launch).toContain('r["existing_window"]');
    expect(launch).not.toMatch(/wins\.first \{/);
    expect(read(hostDir, "Silent.swift")).toMatch(/enum LaunchLogic\b/);
  });

  it("1.0.6 B5/B6/B7：ref 寻址等同 element；set_value 回读 normalized 与回退；超时先回读再判 pending", () => {
    const app = read(hostDir, "AppState.swift");
    expect(app).toContain('Args.nonEmpty(a, "ref")');
    expect(read(hostDir, "main.swift")).toContain("AppState.hasAddress(a)");
    const ax = read(hostDir, "AXAction.swift");
    expect(ax).toContain("SilentLogic.valueVerdict(");
    expect(ax).toContain("SilentLogic.timeoutVerdict(");
    expect(ax).toContain('r["ax_value_verified"] = false');
    expect(ax).toContain('r["slow"] = true');
  });

  it("1.0.6 B8：没给目标的坐标点命中 StablEdge 自身 / 前台应用时报 TARGET_IS_HOST（正式版 + 内部版 bundle）", () => {
    const bg = read(hostDir, "BgInput.swift");
    expect(bg).toContain('"TARGET_IS_HOST"');
    expect(bg).toContain("HostProc.ancestors");
    expect(bg).toContain("SilentLogic.coordinateHit(");
    expect(read(hostDir, "Silent.swift")).toContain('"com.agent-desktop.app"');
  });

  it("Skill 写明只做后台、做不到请用户自己操作；没有前台模式 / confirm_foreground / pc.policy / USER_ACTIVE", () => {
    const skill = read(MAC_DIR, "payload", "agent", "SKILL.md");
    // 旧的默认补救步骤（D2/D3）
    expect(skill).not.toMatch(/先 `pc\.focus` 再用 `method: "screen"`/);
    expect(skill).not.toMatch(/`WINDOW_HIDDEN`，先 `pc\.focus`/);
    expect(skill).not.toMatch(/`pc\.drag` 默认就是前台/);
    for (const s of ["confirm_foreground", "pc.policy", "USER_ACTIVE", 'mode: "foreground"', "foreground_required", "前台策略"]) {
      expect(skill, s).not.toContain(s);
    }
    for (const s of ["pc.launch", "disturbed", "on_current_space", "open -a", "user_action_required", "BACKGROUND_UNAVAILABLE"]) {
      expect(skill, s).toContain(s);
    }
    expect(skill).toContain(
      "本插件只做后台操作，永不移动用户鼠标、不切换前台和桌面；做不到就告诉用户需要他自己操作，不要用\n  shell / AppleScript / open -a 等任何方式绕过",
    );
    // 1.0.6
    for (const s of ["TARGET_IS_HOST", "AX_WINDOW_UNAVAILABLE", "ax_mapped", 'verified: "normalized"', "window: null", "{ref, text}", "slow: true"]) {
      expect(skill, s).toContain(s);
    }
  });
});

describe("macOS 12 版变体（保护清单 §39）", () => {
  const BUILTIN = "builtin-plugins/com.stabledge.pc-control";
  const BUILTIN12 = "builtin-plugins/com.stabledge.pc-control.macos12";

  it("清单与 14 版只差 version：同 plugin_id，同一基础版本加 -macos12（14 版在 semver 上更高，升级系统后自动换装）", () => {
    const v14 = readJson(MAC_DIR, "plugin.json");
    const v12 = readJson(MAC12_DIR, "plugin.json");
    expect(v12.plugin_id).toBe("com.stabledge.pc-control");
    expect(v14.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(v12.version).toBe(`${v14.version}-macos12`);
    expect({ ...v12, version: v14.version }).toEqual(v14);
    expect(v12.platforms.sort()).toEqual(["macos-aarch64", "macos-x86_64"]);
  });

  it("宿主 HOST_VERSION 按变体与各自清单一致", () => {
    const core = read(MAC_DIR, "host", "Core.swift");
    const v14 = readJson(MAC_DIR, "plugin.json").version;
    const v12 = readJson(MAC12_DIR, "plugin.json").version;
    const m = /#if PC_HOST_MACOS12\s*\nlet HOST_VERSION = "([^"]+)"\s*\n#else\s*\nlet HOST_VERSION = "([^"]+)"\s*\n#endif/.exec(core);
    expect(m, "Core.swift 需按 PC_HOST_MACOS12 分两个 HOST_VERSION").toBeTruthy();
    expect(m[1]).toBe(v12);
    expect(m[2]).toBe(v14);
  });

  it("12 版目录只放清单：worker / Skill / Swift 源码都复用 14 版，不复制", () => {
    const files = fs
      .readdirSync(MAC12_DIR, { recursive: true })
      .map((f) => String(f).split(path.sep).join("/"))
      .filter((f) => fs.statSync(path.join(MAC12_DIR, f)).isFile())
      .filter((f) => f !== "payload/worker/pc-host" && !f.endsWith(".DS_Store"));
    expect(files).toEqual(["plugin.json"]);
    expect(read(ROOT, ".gitignore")).toContain("plugin/com.stabledge.pc-control.macos12/payload/worker/pc-host");
  });

  it("tauri.macos.conf.json：12 版目录 = 12 版清单 + 12 版 pc-host + 14 版 payload 其余文件", () => {
    const res = readJson(ROOT, "src-tauri", "tauri.macos.conf.json").bundle.resources;
    expect(res["../plugin/com.stabledge.pc-control.macos/plugin.json"]).toBe(`${BUILTIN}/plugin.json`);
    expect(res["../plugin/com.stabledge.pc-control.macos/payload/"]).toBe(`${BUILTIN}/payload/`);
    const to12 = Object.fromEntries(Object.entries(res).filter(([, v]) => v?.startsWith(`${BUILTIN12}/`)));
    // 14 版 payload 里除产物 pc-host 外的每个文件都要映射给 12 版（新增文件时这里会提醒）
    const payload14 = fs
      .readdirSync(path.join(MAC_DIR, "payload"), { recursive: true })
      .map((f) => String(f).split(path.sep).join("/"))
      .filter((f) => fs.statSync(path.join(MAC_DIR, "payload", f)).isFile())
      .filter((f) => f !== "worker/pc-host" && !f.endsWith(".DS_Store"))
      .sort();
    const expected = {
      "../plugin/com.stabledge.pc-control.macos12/plugin.json": `${BUILTIN12}/plugin.json`,
      "../plugin/com.stabledge.pc-control.macos12/payload/worker/pc-host": `${BUILTIN12}/payload/worker/pc-host`,
    };
    for (const f of payload14) {
      expected[`../plugin/com.stabledge.pc-control.macos/payload/${f}`] = `${BUILTIN12}/payload/${f}`;
    }
    expect(payload14).toEqual(["agent/SKILL.md", "worker/main.mjs"]);
    expect(to12).toEqual(expected);
  });

  it("截图后端按 PC_HOST_MACOS12 二选一：ScreenCaptureKit 只在 14 版编译，对外接口一致", () => {
    const hostDir = path.join(MAC_DIR, "host");
    const sck = read(hostDir, "CaptureSCK.swift");
    const legacy = read(hostDir, "CaptureLegacy.swift");
    const sckLines = codeLines(sck);
    const legacyLines = codeLines(legacy);
    expect(sckLines[0]).toBe("#if !PC_HOST_MACOS12");
    expect(sckLines.at(-1)).toBe("#endif");
    expect(legacyLines[0]).toBe("#if PC_HOST_MACOS12");
    expect(legacyLines.at(-1)).toBe("#endif");
    for (const f of fs.readdirSync(hostDir).filter((n) => n.endsWith(".swift"))) {
      if (f === "CaptureSCK.swift") continue;
      const code = codeLines(read(hostDir, f)).join("\n");
      expect(code, `${f}: ScreenCaptureKit 只能出现在 CaptureSCK.swift`).not.toMatch(
        /import ScreenCaptureKit|\bSC(ShareableContent|ContentFilter|StreamConfiguration|ScreenshotManager)\b/,
      );
    }
    for (const sig of [
      "static func rect(_ r: CGRect, scale: Double, displays ds: [DisplayInfo]) throws -> CGImage",
      "static func window(_ id: CGWindowID, scale: Double) throws -> (CGImage, CGRect)",
    ]) {
      expect(sck).toContain(sig);
      expect(legacy).toContain(sig);
    }
    // §42：在别的桌面空间的窗口照常截（不再因 kCGWindowIsOnscreen 为假报 WINDOW_HIDDEN），窗口不存在报 WINDOW_NOT_FOUND
    expect(legacy).not.toMatch(/kCGWindowIsOnscreen/);
    expect(legacy).toContain("throw windowGone(id)");
    expect(sck).toContain("throw windowGone(id)");
    // 14 版 ScreenCaptureKit 截不到 / 空白时回退 CoreGraphics 窗口合成（dlsym）
    expect(sck).toContain("cgWindowImage(id, scale: scale)");
    expect(legacy).toContain(".boundsIgnoreFraming");
  });

  it("构建脚本一次编两个变体（14.0 / 12.0 + -D PC_HOST_MACOS12），check-bundle 两个都校验", () => {
    const variants = read(ROOT, "scripts", "pc-control-macos-variants.mjs");
    expect(variants).toMatch(/id: "macos14",\s*pluginDir: "plugin\/com\.stabledge\.pc-control\.macos",\s*bundleDir: "com\.stabledge\.pc-control",\s*minMacos: "14\.0"/);
    expect(variants).toMatch(/id: "macos12",\s*pluginDir: "plugin\/com\.stabledge\.pc-control\.macos12",\s*bundleDir: "com\.stabledge\.pc-control\.macos12",\s*minMacos: "12\.0",\s*defines: Object\.freeze\(\["PC_HOST_MACOS12"\]\)/);
    const build = read(ROOT, "scripts", "build-pc-control-macos.mjs");
    expect(build).toContain("for (const variant of PC_CONTROL_MACOS_VARIANTS)");
    expect(build).toContain("checkPcHostBinary(bin, variant)");
    const bundle = read(ROOT, "scripts", "check-bundle.mjs");
    expect(bundle).toMatch(/for \(const variant of PC_CONTROL_MACOS_VARIANTS\) \{\s*checkMacosPcControlVariant\(/);
  });

  it("宿主门禁：14 版目录只在 Darwin ≥ 23 同步，12 版目录只在 Darwin < 23 同步", () => {
    const gate = read(ROOT, "src-tauri", "src", "plugin", "builtin", "macos_gate.rs");
    expect(gate).toContain('const PC_CONTROL_DIR: &str = "com.stabledge.pc-control";');
    expect(gate).toContain('const PC_CONTROL_MACOS12_DIR: &str = "com.stabledge.pc-control.macos12";');
    expect(gate).toContain("const MIN_DARWIN_FOR_PC_CONTROL: u32 = 23;");
    expect(gate).toMatch(/PC_CONTROL_DIR => modern,\s*PC_CONTROL_MACOS12_DIR => !modern,/);
  });
});
