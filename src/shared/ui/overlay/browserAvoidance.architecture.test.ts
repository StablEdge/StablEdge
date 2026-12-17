import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 浮层避让内置浏览器的静态守卫（Q-286-10）。
 *
 * 内置浏览器是原生子 WebView，DOM 浮层盖不过它。浮层要么走已接好的壳
 * （OverlayShell 系列 / ModalShell / FloatingWindowShell / PopoverShell），
 * 要么调 `browserAvoidance.ts` 的入口；确实不需要避让的写进 `EXCEPTIONS` 并注明理由。
 * 对话区的浮层还要声明 `within="panel"`（限制在对话列内），或进 `PANEL_EXCEPTIONS` 并注明理由。
 */

const SOURCE_ROOT = resolve("src");
const ENTRY = "shared/ui/overlay/browserAvoidance.ts";
const POPOVER_SHELL = "shared/ui/overlay/PopoverShell.tsx";
/** 壳本身所在目录：里面的文件就是封装，不按 R3 检查。 */
const SHELL_DIR = "shared/ui/overlay/";
/** 挂起原语的实现与读状态的地方（浏览器标签体只订阅快照状态，不挂起）。 */
const PRIMITIVE_HOME = "stores/browserOverlaySuspend.ts";

const SUSPEND_PRIMITIVE =
  /\b(?:suspendBrowserViewsForOverlay|resumeBrowserViewsForOverlay|useSuspendBrowserViewsForOverlay)\b/;

/** antd 里会弹出浮层的组件；Tooltip 是不可交互的提示，按类别放行（见 `ANTD_ALLOWED`）。 */
const ANTD_POPUP_COMPONENTS = new Set([
  "Popover",
  "Dropdown",
  "Popconfirm",
  "Modal",
  "Drawer",
  "Select",
  "AutoComplete",
  "Cascader",
  "DatePicker",
  "TimePicker",
  "TreeSelect",
  "ColorPicker",
  "Mentions",
  "Tour",
]);
const ANTD_ALLOWED = [
  {
    name: "Tooltip",
    reason: "不可交互的悬停提示；挂起的话鼠标每划过一次，旁边的浏览器就闪一下快照",
  },
] as const;

const LAYER_MARKERS: readonly { name: string; pattern: RegExp }[] = [
  { name: "createPortal", pattern: /\bcreatePortal\(/ },
  { name: "OverlayPortal", pattern: /<OverlayPortal\b/ },
  { name: "FloatingPortal", pattern: /<FloatingPortal\b/ },
  { name: "useFloating", pattern: /\buseFloating\(/ },
  { name: 'role="dialog"', pattern: /(?<![[\w-])role="(?:alert)?dialog"/ },
];

const WIRED =
  /<(?:OverlayShell|DropdownShell|CascaderShell|ContextMenuShell|FloatingWindowShell|ModalShell|PopoverShell)\b|\b(?:useOverlayBrowserAvoidance|acquireOverlayBrowserAvoidance)\(/;

/** 有浮层标记但不需要避让的文件。新增前先想清楚：可交互、可能飘到编辑器区的，一律接入口。 */
const EXCEPTIONS: readonly { path: string; reason: string }[] = [
  {
    path: "features/chat/dock-chips/DockTip.tsx",
    reason: "停靠条胶囊的悬停提示，不可交互，属 tooltip 类",
  },
  {
    path: "features/chat/keep-alive/ThreadViewHost.tsx",
    reason: "portal 只是保活对话页换挂载点，仍在原布局里，不是浮层",
  },
  {
    path: "features/chat/master-slave/MergeHintBar.tsx",
    reason: "拖动时跟着指针的提示条，不可交互；拖动途中挂起会让浏览器闪",
  },
  {
    path: "features/chat-workspace/layout-editor/LayoutEditorPage.tsx",
    reason: "布局编辑态由 AppLayout 统一挂起（layoutEditMode），这里不重复计数",
  },
  {
    path: "features/editor/markdown-annotations/AnnotationHoverCard.tsx",
    reason: "pointer-events-none 的悬停备注卡；悬停频繁开关，挂起会让旁边的浏览器闪",
  },
  {
    path: "features/media/image-editor/ImageAnnotator.tsx",
    reason: "工具条 portal 到页面里固定的槽位，不是浮层",
  },
  {
    path: "features/media/viewer/MediaImageStage.tsx",
    reason: "MediaViewer 的子层，MediaViewer 打开期间已经挂起",
  },
  {
    path: "features/media/viewer/MediaVideoStage.tsx",
    reason: "MediaViewer 里的提示框，MediaViewer 打开期间已经挂起",
  },
  {
    path: "features/me-core/MeProvidersSection.tsx",
    reason: "portal 只是把「添加服务商」按钮挂到页签栏右侧的插槽，仍在原布局里，不是浮层",
  },
  {
    path: "features/remote-control/AccountDetailPeersTab.tsx",
    reason: "列表行里展开的行内确认（alertdialog 语义），在文档流里，不浮起",
  },
  {
    path: "features/skills/SkillDragGhost.tsx",
    reason: "拖拽影子，aria-hidden、不可交互；拖动途中挂起会让浏览器闪",
  },
  {
    path: "features/usage-intro/UsageIntroCards.tsx",
    reason: "UsageIntroOverlay 的子层，UsageIntroOverlay 打开期间已经挂起",
  },
  {
    path: "shared/ui/WorkspaceTabBar.tsx",
    reason: "拖标签时的影子和插入线，aria-hidden、不可交互",
  },
];

/** 对话区：这里弹出的浮层要限制在对话列内（用户 02:40 定）。 */
const CHAT_AREA = ["components/Chat/", "features/chat/"];
/** 右键菜单 / 模态框本来就盖全屏，不在此列；这些壳和自绘浮层要声明面板边界。 */
const PANEL_SHELLS = /<(?:OverlayShell|DropdownShell|CascaderShell|PopoverShell)\b/;
const PANEL_DECLARED =
  /\bwithin(?:=|:\s*)["']panel["']|\b(?:overlayPanelBounds|resolveOverlayPanel)\(/;

/** 对话区里不声明 within 面板的浮层。新增前先想清楚：锚在对话列里的，一律声明。 */
const PANEL_EXCEPTIONS: readonly { path: string; reason: string }[] = [
  {
    path: "features/chat/dock-chips/DockBubble.tsx",
    reason: "位置由 DockChip 的 placeBubble 夹在停靠条宿主内，宿主就在对话列里",
  },
  {
    path: "features/chat/example-prompts/card-view/StarterViewPopover.tsx",
    reason: "位置在 starterViewHooks 的 placeWithinPanel 里按 overlayPanelBounds 算",
  },
  {
    path: "features/chat/master-slave/ThreadLinkNoticeToast.tsx",
    reason: "窗口底部居中的全局提示，不锚定面板；压到浏览器时由重叠让位兜底",
  },
];

interface SourceFile {
  path: string;
  /** 去掉注释后的源码：注释里提到的 `role="dialog"`、原语名不算。 */
  code: string;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function sourceFiles(directory: string): SourceFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) return [];
    if (/\.test\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) return [];
    return [
      {
        path: relative(SOURCE_ROOT, full).replaceAll("\\", "/"),
        code: stripComments(readFileSync(full, "utf8")),
      },
    ];
  });
}

function layerMarkers(code: string): string[] {
  return LAYER_MARKERS.filter(({ pattern }) => pattern.test(code)).map(({ name }) => name);
}

function antdPopupImports(code: string): string[] {
  const names: string[] = [];
  for (const match of code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']antd["']/g)) {
    for (const raw of (match[1] ?? "").split(",")) {
      const name =
        raw
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0] ?? "";
      if (ANTD_POPUP_COMPONENTS.has(name)) names.push(name);
    }
  }
  if (
    /from\s+["']antd\/(?:es|lib)\/(?:popover|dropdown|popconfirm|modal|drawer|select)/.test(code)
  ) {
    names.push("antd/<deep import>");
  }
  return names;
}

const FILES = sourceFiles(SOURCE_ROOT);

describe("浮层避让内置浏览器：统一入口", () => {
  it("R1 挂起原语只许入口引入", () => {
    const offenders = FILES.filter(
      (file) =>
        file.path !== ENTRY && file.path !== PRIMITIVE_HOME && SUSPEND_PRIMITIVE.test(file.code),
    ).map((file) => file.path);
    expect(offenders, `改从 ${ENTRY} 引入 useOverlayBrowserAvoidance / acquire`).toEqual([]);
  });

  it("R2 antd 弹出类组件只许 PopoverShell 使用", () => {
    expect(ANTD_ALLOWED.every(({ name }) => !ANTD_POPUP_COMPONENTS.has(name))).toBe(true);
    const offenders = FILES.filter((file) => file.path !== POPOVER_SHELL)
      .map((file) => ({ path: file.path, names: antdPopupImports(file.code) }))
      .filter(({ names }) => names.length > 0);
    expect(offenders, "antd Popover 改用 shared/ui/overlay/PopoverShell").toEqual([]);
  });

  it("R3 有浮层标记的文件必须用壳或调入口", () => {
    const exceptionPaths = new Set(EXCEPTIONS.map(({ path }) => path));
    const offenders = FILES.filter(
      (file) =>
        !file.path.startsWith(SHELL_DIR) &&
        !exceptionPaths.has(file.path) &&
        !WIRED.test(file.code),
    )
      .map((file) => ({ path: file.path, markers: layerMarkers(file.code) }))
      .filter(({ markers }) => markers.length > 0);
    expect(
      offenders,
      "浮层要走 OverlayShell / ModalShell / FloatingWindowShell / PopoverShell，或调 useOverlayBrowserAvoidance；确实不需要的写进 EXCEPTIONS 并注明理由",
    ).toEqual([]);
  });

  it("R4 白名单保持干净：不过期、不多余、有理由、不重复", () => {
    const paths = EXCEPTIONS.map(({ path }) => path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const exception of EXCEPTIONS) {
      const file = FILES.find(({ path }) => path === exception.path);
      expect(file, `${exception.path}：文件已不存在，删掉这条`).toBeDefined();
      if (!file) continue;
      expect(layerMarkers(file.code), `${exception.path}：已没有浮层标记，删掉这条`).not.toEqual(
        [],
      );
      expect(WIRED.test(file.code), `${exception.path}：已经接入入口，删掉这条`).toBe(false);
      expect(exception.reason.trim().length, `${exception.path}：要写理由`).toBeGreaterThan(5);
    }
  });

  it("R7 入口和壳不依赖 antd：只有 PopoverShell 引 antd，且不经 overlay/index 导出", () => {
    const offenders = FILES.filter(
      (file) =>
        file.path.startsWith(SHELL_DIR) &&
        file.path !== POPOVER_SHELL &&
        /from\s+["']antd(?:\/|["'])/.test(file.code),
    ).map((file) => file.path);
    expect(offenders, "壳和入口不引 antd，免得所有用壳的地方都连带加载 antd").toEqual([]);
    const index = FILES.find(({ path }) => path === `${SHELL_DIR}index.ts`)?.code ?? "";
    expect(index, "PopoverShell 不经 index 导出").not.toMatch(/\.\/PopoverShell/);
  });

  it("R6 对话区的浮层必须声明 within 面板，或进面板白名单", () => {
    const nonOverlays = new Set(EXCEPTIONS.map(({ path }) => path));
    const exempt = new Set(PANEL_EXCEPTIONS.map(({ path }) => path));
    const isChatOverlay = (file: SourceFile) =>
      CHAT_AREA.some((prefix) => file.path.startsWith(prefix)) &&
      !nonOverlays.has(file.path) &&
      (PANEL_SHELLS.test(file.code) || layerMarkers(file.code).length > 0);
    const offenders = FILES.filter(
      (file) => isChatOverlay(file) && !exempt.has(file.path) && !PANEL_DECLARED.test(file.code),
    ).map((file) => file.path);
    expect(
      offenders,
      '对话区的浮层加 within="panel"（自己算位置的用 overlayPanelBounds），确实不需要的写进 PANEL_EXCEPTIONS',
    ).toEqual([]);

    const paths = PANEL_EXCEPTIONS.map(({ path }) => path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const exception of PANEL_EXCEPTIONS) {
      const file = FILES.find(({ path }) => path === exception.path);
      expect(file, `${exception.path}：文件已不存在，删掉这条`).toBeDefined();
      if (!file) continue;
      expect(isChatOverlay(file), `${exception.path}：已不是对话区浮层，删掉这条`).toBe(true);
      expect(PANEL_DECLARED.test(file.code), `${exception.path}：已声明，删掉这条`).toBe(false);
      expect(exception.reason.trim().length, `${exception.path}：要写理由`).toBeGreaterThan(5);
    }
  });
});
