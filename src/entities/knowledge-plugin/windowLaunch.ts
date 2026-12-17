/**
 * workspace 的「主窗口」判定（manifest `contributions.windows[].launch`）。有主窗口的 workspace
 * 没有面板：用户入口点开它时直接开主窗口，workspace 只作授权锚点，任何路径都不渲染它的页面。
 *
 * 用户 11-14 定：外置窗口插件缺省不建面板，作者写 `launch: "panel"` 才保留面板（取代 Q93
 * 中「不要面板需作者声明」的部分）。规则按 workspace 逐条判定：
 * 1. 有窗口写了 `launch: "window"` → 它是主窗口；
 * 2. 否则有窗口写了 `launch: "panel"` → 保留面板，没有主窗口；
 * 3. 否则清单顺序第一个「单实例且没有 `content`」的窗口是主窗口；
 * 4. 都不满足 → 普通面板。
 * 显式 `launch: "workspace"` 与不写等价：缺省值不进签名字节，两者在规范化后无法区分。
 *
 * 放在 entities 层：插件适配器（entities）与目录映射、安装摘要、store 守卫、入口分发（features，
 * 经 `features/plugin-workspace/pluginLaunchWindow` 再导出）共用同一口径，依赖方向不反转。
 * 纯函数、无依赖；manifest 一律按 unknown 读，不依赖生成类型里 `PluginWindowLaunch` 的取值。
 */

/** manifest `windows[].launch` 取值（与 Rust `PluginWindowLaunch` 一致）。 */
export const PLUGIN_WINDOW_LAUNCH = {
  WORKSPACE: "workspace",
  WINDOW: "window",
  PANEL: "panel",
} as const;

/** 与 Rust `single_instance` 的 `default_true` 同口径：字段缺失按单实例处理。 */
const SINGLE_INSTANCE_DEFAULT = true;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function manifestWindows(manifest: unknown): UnknownRecord[] {
  const contributions = isRecord(manifest) ? manifest.contributions : null;
  const windows = isRecord(contributions) ? contributions.windows : null;
  return Array.isArray(windows) ? windows.filter(isRecord) : [];
}

function windowId(window: UnknownRecord): string | null {
  return typeof window.id === "string" ? window.id : null;
}

function isSingleInstance(window: UnknownRecord): boolean {
  const value = window.single_instance;
  return typeof value === "boolean" ? value : SINGLE_INSTANCE_DEFAULT;
}

/** 第 3 条的候选：单实例（再点入口只聚焦），且加载的是 workspace 自己的页面而不是网页。 */
function isImplicitMainWindow(window: UnknownRecord): boolean {
  return isSingleInstance(window) && window.content == null && windowId(window) !== null;
}

/**
 * 锚定 `workspaceId` 的主窗口 id；没有主窗口（即该 workspace 渲染面板）时返回 `null`。
 * 旧 Host / 旧包缺字段时同样返回 `null`。安装校验保证至多一个 `launch: "window"` 且它不与
 * `panel` 同处一个 workspace；这里仍按清单顺序取第一个，不猜测。
 */
export function launchWindowIdFromManifest(manifest: unknown, workspaceId: string): string | null {
  const anchored = manifestWindows(manifest).filter((window) => window.workspace === workspaceId);
  const explicit = anchored.find(
    (window) => window.launch === PLUGIN_WINDOW_LAUNCH.WINDOW && windowId(window) !== null,
  );
  if (explicit) return windowId(explicit);
  if (anchored.some((window) => window.launch === PLUGIN_WINDOW_LAUNCH.PANEL)) return null;
  const implicit = anchored.find(isImplicitMainWindow);
  return implicit ? windowId(implicit) : null;
}
