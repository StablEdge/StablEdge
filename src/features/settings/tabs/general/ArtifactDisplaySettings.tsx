import { useTranslation } from "react-i18next";
import {
  PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END,
  PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR,
  setArtifactDisplayPref,
  useArtifactDisplayPref,
} from "../../../agent-outputs/artifactDisplayPrefs";
import { useArtifactOutputStore } from "../../../../stores/artifactOutputStore";
import { SettingsSection, SettingsToggleRow } from "../../ui/SettingsRows";

/** 两个提醒开关挂在「右侧产物栏」下面，缩进一级；产物栏关掉时变灰不可点。 */
const REMINDER_GROUP_CLASS = "divide-y divide-chat-divider pl-6";
const REMINDER_GROUP_DISABLED_CLASS = "opacity-60";

/**
 * 通用 › 对话 ›「产物展示」：右侧产物栏、每轮结束处两个主开关各自独立；
 * 有新产物时的两个提醒（弹出小窗 / 入口角标）与产物栏齿轮读写同一份设置。
 */
export function ArtifactDisplaySettings() {
  const { t } = useTranslation("settings");
  const showInSidebar = useArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR);
  const showAtTurnEnd = useArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END);
  const reminders = useArtifactOutputStore((state) => state.reminders);
  const setReminders = useArtifactOutputStore((state) => state.setReminders);

  return (
    <SettingsSection title={t("general.chat.artifacts.title")}>
      <SettingsToggleRow
        title={t("general.chat.artifacts.sidebar.title")}
        description={t("general.chat.artifacts.sidebar.desc")}
        checked={showInSidebar}
        onChange={(next) => setArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR, next)}
      />
      <div
        data-testid="artifact-reminder-rows"
        aria-disabled={!showInSidebar}
        className={`${REMINDER_GROUP_CLASS} ${showInSidebar ? "" : REMINDER_GROUP_DISABLED_CLASS}`}
      >
        <SettingsToggleRow
          title={t("general.chat.artifacts.peek.title")}
          description={t("general.chat.artifacts.peek.desc")}
          checked={reminders.peek}
          disabled={!showInSidebar}
          onChange={(next) => setReminders({ peek: next })}
        />
        <SettingsToggleRow
          title={t("general.chat.artifacts.badge.title")}
          checked={reminders.badge}
          disabled={!showInSidebar}
          onChange={(next) => setReminders({ badge: next })}
        />
      </div>
      <SettingsToggleRow
        title={t("general.chat.artifacts.turnEnd.title")}
        checked={showAtTurnEnd}
        onChange={(next) => setArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END, next)}
      />
    </SettingsSection>
  );
}
