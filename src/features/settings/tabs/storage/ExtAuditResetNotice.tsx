/**
 * 重置弹窗里和外部任务来源有关的两处提示（S21，Q10-A）：
 * - `ExtAuditResetNotice`：本机还有没上传的外部操作审计记录（含上下文包）时，在不可撤销警告下面
 *   加一条 warning，说明几条、卡在哪（未实名时给「去网页实名」）。只提示，不拦重置。
 * - `ExtCliKeptNote`：外部平台工具自己保存的登录不在重置范围内。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueExtAuditPendingCount } from "../../../../generated/commands";
import { issueExtApi } from "../../../../platform/issueExt";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { TEAM_BILLING } from "../../../../flavor/teamBilling";

const { RealNameWebButton } = TEAM_BILLING;

export const EXT_AUDIT_NOTICE_TEST_ID = "storage-reset-ext-audit";

export function ExtAuditResetNotice() {
  const { t } = useTranslation("settings");
  const [pending, setPending] = useState<IssueExtAuditPendingCount | null>(null);
  useEffect(() => {
    let alive = true;
    issueExtApi
      .auditPendingCount()
      .then((value) => alive && setPending(value))
      .catch((error: unknown) =>
        logger.warn("[storage] ext audit pending count failed", { error }),
      );
    return () => {
      alive = false;
    };
  }, []);
  const count = pending ? (Number(pending.audit) || 0) + (Number(pending.context) || 0) : 0;
  if (!pending || count <= 0) return null;
  const blocked = Number(pending.blocked_real_name) > 0;
  return (
    <InlineAlert
      tone="warning"
      className="mb-4"
      data-testid={EXT_AUDIT_NOTICE_TEST_ID}
      actions={blocked ? <RealNameWebButton /> : undefined}
    >
      <div className="font-medium">{t("storage.reset.extAudit.title", { count })}</div>
      <div>{t("storage.reset.extAudit.body")}</div>
      {blocked && (
        <div>
          {t("storage.reset.extAudit.blocked", {
            reason: t("storage.reset.extAudit.blockedRealName"),
          })}
        </div>
      )}
    </InlineAlert>
  );
}

export function ExtCliKeptNote() {
  const { t } = useTranslation("settings");
  return <p className="mt-1 text-caption text-fg-muted">{t("storage.reset.extCliKept")}</p>;
}
