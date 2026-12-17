import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Settings } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay";
import { SwitchTrack } from "../../shared/ui/Switch";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import type { ArtifactReminderPrefs } from "../../stores/artifactOutputPrefs";
import {
  ARTIFACT_PANEL_ICON_BUTTON_CLASS,
  ARTIFACT_PANEL_ICON_SIZE,
  ARTIFACT_SETTINGS_HEADING_CLASS,
  ARTIFACT_SETTINGS_ITEM_CLASS,
  ARTIFACT_SETTINGS_MENU_CLASS,
  ARTIFACT_SETTINGS_MUTED_CLASS,
  ARTIFACT_SETTINGS_TRIGGER_CLASS,
} from "./drawerConstants";

const MENU_OFFSET_PX = 6;
const REMINDER_KEYS: (keyof ArtifactReminderPrefs)[] = ["peek", "badge"];

/** 标题栏的齿轮：有新产物时怎么提醒（弹出小窗 / 入口角标），两个滑块开关。 */
export function ArtifactPanelSettings() {
  const { t } = useTranslation("artifacts");
  const reminders = useArtifactOutputStore((state) => state.reminders);
  const setReminders = useArtifactOutputStore((state) => state.setReminders);
  const [open, setOpen] = useState(false);
  const allOff = !reminders.peek && !reminders.badge;
  const label = t(allOff ? "settings.labelMuted" : "settings.label");

  // 菜单挂在 body 上，点它在抽屉看来是「点到外面」。
  useEffect(() => {
    if (!open) return;
    return useArtifactOutputStore.getState().holdPanel();
  }, [open]);

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      placement="bottom-end"
      offset={MENU_OFFSET_PX}
      role="menu"
      className={ARTIFACT_SETTINGS_MENU_CLASS}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          data-open={open ? "" : undefined}
          className={`${ARTIFACT_PANEL_ICON_BUTTON_CLASS} ${ARTIFACT_SETTINGS_TRIGGER_CLASS} ${
            allOff ? ARTIFACT_SETTINGS_MUTED_CLASS : ""
          }`}
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <Settings size={ARTIFACT_PANEL_ICON_SIZE} />
        </button>
      )}
    >
      <p className={ARTIFACT_SETTINGS_HEADING_CLASS}>{t("settings.heading")}</p>
      {REMINDER_KEYS.map((key) => (
        <button
          key={key}
          type="button"
          role="menuitemcheckbox"
          aria-checked={reminders[key]}
          className={ARTIFACT_SETTINGS_ITEM_CLASS}
          onClick={() => setReminders({ [key]: !reminders[key] })}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-body font-medium text-fg">{t(`settings.${key}`)}</span>
            <span className="block text-caption text-fg-subtle">{t(`settings.${key}Hint`)}</span>
          </span>
          <SwitchTrack checked={reminders[key]} size="sm" animated />
        </button>
      ))}
    </DropdownShell>
  );
}
