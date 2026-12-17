import { AlertTriangle, FolderInput } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { WorkspaceReconcilePlan } from "../../generated/commands";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { InlineAlert } from "../../shared/ui/InlineAlert";

export interface RelocateConfirmDialogProps {
  name: string;
  plan: WorkspaceReconcilePlan;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** `markerStatus` 不是 match 时的强提示键；match 或缺省时不提示。 */
function markerWarningKey(status: WorkspaceReconcilePlan["markerStatus"]): string | null {
  if (status === "missing") return "relocate.markerMissing";
  if (status === "invalid") return "relocate.markerInvalid";
  return null;
}

function PathRow({ label, path, testId }: { label: string; path: string; testId: string }) {
  return (
    <div className="flex gap-3">
      <span className="w-14 shrink-0 text-fg-muted">{label}</span>
      <span data-testid={testId} className="min-w-0 break-all text-fg">
        {path}
      </span>
    </div>
  );
}

/**
 * 重定位确认框（契约 §1、§3.1、§5.3）：原位置 → 新位置、对话数；目录里没有或损坏项目标识时强提示，
 * 原位置还在时提示一句，并说明空闲沙箱会作废。
 */
export function RelocateConfirmDialog({
  name,
  plan,
  busy,
  onConfirm,
  onCancel,
}: RelocateConfirmDialogProps) {
  const { t } = useTranslation("workspace");
  const target = plan.target;
  const markerKey = markerWarningKey(plan.markerStatus);
  const threadCount = target?.threadCount ?? plan.boundThreadCount + plan.orphanThreadCount;
  return (
    <AppModal variant="compact" onClose={onCancel} dismissible={!busy}>
      <AppModalHeader
        title={t("relocate.title")}
        icon={<FolderInput size={16} className="text-brand-500" />}
        closeLabel={t("relocate.cancel")}
      />
      <AppModalBody>
        <div className="flex flex-col gap-3 text-body" data-testid="relocate-confirm">
          <p className="text-fg-secondary">
            {t("relocate.summary", { name: target?.name ?? name })}
          </p>
          <div className="flex flex-col gap-1.5 text-caption">
            {target && (
              <PathRow
                label={t("relocate.oldPath")}
                path={target.path}
                testId="relocate-old-path"
              />
            )}
            <PathRow
              label={t("relocate.newPath")}
              path={plan.canonicalPath}
              testId="relocate-new-path"
            />
          </div>
          <p className="text-caption text-fg-muted">
            {t("relocate.threads", { count: threadCount })}
          </p>
          {markerKey && (
            <InlineAlert
              tone="warning"
              data-testid="relocate-marker-warning"
              icon={<AlertTriangle size={14} />}
            >
              {t(markerKey)}
            </InlineAlert>
          )}
          {target?.pathExists && (
            <InlineAlert tone="info" data-testid="relocate-old-exists">
              {t("relocate.oldPathExists")}
            </InlineAlert>
          )}
          <p className="text-micro text-fg-subtle">{t("relocate.sandboxNote")}</p>
        </div>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("relocate.cancel")}
        </button>
        <button
          type="button"
          data-testid="relocate-confirm-button"
          onClick={onConfirm}
          disabled={busy}
          className="rounded-lg bg-brand px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("relocate.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
