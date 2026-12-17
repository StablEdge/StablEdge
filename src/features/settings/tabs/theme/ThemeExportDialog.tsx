/**
 * 导出主题前的小确认框：可选「带上我现在的布局」（默认不带，照原主题导出）。
 * 带上时插件面板换成插件位（只留一个），见 `themeLayoutActions.exportWorkspaceJson`。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ModalShell } from "../../../../shared/ui/ModalShell";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../chat/surface/chatSurfaceStyles";
import { exportTheme } from "../../../theme/actions/themeActions";

export function ThemeExportDialog({
  themeId,
  name,
  onClose,
}: {
  themeId: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("settings");
  const [withLayout, setWithLayout] = useState(false);

  const confirm = () => {
    onClose();
    void exportTheme(themeId, name, t("theme.actions.exportTitle"), withLayout);
  };

  return (
    <ModalShell
      title={t("theme.export.title", { name })}
      onClose={onClose}
      maxWidthClass="max-w-md"
      footer={
        <>
          <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onClose}>
            {t("theme.export.cancel")}
          </button>
          <button type="button" className={CHAT_BUTTON_PRIMARY_CLASS} onClick={confirm}>
            {t("theme.export.confirm")}
          </button>
        </>
      }
    >
      <label className="flex items-start gap-2 text-body text-fg">
        <input
          type="checkbox"
          className="mt-1"
          checked={withLayout}
          onChange={(event) => setWithLayout(event.target.checked)}
        />
        <span className="min-w-0">
          <span className="block">{t("theme.export.withLayout")}</span>
          <span className="block text-caption text-fg-muted">
            {t("theme.export.withLayoutHint")}
          </span>
        </span>
      </label>
    </ModalShell>
  );
}
