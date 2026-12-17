/**
 * 主题库列表：每行小图、名字、作者 / 版本，右侧「应用 / 导出 / 删除」。
 * 删除先确认；删的是当前主题时宿主会先回到官方主题（并带回布局备份）。
 * 带面板布局的主题在行内给一个「同时应用面板布局」勾选项（默认勾上）；导出先问要不要带上当前布局。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThemeSummary } from "../../../../generated/commands";
import { PreviewConfirmDialog } from "../../../../shared/ui/PreviewConfirmDialog";
import { Check, Download, Trash2 } from "../../../../shared/ui/icons";
import { applyTheme, deleteTheme } from "../../../theme/actions/themeActions";
import { useUserThemeStore } from "../../../theme/store/userThemeStore";
import { pickLocalizedText } from "../../../theme/themeText";
import {
  SETTINGS_DANGER_BUTTON_CLASS,
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
} from "../../ui/settingsStyles";
import { ThemeExportDialog } from "./ThemeExportDialog";
import { ThemeThumb } from "./ThemeThumb";

const ICON_SIZE = 12;

function ThemeRow({
  theme,
  active,
  onDelete,
  deletable,
}: {
  theme: ThemeSummary;
  active: boolean;
  deletable: boolean;
  onDelete: (theme: ThemeSummary) => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const busy = useUserThemeStore((s) => s.busy);
  const [applyLayout, setApplyLayout] = useState(true);
  const [exporting, setExporting] = useState(false);
  const name = pickLocalizedText(theme.name, i18n.language, t("theme.unnamed"));
  const meta = [
    theme.author ? t("theme.meta.author", { author: theme.author }) : null,
    theme.version ? t("theme.meta.version", { version: theme.version }) : null,
    t(`theme.base.${theme.base}`, { defaultValue: theme.base }),
    theme.hasLayout ? t("theme.meta.hasLayout") : null,
  ].filter(Boolean);

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <ThemeThumb theme={theme} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-body font-medium text-fg">
          <span className="truncate">{name}</span>
          {active ? (
            <span className="shrink-0 rounded-chat-tag bg-chat-inset px-1.5 text-caption font-normal text-fg-muted">
              {t("theme.badge.active")}
            </span>
          ) : null}
        </p>
        <p className="mt-0.5 truncate text-caption text-fg-muted">{meta.join(" · ")}</p>
        {theme.hasLayout && !active ? (
          <label className="mt-1 flex items-center gap-1.5 text-caption text-fg-secondary">
            <input
              type="checkbox"
              checked={applyLayout}
              onChange={(event) => setApplyLayout(event.target.checked)}
            />
            {t("theme.library.applyLayout")}
          </label>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          disabled={active || busy !== null}
          onClick={() =>
            void applyTheme(theme.themeId, {
              name,
              applyLayout: theme.hasLayout && applyLayout,
              lowContrast: theme.lowContrast,
            })
          }
        >
          <Check size={ICON_SIZE} />
          {t("theme.actions.apply")}
        </button>
        <button
          type="button"
          className={SETTINGS_GHOST_BUTTON_CLASS}
          disabled={busy !== null}
          onClick={() => setExporting(true)}
        >
          <Download size={ICON_SIZE} />
          {t("theme.actions.export")}
        </button>
        {deletable ? (
          <button
            type="button"
            className={SETTINGS_DANGER_BUTTON_CLASS}
            disabled={busy !== null}
            onClick={() => onDelete(theme)}
          >
            <Trash2 size={ICON_SIZE} />
            {t("theme.actions.delete")}
          </button>
        ) : null}
      </div>
      {exporting ? (
        <ThemeExportDialog
          themeId={theme.themeId}
          name={name}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </div>
  );
}

export function ThemeLibraryList({
  themes,
  activeId,
  emptyText,
  deletable = true,
}: {
  themes: ThemeSummary[];
  activeId: string | null;
  emptyText: string;
  deletable?: boolean;
}) {
  const { t, i18n } = useTranslation("settings");
  const [pendingDelete, setPendingDelete] = useState<ThemeSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (themes.length === 0) {
    return <p className="px-4 py-3.5 text-caption text-fg-muted">{emptyText}</p>;
  }

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteTheme(pendingDelete.themeId);
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  return (
    <>
      {themes.map((theme) => (
        <ThemeRow
          key={theme.themeId}
          theme={theme}
          active={theme.themeId === activeId}
          deletable={deletable}
          onDelete={setPendingDelete}
        />
      ))}
      {pendingDelete ? (
        <PreviewConfirmDialog
          title={t("theme.delete.title")}
          description={t("theme.delete.desc", {
            name: pickLocalizedText(pendingDelete.name, i18n.language, t("theme.unnamed")),
          })}
          cancelLabel={t("theme.delete.cancel")}
          confirmLabel={t("theme.delete.confirm")}
          danger
          confirming={deleting}
          framedBody={false}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        >
          {pendingDelete.themeId === activeId ? (
            <p className="text-caption text-fg-muted">{t("theme.delete.activeNote")}</p>
          ) : null}
        </PreviewConfirmDialog>
      ) : null}
    </>
  );
}
