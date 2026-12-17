import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { SettingsSection, SettingsToggleRow } from "../settings/ui/SettingsRows";

/** 与宿主 `plugin::window::web::open::PREF_KEY_WEB_ANY_ENABLED` 一致。 */
export const PREF_KEY_PLUGIN_WINDOW_WEB_ANY = "plugin_window.web_any_enabled";
const PREF_VALUE_ENABLED = "true";
const PREF_VALUE_DISABLED = "false";

/**
 * 设置 → 插件 → 开发者：任意网页窗口（`web_any`，L3）总开关，默认关闭。
 * 关闭时宿主拒绝打开 `web_any` 窗口（`PLUGIN_WINDOW_WEB_ANY_DISABLED`）；白名单网页不受影响。
 */
export function WebAnyDeveloperToggle() {
  const { t } = useTranslation("kb");
  const enabled = useUiPreferences(
    (s) => s.values[PREF_KEY_PLUGIN_WINDOW_WEB_ANY] === PREF_VALUE_ENABLED,
  );
  const setPreference = useUiPreferences((s) => s.set);
  return (
    <SettingsSection title={t("plugins.settings.developerTitle")}>
      <SettingsToggleRow
        title={t("plugins.settings.webAny")}
        description={t("plugins.settings.webAnyHint")}
        checked={enabled}
        onChange={(next) =>
          setPreference(
            PREF_KEY_PLUGIN_WINDOW_WEB_ANY,
            next ? PREF_VALUE_ENABLED : PREF_VALUE_DISABLED,
          )
        }
      />
    </SettingsSection>
  );
}
