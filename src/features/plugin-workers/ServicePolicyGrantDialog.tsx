import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";

export interface PendingServicePolicy {
  pluginId: string;
  /** 插件的显示名；没有时用 pluginId。 */
  pluginLabel: string;
  workerId: string;
  serviceId: string;
}

/**
 * 授权某插件 Worker 以本电脑模式调用某全局服务前的确认（Q-60）。
 * 说明这个服务会以本电脑模式运行（不在沙箱里，能访问本机文件和程序）；确认勾选默认不勾，
 * 勾上之前不能确认（由 `PreviewConfirmDialog` 的 `acknowledgement` 保证）。
 */
export function ServicePolicyGrantDialog({
  pending,
  confirming,
  onCancel,
  onConfirm,
}: {
  pending: PendingServicePolicy;
  confirming: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("kb");
  return (
    <PreviewConfirmDialog
      title={t("plugins.servicePolicy.confirmTitle")}
      description={t("plugins.servicePolicy.confirmDescription")}
      cancelLabel={t("plugins.servicePolicy.cancel")}
      confirmLabel={t("plugins.servicePolicy.confirm")}
      acknowledgement={t("plugins.servicePolicy.confirmAcknowledgement")}
      danger
      confirming={confirming}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2 text-caption">
        <dt className="text-fg-muted">{t("plugins.servicePolicy.fieldPlugin")}</dt>
        <dd className="break-all text-fg">{pending.pluginLabel}</dd>
        <dt className="text-fg-muted">{t("plugins.servicePolicy.fieldService")}</dt>
        {/* Worker 是内部名称，普通用户不看；开发者悬停服务名可见（用户 12-02）。 */}
        <dd className="break-all font-mono text-fg" title={pending.workerId}>
          {pending.serviceId}
        </dd>
      </dl>
    </PreviewConfirmDialog>
  );
}
