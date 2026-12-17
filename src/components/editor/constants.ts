/**
 * 富编辑/渲染容器的字面量常量（单一来源）。
 *
 * 编辑工作区的尺寸由对话工作区的布局树分配（见 `workspaceLayoutTree`），本模块只提供
 * 最小宽度等阈值。其余偏好键名集中在此，避免散落字符串；体量阈值 / 可编辑扩展名白名单
 * 同样集中，供 `fileKind.ts` 分类决策引用。
 */

/**
 * UI 偏好键：各文件 error 级 diagnostics 数量的 JSON 快照（`{path: count}`）。
 * 持久化到后端 UI 偏好库，使文件树的错误红标跨应用重启保留。
 */
export const PREF_KEY_EDITOR_ERRORS = "editor.errorsByPath";

/**
 * UI 偏好键：各文件 warning 级 diagnostics 数量的 JSON 快照（`{path: count}`）。
 * 与 error 同款持久化，使文件树的警告（黄色）标记跨应用重启保留。
 */
export const PREF_KEY_EDITOR_WARNINGS = "editor.warningsByPath";

/** 错误标记落库防抖（ms）；与 useUiPreferences 写入防抖同量级。 */
export const EDITOR_ERRORS_PERSIST_DEBOUNCE_MS = 500;

/**
 * UI 偏好键：编辑器会话快照（已打开标签路径 + preview 态 + 激活标签）的 JSON。
 * 持久化到后端 UI 偏好库，使重启后自动重新打开上次的标签并恢复激活态。
 */
export const PREF_KEY_EDITOR_SESSION = "editor.session";

/** 编辑器会话快照落库防抖（ms）。 */
export const EDITOR_SESSION_PERSIST_DEBOUNCE_MS = 500;

/**
 * UI 偏好键：编辑器会话恢复哨兵 `{ startedAt, active }`。恢复开始时写入、稳定期后清空；
 * 启动时仍在说明上次恢复中途进程退出，本次进入安全模式（文件标签都不自动加载）。
 */
export const PREF_KEY_EDITOR_SESSION_RESTORING = "editor.session.restoring";

/** 哨兵清除后的取值（偏好库没有删除命令，写空串即视为不存在）。 */
export const EDITOR_RESTORE_SENTINEL_CLEARED = "";

/** 恢复完成后需稳定运行多久才清哨兵（ms）；覆盖事故中启动后 10～15 s 的崩溃窗口。 */
export const EDITOR_RESTORE_STABLE_MS = 20_000;

/** 文件标签延迟加载方式：auto 渲染到时自动加载；manual 需用户点「加载」（安全模式）。 */
export const EDITOR_TAB_DEFERRED = { AUTO: "auto", MANUAL: "manual" } as const;
export type EditorTabDeferred = (typeof EDITOR_TAB_DEFERRED)[keyof typeof EDITOR_TAB_DEFERRED];

/* ------------------------------------------------------------------ *
 * 编辑工作区分屏（split panes）常量
 *
 * 分屏组的**排布**已并入工作区布局树（见 `stores/workspaceLayoutTree`）：每个分屏组
 * 就是那棵树上的一个叶子，因此方向枚举、比例上下限、落点边判定都由布局树提供，这里
 * 只留编辑器自己的阈值与偏好键。
 * ------------------------------------------------------------------ */

/** 编辑工作区最多可拆分的分屏组数（散落在布局树各处也一并计数）。 */
export const EDITOR_MAX_PANES = 4;

/** 默认（单分屏）根 pane 的固定 id；迁移旧快照 / 重置布局时复用，保证确定性。 */
export const EDITOR_DEFAULT_PANE_ID = "pane-root";

/** 代码预设底栏终端分屏的固定 id；与官方「代码布局」配套，便于种类固定表对齐。 */
export const EDITOR_TERMINAL_PANE_ID = "pane-terminal";

/**
 * UI 偏好键：编辑工作区分屏快照（各 pane 的归属 tab / 激活 tab / 种类固定表）。
 * 独立于 `PREF_KEY_EDITOR_SESSION`（后者仍存扁平 tab 列表），便于回滚：读取失败时
 * 忽略此键，仍可按 session 快照恢复已打开标签。
 */
export const PREF_KEY_EDITOR_SPLIT_LAYOUT = "editor.splitLayout";

/** 分屏快照落库防抖（ms）。 */
export const EDITOR_SPLIT_LAYOUT_PERSIST_DEBOUNCE_MS = 500;

import { tEditor } from "../../i18n/t";

/**
 * 分屏快照的 schema 版本号。
 *
 * v2 起不再存 split 树——分屏组的排布挪到了工作区布局树里，这里只剩归属关系。
 */
export const EDITOR_SPLIT_LAYOUT_SCHEMA_VERSION = 2;

/** 标签 / pane 元素的 dataset 标记（供拖拽落点 hit-test，零魔法值集中维护）。 */
export const EDITOR_PANE_DATA_ATTR = "data-editor-pane-id";

/** 全局浏览历史最多保留条数（超出按时间淘汰最旧）。 */
export const BROWSER_HISTORY_MAX = 1000;

/**
 * model 打开后做一次 marker 兜底对账的延迟（ms）。
 *
 * 语言 worker 对「校验结果为干净」的文件**不会**触发 `onDidChangeMarkers`
 * （marker 从空到空无变化），导致"上轮会话遗留持久化错误、本次已修复"的文件
 * 打开后红名无法清除。打开后延迟对账一次：等 worker 大概率已校验完，再按当前
 * 实际 marker 数回填——干净文件归零、真有错的文件维持（worker 已先行标红）。
 */
export const MARKER_RECONCILE_DELAY_MS = 400;

/** 面板默认 / 最小宽度（px）。默认值只用于把旧版像素偏好迁移成布局树比例。 */
export const EDITOR_DEFAULT_WIDTH = 520;
export const EDITOR_MIN_WIDTH = 320;

/** Monaco 编辑器基础显示参数。 */
export const MONACO_FONT_SIZE = 13;
export const MONACO_TAB_SIZE = 2;
/**
 * 编辑器字体栈：拉丁字符走等宽字体，CJK 显式回落到无衬线黑体
 * （Windows「微软雅黑」/ macOS「苹方」/ 思源黑体），避免默认回落到宋体类衬线字体。
 */
export const MONACO_FONT_FAMILY =
  'Consolas, "Cascadia Code", "JetBrains Mono", Menlo, Monaco, "Courier New", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif';
/**
 * 竖向轨道宽（px），加宽便于点中 overview ruler 刻度；滑块与横向轨道走 paneScrollbarMetrics，本值须 ≥ 其占位。
 */
export const MONACO_SCROLLBAR_SIZE = 14;
/** 与 `index.css` 全局滚动条 / 终端主题同一组透明度（0.15 / 0.25 / 0.35）。 */
export const MONACO_SCROLLBAR_COLORS_LIGHT = {
  "scrollbarSlider.background": "#00000026",
  "scrollbarSlider.hoverBackground": "#00000040",
  "scrollbarSlider.activeBackground": "#00000059",
  "scrollbar.shadow": "#00000000",
};
export const MONACO_SCROLLBAR_COLORS_DARK = {
  "scrollbarSlider.background": "#ffffff26",
  "scrollbarSlider.hoverBackground": "#ffffff40",
  "scrollbarSlider.activeBackground": "#ffffff59",
  "scrollbar.shadow": "#00000000",
};

/** xterm 13px Consolas/Cascadia Mono 在默认 line-height 下的近似单元格尺寸。 */
export const TERMINAL_ESTIMATED_CELL_WIDTH_PX = 8;
export const TERMINAL_ESTIMATED_CELL_HEIGHT_PX = 17;
/** TerminalTabBody 当前 `px-4 py-2` 的总内边距。 */
export const TERMINAL_HORIZONTAL_PADDING_PX = 32;
export const TERMINAL_VERTICAL_PADDING_PX = 16;
export const TERMINAL_GRID_MIN_ROWS = 2;
export const TERMINAL_GRID_MIN_COLS = 2;

/** 在 xterm 尚未创建时，根据可用内容区域估算 PTY 首帧行列数。 */
export function estimateTerminalGrid(
  width: number,
  height: number,
): {
  rows: number;
  cols: number;
} {
  return {
    rows: Math.max(
      TERMINAL_GRID_MIN_ROWS,
      Math.floor((height - TERMINAL_VERTICAL_PADDING_PX) / TERMINAL_ESTIMATED_CELL_HEIGHT_PX),
    ),
    cols: Math.max(
      TERMINAL_GRID_MIN_COLS,
      Math.floor((width - TERMINAL_HORIZONTAL_PADDING_PX) / TERMINAL_ESTIMATED_CELL_WIDTH_PX),
    ),
  };
}

/**
 * 可编辑文本的体量上限（字节）。超过则只读展示并提示——Monaco 在超大文件上
 * 的 tokenize / diff 成本陡增，且本容器定位是"编辑工作文件"而非通用大文件查看器。
 */
export const MAX_EDITABLE_BYTES = 2 * 1024 * 1024;

/**
 * 文本标签整文件读入的上限（字节），与宿主 `FS_READ_TEXT_MAX_BYTES` 一致。超过则不读
 * 内容只显示占位：GB 级文件经 IPC 进 WebView2 会 OOM 闪退，且会随会话快照每次启动重放。
 */
export const MAX_OPENABLE_TEXT_BYTES = 16 * 1024 * 1024;

/** 图片 / PDF / Office 以 data URL 整体读入的上限，与宿主 `FS_READ_DATA_URL_MAX_BYTES` 一致。 */
export const MAX_DATA_URL_BYTES = 200 * 1024 * 1024;

/**
 * 行号槽 git diff 的逐行 LCS 安全上限：去掉公共前后缀后，差异中段任一侧超过此
 * 行数则跳过逐行对比（不画行号槽），避免整文件重写等极端场景下的 O(n·m) 开销。
 */
export const GIT_GUTTER_MAX_DIFF_LINES = 2000;

/**
 * 行号槽装饰的 CSS 类名（与 `src/index.css` 中的 `.sd-git-gutter-*` 规则配对）。
 * CSS 无法 import 常量，故 TS↔CSS 两侧约定一致；改名需同步两处。
 */
export const GIT_GUTTER_CLASS = {
  ADDED: "sd-git-gutter-added",
  MODIFIED: "sd-git-gutter-modified",
  DELETED: "sd-git-gutter-deleted",
} as const;

/**
 * 整行 diff 背景类名（VS Code 风格：新增/修改行铺浅色底，删除点上方加红色分割线）。
 * 与 `src/index.css` 的 `.sd-git-line-*` 规则配对，改名需同步两处。
 */
export const GIT_DIFF_LINE_CLASS = {
  ADDED: "sd-git-line-added",
  MODIFIED: "sd-git-line-modified",
  DELETED: "sd-git-line-deleted",
} as const;

/** 行号槽随内容变更重算的防抖（ms）。 */
export const GIT_GUTTER_RECOMPUTE_DEBOUNCE_MS = 250;

/* ------------------------------------------------------------------ *
 * 浏览器标签（编辑工作区内嵌 Chromium/WebView）常量
 *
 * 工程化强制要求：零魔法值。标签 id 前缀、WebView label 前缀、热标签上限、
 * 站点策略名、URL 允许 scheme 全部集中在此，禁止散落内联。
 * ------------------------------------------------------------------ */

/**
 * 浏览器标签的 `id` 前缀；完整 id = `browser:<uuid>`。文件标签 id 直接用其
 * 绝对路径（绝对路径不会以 `browser:` 开头），故不另设文件前缀常量。
 */
export const BROWSER_TAB_ID_PREFIX = "browser:";

/**
 * 浏览器标签内嵌 WebView 的 label 前缀。完整 label =
 * `browser-tab-<uuid>`，与宿主 `src-tauri/src/ipc/constants.rs::
 * BROWSER_TAB_PREFIX` 及 `browser_tab_label` 严格一致（改名需同步两处）。
 */
export const BROWSER_WEBVIEW_LABEL_PREFIX = "browser-tab-";

/**
 * 同时保活（hot：真实 WebView 实例存在）的浏览器标签上限。超过后按 LRU 把
 * 最久未访问、且未被 keepAlive 固定的 hot 标签降级（销毁 WebView → cold）。
 * 当前激活标签永远 hot，不计入回收候选。
 */
export const BROWSER_MAX_HOT_TABS = 3;

/** 浏览器标签运行态：见方案 §4。 */
export const BROWSER_TAB_STATE = {
  /** 真实 WebView 实例存在，切回无需重载（保留 DOM/JS/滚动/输入）。 */
  HOT: "hot",
  /** 仅保留 URL/标题/favicon/最后访问时间，切回时完整重载。 */
  COLD: "cold",
} as const;
export type BrowserTabState = (typeof BROWSER_TAB_STATE)[keyof typeof BROWSER_TAB_STATE];

/**
 * 站点级缓存 / profile 策略：见方案 §4。只保留会被创建的两种；旧快照里的其它字面量
 * 由 `editorPersistence.coercePolicy` 回落到 `external`。
 */
export const BROWSER_SITE_POLICY = {
  /** 本地 HTML / 静态服务预览，仅允许工作区路径。 */
  LOCAL_PREVIEW: "localPreview",
  /** 公网链接：持久化 URL/标题，但不自动授予本地文件访问。 */
  EXTERNAL: "external",
} as const;
export type BrowserSitePolicy = (typeof BROWSER_SITE_POLICY)[keyof typeof BROWSER_SITE_POLICY];

/**
 * 地址栏输入允许的 URL scheme 白名单（前端预校验）。只允许远端 / opaque scheme，
 * 拒绝 `file:` / `tauri:` / `asset:` 等本地 origin。
 *
 * 宿主 `src-tauri/src/commands/browser_tab/constants.rs::ALLOWED_URL_SCHEMES` 是最终防线，
 * 有意比这里多一个 `file`：本地 HTML 预览经 `absolutePathToFileUrl` 直接打开 `file://`，
 * 不走地址栏归一化，由宿主按工作区 scope 校验。两侧取值不要求一致。
 */
export const BROWSER_ALLOWED_URL_SCHEMES = ["http:", "https:", "data:", "about:"] as const;

/**
 * 浏览器标签 bounds 跟踪的亚像素阈值（物理 px）。`BrowserTabBody` 用 rAF 持续
 * 比对容器矩形（已按 devicePixelRatio 换算为物理像素），差值小于该阈值视为
 * 未变、跳过同步 IPC，避免亚像素抖动刷屏。
 */
export const BROWSER_BOUNDS_EPSILON_PX = 0.5;

/**
 * 窗口跨屏 / 最大化后 WebView2 边界的分阶段重校准时点。
 *
 * Windows 会先移动窗口，再更新显示器 DPI，最后重排主 WebView；不能只在单个延迟点
 * 读取一次，否则可能把 A 屏 DPR 换算出的旧物理尺寸提交给已经位于 B 屏的子 WebView。
 */
export const BROWSER_BOUNDS_RESYNC_DELAYS_MS = [0, 80, 180, 350, 700, 1200] as const;

/**
 * 浏览器标签 bounds 逐帧跟随的退出条件：连续这么多帧几何不变即停止 rAF，
 * 改为 {@link BROWSER_BOUNDS_IDLE_POLL_MS} 低频兜底。常驻 rAF 会让主 WebView
 * 每个 vsync 都跑一帧主线程，空闲时也有可观的渲染进程占用。
 */
export const BROWSER_BOUNDS_ACTIVE_FRAMES = 30;

/**
 * 几何稳定后的兜底轮询间隔。覆盖没有任何事件的位置漂移（如兄弟面板瞬间增删把定宽
 * 编辑区推走），最坏延迟一个间隔对齐。
 */
export const BROWSER_BOUNDS_IDLE_POLL_MS = 250;

/**
 * 内嵌浏览器 fit-to-width 自适配的参考宽度（CSS px）。分栏窄于该宽度时按
 * `分栏CSS宽 / 参考宽` 等比缩小子视图页面缩放，让定宽/桌面版网页整页可见；
 * 宽于该值则保持 100%，绝不放大。
 */
export const BROWSER_FIT_REFERENCE_WIDTH_PX = 960;

/** fit-to-width 的前端建议缩放下界；宿主会按页面真实宽度继续二次收敛到 0.2。 */
export const BROWSER_FIT_MIN_ZOOM = 0.25;

/** 缩放因子变更阈值：变化小于该值视为未变，跳过同步 IPC，避免 rAF 高频刷屏。 */
export const BROWSER_ZOOM_EPSILON = 0.01;

/** 浏览器下载完成提示横幅的自动消失时长（ms）。 */
export const BROWSER_DOWNLOAD_TOAST_MS = 4000;

/** "+" 新建浏览器标签的初始空白地址；用户随后在地址栏输入真实网址。 */
export const BROWSER_NEW_TAB_URL = "about:blank";

/**
 * 地址栏关键词搜索：输入解析不出 URL 时，用所选搜索引擎拼出搜索结果页 URL
 * （真实浏览器 omnibox 的常见行为）。`label` 是拉丁字母品牌名；百度这类中文界面另有
 * 叫法的由 `searchEngineLabel` 走语言包，展示一律经它取名。
 */
export type SearchEngineId = "baidu" | "google" | "bing";

export interface SearchEngineDef {
  readonly id: SearchEngineId;
  readonly label: string;
  readonly buildUrl: (query: string) => string;
}

export const SEARCH_ENGINES: readonly SearchEngineDef[] = [
  {
    id: "baidu",
    label: "Baidu",
    buildUrl: (query) => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
  },
  {
    id: "google",
    label: "Google",
    buildUrl: (query) => `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  },
  {
    id: "bing",
    label: "Bing",
    buildUrl: (query) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
  },
];

export const DEFAULT_SEARCH_ENGINE_ID: SearchEngineId = "baidu";

/** UI 偏好键：地址栏关键词搜索使用的默认搜索引擎（`SearchEngineId`）。 */
export const PREF_KEY_BROWSER_SEARCH_ENGINE = "browser.searchEngine";

/** 按 id 查找搜索引擎定义；未知 id（脏偏好值）回退第一个（百度）。 */
export function searchEngineDef(id: string): SearchEngineDef {
  return SEARCH_ENGINES.find((engine) => engine.id === id) ?? SEARCH_ENGINES[0]!;
}

/* ------------------------------------------------------------------ *
 * 编辑工作区主页（系统级，单例）
 *
 * 新建标签 / 编辑区无内容时打开的系统级主页：不绑定具体项目、不持页面运行态，
 * 故为单例（固定 id）。当前为空白占位，后续在此承载快捷入口 / 最近项目等。
 * ------------------------------------------------------------------ */

/** 主页标签的固定 id（单例命名空间，与 `browser:` / `subagent:` 同构，不撞文件绝对路径）。 */
export const HOME_TAB_ID = "home:main";

/**
 * 主编辑器删除/替换块的「红色旧行」view zone 单块最多预览行数；超出折叠为
 * 「…还有 N 行」。避免极端大块删除把视图撑爆，与 mini diff 的 4.5 行约束同理。
 */
export const GIT_DELETED_PREVIEW_MAX_LINES = 12;

/**
 * 主编辑器 view zone / 悬浮 hunk 操作条的 CSS 类名（与 `src/index.css` 中的
 * `.sd-git-deleted-zone*` 与 `.sd-git-hunk-actions*` 规则配对，改名需同步两处）。
 * monacoGitGutter 只建纯 DOM 挂这些类，样式集中在 CSS，避免散落内联数值。
 */
export const GIT_HUNK_CLASS = {
  DELETED_ZONE: "sd-git-deleted-zone",
  DELETED_ZONE_LINE: "sd-git-deleted-zone-line",
  DELETED_ZONE_MORE: "sd-git-deleted-zone-more",
  ACTIONS: "sd-git-hunk-actions",
  BTN: "sd-git-hunk-btn",
  BTN_CONFIRM: "sd-git-hunk-btn-confirm",
  BTN_CANCEL: "sd-git-hunk-btn-cancel",
} as const;

/**
 * 工具卡片内嵌迷你 diff 的显示参数：小字号 + 固定行高，高度按内容自适应但**最多
 * 约 4.5 行**（超出则容器内竖向滚动，视觉对齐"超过固定行数的输入气泡"）。
 */
export const MINI_DIFF_FONT_SIZE = 11;
export const MINI_DIFF_LINE_HEIGHT = 16;
export const MINI_DIFF_MAX_LINES = 4.5;
export const MINI_DIFF_MAX_HEIGHT = Math.round(MINI_DIFF_LINE_HEIGHT * MINI_DIFF_MAX_LINES);

/** 删除块预览折叠提示：`…还有 N 行`。 */
export function deletedMoreLabel(remaining: number): string {
  return tEditor("file.deletedMore", { count: remaining });
}
/**
 * `tool_permission_request` 事件的 file_edit 类型标记。
 * 必须与 Python `app.agent.services.file_approval.FILE_EDIT_KIND` 保持一致。
 */
export const FILE_EDIT_APPROVAL_KIND = "file_edit";

/** 该文件类型是否提供"预览/源码"切换（markdown / csv / html / svg），默认渲染。 */
export function canPreview(path: string): boolean {
  return /\.(md|markdown|mdx|csv|tsv|html?|svg)$/i.test(path);
}

/** 该文件是否可在浏览器标签中预览（HTML）。 */
export function canPreviewInBrowser(path: string): boolean {
  return /\.html?$/i.test(path);
}
