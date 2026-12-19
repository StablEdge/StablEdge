/**
 * 截图按钮旁的设置弹层：快捷键、截图时隐藏本应用窗口、截完自动发送。
 * 没有全局快捷键的平台（Linux）不显示快捷键行；底部的操作说明讲的是本应用自己的框选层，只在有它的平台显示。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "../../../shared/ui/Switch";
import { logger } from "../../../platform/log";
import {
  isScreenshotOwnOverlay,
  screenshotSettingsSet,
  type ScreenshotSettingsPatch,
} from "../../../platform/screenshot";
import { SCREENSHOT_I18N } from "./constants";
import { HotkeyRecorder } from "./HotkeyRecorder";
import { isHotkeyAvailable, useScreenshotStore } from "./screenshotStore";

function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-2.5 py-2">
      <div className="min-w-0">
        <div className="text-caption text-fg">{label}</div>
        {hint && <div className="mt-0.5 text-micro text-fg-subtle">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function ScreenshotSettingsPopover() {
  const { t } = useTranslation("chat");
  const settings = useScreenshotStore((s) => s.settings);
  const setSettings = useScreenshotStore((s) => s.setSettings);

  const update = async (patch: ScreenshotSettingsPatch) => {
    try {
      setSettings(await screenshotSettingsSet(patch));
    } catch (error: unknown) {
      logger.warn("[screenshot] settings set failed", { error: String(error) });
    }
  };

  return (
    <div data-testid="screenshot-settings" className="w-72">
      {isHotkeyAvailable(settings?.hotkey_state) && (
        <SettingRow label={t(SCREENSHOT_I18N.HOTKEY)}>
          <HotkeyRecorder />
        </SettingRow>
      )}
      <SettingRow label={t(SCREENSHOT_I18N.HIDE_WINDOW)}>
        <Switch
          size="sm"
          animated
          checked={settings?.hide_window ?? false}
          disabled={!settings}
          ariaLabel={t(SCREENSHOT_I18N.HIDE_WINDOW)}
          onChange={(hide_window) => void update({ hide_window })}
        />
      </SettingRow>
      <SettingRow label={t(SCREENSHOT_I18N.AUTO_SEND)} hint={t(SCREENSHOT_I18N.AUTO_SEND_HINT)}>
        <Switch
          size="sm"
          animated
          checked={settings?.auto_send ?? false}
          disabled={!settings}
          ariaLabel={t(SCREENSHOT_I18N.AUTO_SEND)}
          onChange={(auto_send) => void update({ auto_send })}
        />
      </SettingRow>
      {isScreenshotOwnOverlay() && (
        <div className="mt-1 border-t border-line px-2.5 pb-1 pt-2 text-micro text-fg-subtle">
          {t(SCREENSHOT_I18N.FOOTER)}
        </div>
      )}
    </div>
  );
}
