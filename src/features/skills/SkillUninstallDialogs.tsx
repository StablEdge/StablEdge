import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import type { EnterpriseUninstallAction } from "../../components/Skills/skillTypes";
import type { PendingUninstall } from "./useSkillUninstall";

/** 卸载确认：未发布走普通危险确认；已发布到部门 / 企业时二选一。 */
export function SkillUninstallDialogs({
  pending,
  confirming,
  onCancel,
  onConfirm,
}: {
  pending: PendingUninstall | null;
  confirming: boolean;
  onCancel: () => void;
  onConfirm: (enterpriseAction?: EnterpriseUninstallAction) => void;
}) {
  const { t } = useTranslation("skills");
  return (
    <>
      {pending && !pending.publishedLevel && (
        <PreviewConfirmDialog
          title={t("uninstall.confirmTitle")}
          description={t("uninstall.confirmDescription", { name: pending.label })}
          cancelLabel={t("uninstall.cancel")}
          confirmLabel={t("uninstall.confirm")}
          danger
          confirming={confirming}
          onCancel={onCancel}
          onConfirm={() => onConfirm()}
        >
          <p className="break-all text-caption text-fg-muted">{pending.label}</p>
        </PreviewConfirmDialog>
      )}

      {pending?.publishedLevel && (
        <PreviewConfirmDialog
          title={t("uninstall.enterprise.title")}
          description={t("uninstall.enterprise.description", {
            name: pending.label,
            level: t(`publish.level.${pending.publishedLevel}`),
          })}
          cancelLabel={t("uninstall.cancel")}
          // 主按钮（危险）= 同时删除企业 Skill；次按钮 = 仅本机移除、企业保留。
          confirmLabel={t("uninstall.enterprise.delete")}
          secondaryConfirmLabel={t("uninstall.enterprise.keep")}
          danger
          confirming={confirming}
          onCancel={onCancel}
          onConfirm={() => onConfirm("delete")}
          onSecondaryConfirm={() => onConfirm("keep")}
        >
          <p className="break-all text-caption text-fg-muted">{pending.label}</p>
          <p className="mt-2 text-caption text-fg-muted">{t("uninstall.enterprise.keepHint")}</p>
          <p className="mt-1 text-caption text-danger">{t("uninstall.enterprise.deleteHint")}</p>
        </PreviewConfirmDialog>
      )}
    </>
  );
}
