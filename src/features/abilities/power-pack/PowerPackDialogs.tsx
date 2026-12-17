import { useTranslation } from "react-i18next";
import type { PowerPack } from "../../../platform/powerPack";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { PACK_I18N } from "../../chat/power-pack/constants";
import { PowerPackEditDialog } from "./PowerPackEditDialog";
import { PowerPackExportDialog, PowerPackImportDialog } from "./PowerPackTransferDialogs";
import type { PowerPackCardActions } from "./usePowerPackCardActions";

function DeleteDialog({
  pack,
  busy,
  onCancel,
  onConfirm,
}: {
  pack: PowerPack;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("skills");
  return (
    <ModalShell
      title={t(`${PACK_I18N}delete.title`, { name: pack.name })}
      onClose={onCancel}
      footer={
        <>
          <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel} disabled={busy}>
            {t("uninstall.cancel")}
          </ActionButton>
          <ActionButton variant={ACTION_BUTTON_VARIANT.DANGER} onClick={onConfirm} disabled={busy}>
            {t(`${PACK_I18N}delete.confirm`)}
          </ActionButton>
        </>
      }
    >
      <p className="text-body text-fg-muted">{t(`${PACK_I18N}delete.body`)}</p>
    </ModalShell>
  );
}

/** 置顶 / 复制 / 删除失败时的提示条。 */
export function PowerPackActionError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <InlineAlert tone="danger" role="alert" className="rounded-xl">
      {error}
    </InlineAlert>
  );
}

/** 能力合集的编辑 / 导出 / 导入 / 删除确认弹窗，状态来自 {@link usePowerPackCardActions}。 */
export function PowerPackDialogs({ actions }: { actions: PowerPackCardActions }) {
  const { dialog, busyId, closeDialog, confirmDelete } = actions;
  if (!dialog) return null;
  if (dialog.kind === "edit") {
    return <PowerPackEditDialog pack={dialog.pack} onClose={closeDialog} />;
  }
  if (dialog.kind === "export") {
    return <PowerPackExportDialog pack={dialog.pack} onClose={closeDialog} />;
  }
  if (dialog.kind === "import") return <PowerPackImportDialog onClose={closeDialog} />;
  return (
    <DeleteDialog
      pack={dialog.pack}
      busy={busyId === dialog.pack.packId}
      onCancel={closeDialog}
      onConfirm={() => confirmDelete(dialog.pack)}
    />
  );
}
