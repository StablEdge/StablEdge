/**
 * 磁盘变化同步（disk-sync）的常量：触发来源、日志前缀、HTML 依赖解析用的正则。
 */

/** 触发一次磁盘同步的来源（写进日志，便于区分是谁触发的刷新）。 */
export const DISK_SYNC_SOURCE = {
  /** 本窗口主对话流里的写盘工具结果。 */
  TOOL_RESULT: "tool-result",
  /** 子代理（含后台子代理）的写盘工具结果。 */
  SUBAGENT: "subagent",
  /** 用户在编辑器里保存。 */
  SAVE: "save",
  /** 一轮对话结束。 */
  TURN_END: "turn-end",
  /** 窗口重新聚焦。 */
  FOCUS: "focus",
  /** 宿主文件监听事件。 */
  FS_WATCH: "fs-watch",
} as const;
export type DiskSyncSource = (typeof DISK_SYNC_SOURCE)[keyof typeof DISK_SYNC_SOURCE];

/**
 * 窗口聚焦触发的全量核对，两次开始之间至少隔这么久：来回切窗口时不会每次都把所有标签
 * stat 一遍。窗口内再聚焦只补一次尾随核对，外部改动最多晚这么久被发现。
 */
export const FOCUS_DISK_SYNC_MIN_INTERVAL_MS = 2_000;

/** 每批同步的 info 日志前缀。 */
export const DISK_SYNC_LOG_PREFIX = "[disk-sync]";

/** 日志里「全量刷新」时路径数的占位。 */
export const DISK_SYNC_ALL_PATHS = "all";

/** 快照里「文件不存在 / stat 失败」的修改时间占位（真实修改时间不会是负数）。 */
export const DISK_SNAPSHOT_MISSING = -1;

/** 超过这个大小的 HTML 不再读入解析依赖，只看页面自身。 */
export const HTML_DEPENDENCY_SCAN_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 页面依赖的本地资源所在的标签：样式表、脚本、图片、媒体、内嵌框架。
 * `<a href>` 这类导航链接不算依赖。
 */
export const HTML_DEPENDENCY_TAG_RE =
  /<(?:link|script|img|source|video|audio|iframe|embed)\b[^>]*>/gi;

/** 标签里指向资源的属性值（双引号 / 单引号 / 无引号三种写法）。 */
export const HTML_DEPENDENCY_ATTR_RE =
  /\s(?:href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/** 正文里含脚本（内嵌预览不执行脚本，需要提示用户）。 */
export const HTML_SCRIPT_TAG_RE = /<script\b/i;

/**
 * 从外部地址引库：`<script src="https://…">` / `src="//…"`，或 `<link rel=modulepreload>`
 * 指向外部地址（Q186-A1，例如从 CDN 引 three.js）。
 */
export const HTML_EXTERNAL_SCRIPT_SRC_RE =
  /<(?:script\b[^>]*\ssrc|link\b[^>]*\srel\s*=\s*["']?modulepreload[^>]*\shref)\s*=\s*["']?(?:https?:)?\/\//i;

// ── 浏览器标签预览的递归引用链（Q186-A2）──────────────────────────────

/** 从页面出发最多递归几层引用（页面本身是第 0 层）。 */
export const PREVIEW_CHAIN_MAX_DEPTH = 8;

/** 引用链最多收多少个文件（不含页面本身），防止大工程每次同步都读几百个文件。 */
export const PREVIEW_CHAIN_MAX_FILES = 200;

/**
 * 引用链上的文件改了，等这么久没有新的改动再重载：agent 往往连写好几个模块，
 * 合成一次刷新。页面本身与它直接引用的资源仍然立即重载（与改动前一致）。
 */
export const PREVIEW_CHAIN_RELOAD_DEBOUNCE_MS = 400;

/** 引用链只追这几类文件（小写扩展名）；贴图、模型等不追也不监控。 */
export const PREVIEW_CHAIN_HTML_EXTENSIONS: readonly string[] = ["html", "htm"];
export const PREVIEW_CHAIN_CSS_EXTENSIONS: readonly string[] = ["css"];
export const PREVIEW_CHAIN_JS_EXTENSIONS: readonly string[] = ["js", "mjs", "cjs"];

/** 路径里出现这些目录段就不追（依赖包、版本库）。 */
export const PREVIEW_CHAIN_EXCLUDED_SEGMENTS: readonly string[] = ["node_modules", ".git"];

/** 会被加载的 `<link rel>`；`<a href>` 和其它 rel（icon、canonical…）不算引用。 */
export const PREVIEW_CHAIN_LINK_RELS: readonly string[] = [
  "stylesheet",
  "modulepreload",
  "preload",
];

/** 标签上某个属性的值（双引号 / 单引号 / 无引号）；`{name}` 由调用方替换成属性名。 */
const ATTR_VALUE = String.raw`\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`;
export const PREVIEW_CHAIN_SRC_ATTR_RE = new RegExp(String.raw`\ssrc${ATTR_VALUE}`, "i");
export const PREVIEW_CHAIN_HREF_ATTR_RE = new RegExp(String.raw`\shref${ATTR_VALUE}`, "i");
export const PREVIEW_CHAIN_REL_ATTR_RE = new RegExp(String.raw`\srel${ATTR_VALUE}`, "i");

/** `<script ...>正文</script>`：外链取 src，内联模块取正文里的 import。 */
export const PREVIEW_CHAIN_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
export const PREVIEW_CHAIN_LINK_TAG_RE = /<link\b[^>]*>/gi;
export const PREVIEW_CHAIN_IFRAME_TAG_RE = /<iframe\b[^>]*>/gi;

/** JS：`import x from "…"`、`export … from "…"`。 */
export const PREVIEW_CHAIN_JS_FROM_RE =
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*["']([^"'\n]+)["']/g;
/** JS：副作用导入 `import "…"`。 */
export const PREVIEW_CHAIN_JS_BARE_IMPORT_RE = /\bimport\s*["']([^"'\n]+)["']/g;
/** JS：字面量动态导入 `import("…")`。 */
export const PREVIEW_CHAIN_JS_DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g;
/** JS：`new URL("…", import.meta.url)`（只有指向 js 的才进链，见扩展名过滤）。 */
export const PREVIEW_CHAIN_JS_META_URL_RE =
  /\bnew\s+URL\s*\(\s*["']([^"'\n]+)["']\s*,\s*import\.meta\.url\s*\)/g;
/** JS 里只追相对路径；裸模块名（`three`，走 importmap / CDN）与外链不追。 */
export const PREVIEW_CHAIN_JS_RELATIVE_RE = /^\.{1,2}\//;

/** CSS：`@import "…"` / `@import url(…)`。 */
export const PREVIEW_CHAIN_CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?/gi;
