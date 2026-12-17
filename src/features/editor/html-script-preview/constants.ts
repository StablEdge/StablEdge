/**
 * 0.4.5 内嵌脚本预览（宿主 `src-tauri/src/html_preview`，独立回环端口）。偏好存在 UI 偏好库
 * （`useUiPreferences`，宿主 ui_prefs.db），全局一个值，跨重启保留。
 *
 * 旧版偏好键 `editor.htmlScriptPreview`（自动在右侧开浏览器标签）已随旧实现删除；用户偏好库里
 * 残留的旧值不再读取，也不清理。
 */

/** 带脚本的页面是否在内嵌预览里直接运行脚本。值为 {@link RUN_SCRIPTS_PREF}。 */
export const PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS = "editor.htmlPreview.runScripts";
/** 工作区内页面的默认联网档位。值为 `HtmlPreviewNetwork`。 */
export const PREF_KEY_HTML_PREVIEW_NETWORK = "editor.htmlPreview.network";

export const RUN_SCRIPTS_PREF = { ON: "on", OFF: "off" } as const;
export type RunScriptsPref = (typeof RUN_SCRIPTS_PREF)[keyof typeof RUN_SCRIPTS_PREF];
export const DEFAULT_RUN_SCRIPTS_PREF: RunScriptsPref = RUN_SCRIPTS_PREF.ON;

/** 与生成物 `HtmlPreviewNetwork` 一一对应；顺序即预览条下拉里的顺序。 */
export const HTML_PREVIEW_NETWORK = {
  OFFLINE: "offline",
  RESOURCES: "resources",
  FULL: "full",
} as const;
export const HTML_PREVIEW_NETWORK_ORDER = [
  HTML_PREVIEW_NETWORK.OFFLINE,
  HTML_PREVIEW_NETWORK.RESOURCES,
  HTML_PREVIEW_NETWORK.FULL,
] as const;
/** 工作区内页面默认「仅加载资源」（Q4）；工作区外一律默认「不联网」（Q3），见 `resolveNetwork`。 */
export const DEFAULT_HTML_PREVIEW_NETWORK = HTML_PREVIEW_NETWORK.RESOURCES;

/**
 * 脚本 iframe 的 sandbox。`allow-same-origin` 指的是预览端口自己的源（与主窗口不同源），
 * 页面要用 localStorage、模块脚本、Worker 都靠它；碰不到宿主。不给 popups / top-navigation /
 * downloads / modals（Q7：alert / confirm 静默失效）。iframe 的 `allow` 留空。
 */
export const HTML_SCRIPT_FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms";

/** 开会话遇到 `HTML_PREVIEW_UNAVAILABLE`（宿主刚启动、端口还没绑好）时，隔这么久重试一次。 */
export const SESSION_OPEN_RETRY_DELAY_MS = 1500;

/** 保存、依赖文件变化、点「重新运行」挤在一起时合并成一次重载。 */
export const SCRIPT_RELOAD_DEBOUNCE_MS = 300;
/** 提示条最多列这么多条没加载的资源（同一地址只记一次）。 */
export const SCRIPT_ISSUES_MAX = 50;
/** iframe 地址上的重载序号参数：同一会话重新加载页面靠它让 src 变化（宿主忽略查询串，响应 no-store）。 */
export const SCRIPT_RELOAD_QUERY = "se-reload";

/** 开评论后等页面交回冻结快照的上限；超时按静态内容评论。 */
export const FREEZE_TIMEOUT_MS = 3000;

/** 桥消息的 channel，与 `src-tauri/src/html_preview/bridge.js` 的 `CHANNEL` 一致。 */
export const BRIDGE_CHANNEL = "stabledge.htmlPreview";
