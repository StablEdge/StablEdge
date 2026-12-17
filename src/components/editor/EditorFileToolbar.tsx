import { useTranslation } from "react-i18next";
import { CheckCheck, Save, Undo2 } from "../../shared/ui/icons";
import type { FileEditorTab } from "../../stores/editorStore";
import type { FileViewMode } from "../../stores/filePreviewModeStore";
import { FileViewControls } from "./FileViewControls";
import { canPreviewInBrowser } from "./constants";
import { HtmlOpenSystemBrowserButton } from "./HtmlOpenSystemBrowserButton";
import { DiffToggleButton } from "../../features/editor/side-by-side-diff/DiffToggleButton";
import { ResponsiveToolbar, ToolbarLabel } from "../../shared/ui/toolbar";

const TOOLBAR_ICON_SIZE = 13;
const TOOLBAR_BUTTON_BASE_CLASS =
  "flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-caption font-medium transition-colors disabled:cursor-default disabled:opacity-40";
/** 中性幽灵按钮：撤销、保存。危险操作只在悬停时显红，平时不抢眼。 */
const TOOLBAR_GHOST_CLASS = `${TOOLBAR_BUTTON_BASE_CLASS} text-fg-secondary enabled:hover:bg-surface-hover enabled:hover:text-fg`;
const TOOLBAR_DANGER_GHOST_CLASS = `${TOOLBAR_BUTTON_BASE_CLASS} text-fg-secondary enabled:hover:bg-surface-hover enabled:hover:text-danger`;
/** 「保留全部」是待审黄条里唯一的主操作：主色实心。 */
const TOOLBAR_PRIMARY_CLASS = `${TOOLBAR_BUTTON_BASE_CLASS} bg-brand text-on-accent enabled:hover:bg-brand-hover`;

/**
 * 文件标签的操作工具条（路径 + 预览/源码/并排切换、浏览器预览、撤销、保存；
 * HTML 最右是「在系统浏览器打开」，与 Office 工具条最右的「用系统应用打开」同位同款）。
 *
 * 本对话有待审改动时，工具条下方多一条黄条放「对比 / 撤销全部 / 保留全部」：「看」（视图）和
 * 「改」（审改动）分成两层，没有待审时不占位；此时「对比」仍留在工具条上做普通的文件对比入口。
 *
 * 纯展示：所有副作用由 `EditorPane` 经回调注入，便于在多个分屏 pane 中独立复用。
 * 两行都是 ResponsiveToolbar：窄了先截短路径 / 提示语，再把按钮收成只显示图标，文字不折行。
 */
export function EditorFileToolbar({
  fileActive,
  viewMode,
  canConfirmAll,
  confirmingAll,
  revertingAll,
  onViewModeChange,
  onPreviewInBrowser,
  onPreviewInBrowserToSide,
  onRevert,
  onConfirmAll,
  onRevertAll,
  onSave,
}: {
  fileActive: FileEditorTab;
  viewMode: FileViewMode;
  canConfirmAll: boolean;
  confirmingAll: boolean;
  revertingAll: boolean;
  onViewModeChange: (mode: FileViewMode) => void;
  onPreviewInBrowser: () => void;
  onPreviewInBrowserToSide: () => void;
  onRevert: () => void;
  onConfirmAll: () => void;
  onRevertAll: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation("editor");
  // 插件标签在宿主侧恒只读，但保存会转交插件写回；焦点在 iframe 里时这是宿主侧唯一的保存入口。
  const canSave = !fileActive.readOnly || Boolean(fileActive.pluginEditor);

  return (
    <>
      <ResponsiveToolbar className="gap-1 border-b border-line px-2 py-1">
        <span
          className="min-w-0 flex-1 truncate text-caption text-fg-muted"
          title={fileActive.path}
        >
          {fileActive.path}
        </span>
        <FileViewControls
          path={fileActive.path}
          mode={viewMode}
          onModeChange={onViewModeChange}
          onPreviewInBrowserTab={onPreviewInBrowser}
          onPreviewInBrowserToSide={onPreviewInBrowserToSide}
          systemBrowserButton={false}
        />
        {!canConfirmAll && <DiffToggleButton tab={fileActive} />}
        {fileActive.dirty && !fileActive.readOnly && (
          <button onClick={onRevert} className={TOOLBAR_GHOST_CLASS} title={t("file.revert")}>
            <Undo2 size={TOOLBAR_ICON_SIZE} />
            <ToolbarLabel>{t("file.revert")}</ToolbarLabel>
          </button>
        )}
        {/* 没有自动保存，按钮不能删：预览视图里 Monaco 不在，Ctrl+S 失效，只能靠它。
            只在有未保存改动（或正在保存）时出现，平时不占位。 */}
        {canSave && (fileActive.dirty || fileActive.saving) && (
          <button
            onClick={onSave}
            disabled={fileActive.saving}
            className={TOOLBAR_GHOST_CLASS}
            title={t("file.save")}
          >
            <Save size={TOOLBAR_ICON_SIZE} />
            <ToolbarLabel>{fileActive.saving ? t("file.saving") : t("file.save")}</ToolbarLabel>
          </button>
        )}
        {canPreviewInBrowser(fileActive.path) && (
          <HtmlOpenSystemBrowserButton path={fileActive.path} />
        )}
      </ResponsiveToolbar>
      {canConfirmAll && (
        <ResponsiveToolbar
          data-testid="editor-review-strip"
          className="gap-1 border-b border-line bg-warning-soft py-1 pl-3 pr-2"
        >
          <span className="min-w-0 flex-1 truncate text-caption text-fg-secondary">
            <span className="font-medium text-warning">{t("file.reviewStripTitle")}</span>
            {" · "}
            {t("file.reviewStripHint")}
          </span>
          <DiffToggleButton tab={fileActive} />
          <button
            onClick={onRevertAll}
            disabled={revertingAll}
            className={TOOLBAR_DANGER_GHOST_CLASS}
            title={t("file.editRevertAllTitle")}
          >
            <Undo2 size={TOOLBAR_ICON_SIZE} />
            <ToolbarLabel>
              {revertingAll ? t("file.editBusy") : t("file.editRevertAll")}
            </ToolbarLabel>
          </button>
          <button
            onClick={onConfirmAll}
            disabled={confirmingAll}
            className={TOOLBAR_PRIMARY_CLASS}
            title={t("file.editConfirmAllTitle")}
          >
            <CheckCheck size={TOOLBAR_ICON_SIZE} />
            <ToolbarLabel>
              {confirmingAll ? t("file.editBusy") : t("file.editConfirmAll")}
            </ToolbarLabel>
          </button>
        </ResponsiveToolbar>
      )}
    </>
  );
}
