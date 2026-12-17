import { ArchiveRestore } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { RecoverySession, RecoverySource } from "../../../../generated/commands";
import { formatList } from "../../../../i18n/formatters";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { useYieldPluginWindowTopmost } from "../../../../shared/hooks/useYieldPluginWindowTopmost";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";

export function DataRecoveryApprovalDialog({
  source,
  session,
  applying,
  onCancel,
  onApprove,
}: {
  source: RecoverySource;
  session: RecoverySession;
  applying: boolean;
  onCancel: () => void;
  onApprove: () => void;
}) {
  const { t } = useTranslation("settings");
  useYieldPluginWindowTopmost();
  const domains = formatList(
    session.checkpoints
      .filter((checkpoint) => checkpoint.domain !== "finalize")
      .map((checkpoint) => t(`dataRecovery.report.domains.${checkpoint.domain}`)),
  );

  return (
    <AppModal variant="form" onClose={onCancel}>
      <AppModalHeader
        title={t("dataRecovery.approval.title")}
        closeLabel={t("dataRecovery.dialog.cancel")}
        icon={<ArchiveRestore size={18} />}
      />
      <AppModalBody>
        <InlineAlert tone="warning" className="mb-4">
          {t("dataRecovery.approval.warning")}
        </InlineAlert>
        <dl className="space-y-2 text-body">
          <div>
            <dt className="text-fg-muted">{t("dataRecovery.approval.source")}</dt>
            <dd className="break-all font-mono text-caption">{source.root}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">{t("dataRecovery.approval.domains")}</dt>
            <dd>{domains}</dd>
          </div>
          <div>
            <dt className="text-fg-muted">{t("dataRecovery.approval.planHash")}</dt>
            <dd className="break-all font-mono text-caption">{session.planHash}</dd>
          </div>
        </dl>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          disabled={applying}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("dataRecovery.dialog.cancel")}
        </button>
        <button
          type="button"
          onClick={onApprove}
          disabled={applying}
          className="rounded-chat-control bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {applying ? t("dataRecovery.merge.running") : t("dataRecovery.approval.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
