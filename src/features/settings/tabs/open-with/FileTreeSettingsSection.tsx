import { useTranslation } from "react-i18next";
import { hostTextKey } from "../../../../platform/linuxTextKeys";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  FS_WATCH_PREF_OFF,
  FS_WATCH_PREF_ON,
  PREF_KEY_FS_WATCH_ENABLED,
} from "../../../fs-watch/constants";
import { SettingsSection, SettingsToggleRow } from "../../ui/SettingsRows";
import { settingsSearchTarget } from "../../ui/settingsSearchTarget";

/**
 * 系统与插件 › 打开方式 › 文件树：外部改了项目文件后文件树是否自动刷新（fs-watch）。
 * 0.4.6 从「通用 › 对话」挪来，偏好键和读写不变。搜「文件同步」也落到这一行。
 */
export function FileTreeSettingsSection() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  const fsWatchEnabled =
    useUiPreferences((s) => s.values[PREF_KEY_FS_WATCH_ENABLED]) !== FS_WATCH_PREF_OFF;

  return (
    <SettingsSection title={t("general.fsWatch.sectionTitle")}>
      <div {...settingsSearchTarget([t("general.fsWatch.searchAlias")])}>
        <SettingsToggleRow
          title={t("general.fsWatch.title")}
          description={t(hostTextKey("general.fsWatch.desc"))}
          checked={fsWatchEnabled}
          onChange={(next) =>
            setPref(PREF_KEY_FS_WATCH_ENABLED, next ? FS_WATCH_PREF_ON : FS_WATCH_PREF_OFF)
          }
        />
      </div>
    </SettingsSection>
  );
}
