/**
 * 插件入口分发（manifest `windows[].launch`，用户拍板 Q93：「外置的插件可以不要面板」；
 * 11-14 定：外置窗口插件缺省不建面板，主窗口判定见 `entities/knowledge-plugin/windowLaunch.ts`）。
 *
 * 侧栏 / 切换器、对话插件选择器、标题栏、个人信息条菜单这些**用户手势**入口都经这里：
 * - 锚点 workspace 有主窗口（`launchWindowId`）→ 以 `user_activated: true` 开窗；
 *   主窗口是单实例（判定规则与安装校验保证），已开着时宿主只聚焦，不开第二个；
 * - 其余 → 维持原来的 `usePluginWorkspaceStore.open`（面板）。
 *
 * 直接用 `platform/pluginWindows.openPluginWindow`（与 `openPluginWindowFromHost` 同一调用，
 * 不带 instance_id）：经 `usePluginWindowBridge` 会把 plugin-pages 拉进来，形成循环依赖。
 *
 * 开窗失败时统一在这里弹全局提示（`pluginEntryLaunchNotice.ts`），各入口不用各自处理。
 */
import type { PluginWorkspacePlacement } from "../../generated/commands";
import { logger } from "../../platform/log";
import { openPluginWindow } from "../../platform/pluginWindows";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import { usePluginWorkspaceStore } from "../plugin-workspace/pluginWorkspaceStore";
import { PLUGIN_WINDOW_LOG_TAG } from "./constants";
import { isWindowPermissionDenied, notifyPluginEntryWindowFailed } from "./pluginEntryLaunchNotice";

/** 入口点击的结果：开了窗口、走了面板，或开窗失败（已记日志并提示用户）。 */
export type PluginEntryOutcome = "window" | "panel" | "window_failed";

type LaunchCandidate = Pick<AvailablePluginWorkspace, "pluginId" | "launchWindowId"> & {
  workspace: { id: string };
};

/** `plugin` 的锚点 workspace 是 `workspaceId` 且有主窗口时，返回该窗口 id。 */
export function resolveLaunchWindow(
  plugin: LaunchCandidate | null | undefined,
  workspaceId: string,
): string | null {
  if (!plugin || plugin.workspace.id !== workspaceId) return null;
  return plugin.launchWindowId ?? null;
}

export interface OpenPluginEntryOptions {
  definition: AvailablePluginWorkspace;
  placement?: PluginWorkspacePlacement;
  threadKey?: string;
  /** 只在走面板时执行（例如切回对话页）；开窗时不切页面。 */
  beforePanel?: () => void;
  /**
   * 调用方自己会就地显示开窗失败（如「/」菜单的失败行）：一般失败不再弹全局提示，免得提示两次；
   * 窗口权限被拒仍弹，因为只有全局提示能把用户带去授权。
   */
  callerShowsFailure?: boolean;
}

/** 用户点了插件入口。只能从用户手势调用：开窗会以 `user_activated: true` 提交给宿主。 */
export async function openPluginEntry({
  definition,
  placement,
  threadKey,
  beforePanel,
  callerShowsFailure = false,
}: OpenPluginEntryOptions): Promise<PluginEntryOutcome> {
  const windowId = resolveLaunchWindow(definition, definition.workspace.id);
  if (windowId) {
    try {
      await openPluginWindow({
        plugin_id: definition.pluginId,
        window_id: windowId,
        user_activated: true,
      });
      return "window";
    } catch (error: unknown) {
      // 不回退到面板：launch=window 的插件没有面板（Q93）。
      logger.warn(`${PLUGIN_WINDOW_LOG_TAG} launch window open failed`, {
        pluginId: definition.pluginId,
        windowId,
        error: String(error),
      });
      if (!callerShowsFailure || isWindowPermissionDenied(error)) {
        notifyPluginEntryWindowFailed(definition, error);
      }
      return "window_failed";
    }
  }
  beforePanel?.();
  await usePluginWorkspaceStore.getState().open(definition, placement, threadKey);
  return "panel";
}
