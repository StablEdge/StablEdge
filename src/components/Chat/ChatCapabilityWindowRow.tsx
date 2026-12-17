/**
 * 「能力」选择器里的外置窗口插件行（用户 11-14 定：手动 = 在这里点一下打开，再点一下关闭）。
 *
 * 开 / 关只看主窗口此刻是否开着（宿主 `plugin_window_list`），与对话锚点无关：窗口是进程级的，
 * 不属于某个对话。打开走与侧栏同一个入口分发（`openPluginEntry`，以用户手势开窗）；关闭按
 * 句柄关，宿主记为「用户关闭」，本次运行内常驻也不会再把它拉起来。
 */
import { useTranslation } from "react-i18next";
import { PluginIcon } from "../../features/knowledge-plugins/PluginIcon";
import { openPluginEntry } from "../../features/plugin-window/pluginEntryLaunch";
import { findOpenWindow } from "../../features/plugin-window/useOpenPluginWindows";
import {
  activationMode,
  type PluginActivationState,
} from "../../features/plugin-workspace/pluginActivationStore";
import type { AvailablePluginWorkspace } from "../../features/plugin-workspace/pluginWorkspaceCatalog";
import { pluginLabel, workspaceTitle } from "../../features/plugin-workspace/pluginWorkspaceLabels";
import { logger } from "../../platform/log";
import { closePluginWindow, type PluginWindowInfo } from "../../platform/pluginWindows";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";

const LOG_TAG = "[capability-picker]";

/** 选择器里一行外置窗口插件：主窗口开着就算已启用（进左列）。 */
export interface CapabilityWindowRowState {
  kind: "window";
  definition: AvailablePluginWorkspace;
  leafId: ReturnType<typeof pluginLeafId>;
  /** 主窗口开着时的窗口信息；没开为 `undefined`。 */
  openWindow: PluginWindowInfo | undefined;
  /** 用户在设置页选了「常驻」。 */
  resident: boolean;
}

/** 由有主窗口（`launchWindowId`）的工作区定义算出这一行的状态。 */
export function capabilityWindowRow(
  definition: AvailablePluginWorkspace,
  openWindows: readonly PluginWindowInfo[],
  modes: PluginActivationState["modes"],
): CapabilityWindowRowState {
  const { pluginId, launchWindowId } = definition;
  return {
    kind: "window",
    definition,
    leafId: pluginLeafId(pluginId, definition.workspace.id),
    openWindow: findOpenWindow(openWindows, pluginId, launchWindowId),
    resident: activationMode({ modes }, pluginId) === "resident",
  };
}

export interface ChatCapabilityWindowRowProps {
  row: CapabilityWindowRowState;
  threadKey: string;
  locale: string;
  className: string;
  iconSizePx: number;
}

export function ChatCapabilityWindowRow({
  row,
  threadKey,
  locale,
  className,
  iconSizePx,
}: ChatCapabilityWindowRowProps) {
  const { t } = useTranslation("chat");
  const { definition, openWindow, resident } = row;
  const opened = openWindow !== undefined;
  const toggle = () => {
    if (!openWindow) {
      void openPluginEntry({ definition, threadKey });
      return;
    }
    void closePluginWindow({ window_handle: openWindow.window_handle }).catch((error: unknown) => {
      logger.warn(`${LOG_TAG} close plugin window failed`, {
        pluginId: definition.pluginId,
        error: String(error),
      });
    });
  };
  return (
    <button
      type="button"
      role="option"
      aria-selected={opened}
      title={t(opened ? "picker.plugin.closeWindow" : "picker.plugin.openWindow")}
      // 与工作区插件一致：点一下开 / 关，弹层保持展开便于连续调整。
      onClick={toggle}
      className={className}
    >
      <PluginIcon pluginId={definition.pluginId} hasIcon={definition.hasIcon} sizePx={iconSizePx} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fg">{workspaceTitle(definition, locale)}</span>
        <span className="block truncate text-micro text-fg-subtle">
          {pluginLabel(definition, locale)}
        </span>
      </span>
      {resident && (
        <span
          className="shrink-0 text-micro text-success"
          title={t("picker.plugin.windowResidentHint")}
        >
          {t("picker.plugin.windowResident")}
        </span>
      )}
    </button>
  );
}
