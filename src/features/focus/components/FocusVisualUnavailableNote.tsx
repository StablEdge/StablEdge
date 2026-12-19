import { Info } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { VisualUnavailableNote } from "../focusCapabilities";

export interface FocusVisualUnavailableNoteProps {
  note: VisualUnavailableNote;
  /** 这次也能选终端和日志文件：提示改盯它们。 */
  withAlternatives: boolean;
}

/** 选择弹窗：这台机器盯不了屏幕、窗口时，说清是系统限制、为什么、还能盯什么。 */
export function FocusVisualUnavailableNote({
  note,
  withAlternatives,
}: FocusVisualUnavailableNoteProps) {
  const { t } = useTranslation("chat");
  return (
    <div
      role="note"
      className="flex gap-2 rounded-lg border border-line bg-surface-elevated px-3 py-2 text-caption text-fg-secondary"
    >
      <Info size={14} className="mt-0.5 shrink-0 text-fg-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-medium text-fg">{t(note.titleKey)}</p>
        {note.reasonKeys.map((key) => (
          <p key={key}>{t(key)}</p>
        ))}
        {withAlternatives && (
          <p className="text-fg-subtle">{t("focus.picker.unavailable.alternatives")}</p>
        )}
      </div>
    </div>
  );
}
