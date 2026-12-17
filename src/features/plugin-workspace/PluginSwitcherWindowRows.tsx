import { X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { closePluginWindow, focusPluginWindow } from "../../platform/pluginWindows";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import type { OpenLaunchWindow } from "./openLaunchWindows";
import { pluginLabel, workspaceTitle } from "./pluginWorkspaceLabels";

function act(handle: string, action: typeof focusPluginWindow): void {
  void action({ window_handle: handle }).catch((error: unknown) => {
    logger.warn("[plugin-workspace] launch window action failed", { error: String(error) });
  });
}

/** 标题栏插件菜单「已打开」里的窗口行：点击聚焦窗口，✕ 关闭窗口（宿主记 reason = user）。 */
export function OpenLaunchWindowRow({ row, locale }: { row: OpenLaunchWindow; locale: string }) {
  const { t } = useTranslation("workspace");
  const handle = row.window.window_handle;
  return (
    <div
      data-plugin-open-window={row.leafId}
      className="flex items-center gap-1 rounded-md hover:bg-surface-hover"
    >
      <button
        type="button"
        onClick={() => act(handle, focusPluginWindow)}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
      >
        <PluginIcon
          pluginId={row.definition.pluginId}
          hasIcon={row.definition.hasIcon}
          sizePx={28}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body text-fg">
            {workspaceTitle(row.definition, locale)}
          </span>
          <span className="block truncate text-micro text-fg-muted">
            {pluginLabel(row.definition, locale)}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => act(handle, closePluginWindow)}
        className="mr-1 rounded p-1 text-fg-muted hover:bg-surface-active hover:text-fg"
        aria-label={t("pluginWindow.close")}
      >
        <X size={15} />
      </button>
    </div>
  );
}
