import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import {
  closePluginWindow,
  focusPluginWindow,
  listPluginWindows,
  listenPluginWindowChanged,
  type PluginWindowInfo,
} from "../../platform/pluginWindows";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
} from "../settings/ui/SettingsRows";
import { PLUGIN_WINDOW_LOG_TAG } from "./constants";

/**
 * 设置 → 插件里的「插件窗口」列表（方案 §8 宿主控制的退出入口）：列出打开中的插件窗口
 * （含隐藏任务栏项、无框的），逐个聚焦或关闭。宿主列表发起的关闭记为 `reason = user`。
 * 没有打开的窗口时整节不显示。
 */
export function PluginWindowList() {
  const { t } = useTranslation("workspace");
  const [windows, setWindows] = useState<PluginWindowInfo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void listPluginWindows()
      .then(setWindows)
      .catch((error: unknown) => {
        logger.warn(`${PLUGIN_WINDOW_LOG_TAG} list failed`, { error: String(error) });
      });
  }, []);

  useEffect(() => {
    refresh();
    const off = listenPluginWindowChanged(refresh).catch(() => null);
    return () => {
      void off.then((dispose) => dispose?.());
    };
  }, [refresh]);

  const act = async (handle: string, action: typeof focusPluginWindow) => {
    setBusy(handle);
    try {
      await action({ window_handle: handle });
    } catch (error: unknown) {
      logger.warn(`${PLUGIN_WINDOW_LOG_TAG} list action failed`, { error: String(error) });
      refresh();
    } finally {
      setBusy(null);
    }
  };

  if (windows.length === 0) return null;

  return (
    <SettingsSection
      title={t("pluginWindow.listTitle")}
      description={t("pluginWindow.listDescription")}
    >
      {windows.map((item) => (
        <div key={item.window_handle} data-plugin-window-item={item.window_handle}>
          <SettingsControlRow
            title={item.title}
            description={item.taskbar ? undefined : t("pluginWindow.hiddenFromTaskbar")}
          >
            <div className="flex justify-end gap-1.5">
              <SettingsActionButton
                inline
                disabled={busy !== null}
                onClick={() => void act(item.window_handle, focusPluginWindow)}
              >
                {t("pluginWindow.focus")}
              </SettingsActionButton>
              <SettingsActionButton
                inline
                disabled={busy !== null}
                onClick={() => void act(item.window_handle, closePluginWindow)}
              >
                {t("pluginWindow.close")}
              </SettingsActionButton>
            </div>
          </SettingsControlRow>
        </div>
      ))}
    </SettingsSection>
  );
}
