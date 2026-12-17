/**
 * 安装对话框「启动方式」的清单派生，纯函数（用户 11-14：外置窗口插件装完要能一步打开，
 * 「安装后可以设置为常驻或者手动」，安装页可以快捷选择）。
 *
 * 主窗口判定与入口分发同一口径：`entities/knowledge-plugin/windowLaunch.ts`。
 * 安装后的副作用（设启动方式、开主窗口）在 `pluginInstallLaunch.ts`，这里不引 store，
 * 审阅框只依赖本文件。
 */
import type { PluginManifest } from "../../generated/commands";
import { launchWindowIdFromManifest } from "../plugin-workspace/pluginLaunchWindow";

/** 取值与 `pluginActivationStore` 的 `PluginActivationMode` 一致，可直接交给 `setMode`。 */
export const PLUGIN_INSTALL_LAUNCH_MODE = {
  RESIDENT: "resident",
  ON_DEMAND: "on_demand",
} as const;

export type PluginInstallLaunchMode =
  (typeof PLUGIN_INSTALL_LAUNCH_MODE)[keyof typeof PLUGIN_INSTALL_LAUNCH_MODE];

export interface PluginInstallMainWindow {
  workspaceId: string;
  windowId: string;
  /** 作者希望它随应用启动打开（`open_on_startup: true`）：首次安装时预选「常驻」。 */
  openOnStartup: boolean;
}

/** 清单里全部主窗口（每个有主窗口的 workspace 一个），按 workspace 声明顺序。 */
export function manifestMainWindows(manifest: PluginManifest): PluginInstallMainWindow[] {
  const workspaces = manifest.contributions?.workspaces ?? manifest.workspaces ?? [];
  const windows = manifest.contributions?.windows ?? [];
  return workspaces.flatMap<PluginInstallMainWindow>((workspace) => {
    const windowId = launchWindowIdFromManifest(manifest, workspace.id);
    if (!windowId) return [];
    const declared = windows.find((item) => item.id === windowId);
    return [
      { workspaceId: workspace.id, windowId, openOnStartup: declared?.open_on_startup === true },
    ];
  });
}

/**
 * 对话框里预选的启动方式：重装时沿用当前值；首次安装默认「手动」，任一主窗口写了
 * `open_on_startup: true` 时预选「常驻」。
 */
export function defaultInstallLaunchMode(
  mainWindows: readonly PluginInstallMainWindow[],
  currentLaunchMode: PluginInstallLaunchMode | null | undefined,
): PluginInstallLaunchMode {
  if (currentLaunchMode) return currentLaunchMode;
  return mainWindows.some((item) => item.openOnStartup)
    ? PLUGIN_INSTALL_LAUNCH_MODE.RESIDENT
    : PLUGIN_INSTALL_LAUNCH_MODE.ON_DEMAND;
}
