import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { CliToolDialog } from "./CliToolDialog";
import { CLI_DIALOG_NEW, type CliActions } from "./useCliActions";

/**
 * CLI 卡片的弹窗：添加 / 编辑弹窗与删除确认。CLI 页签与「已装载 › 全部」共用，
 * 弹窗状态由各自的 `useCliActions` 管。
 */
export function CliToolDialogs({ actions }: { actions: CliActions }) {
  const { t } = useTranslation("skills");
  const { dialog, deleteTarget } = actions;

  return (
    <>
      {dialog && (
        <CliToolDialog
          tool={dialog === CLI_DIALOG_NEW ? null : dialog}
          onClose={actions.closeDialog}
          onSaved={actions.saved}
        />
      )}
      {deleteTarget && (
        <PreviewConfirmDialog
          title={t("cli.delete.title", { name: deleteTarget.name })}
          description={t("cli.delete.description")}
          cancelLabel={t("cli.action.cancel")}
          confirmLabel={t("cli.delete.confirm")}
          danger
          confirming={actions.deleting}
          onCancel={actions.cancelDelete}
          onConfirm={() => void actions.confirmDelete()}
        >
          <p className="break-all font-mono text-caption text-fg-muted">{deleteTarget.name}</p>
        </PreviewConfirmDialog>
      )}
    </>
  );
}
