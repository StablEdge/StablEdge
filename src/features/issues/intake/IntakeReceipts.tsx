import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { formatDateTime, getLocale } from "../../../i18n";
import { ISSUE_I18N_NS } from "../constants";
import { useIntakeStore } from "./intakeStore";

export interface IntakeReceiptsProps {
  effectId: string;
  /** 尝试次数变了（发送 / 重试）就重读回执。 */
  attempts: number;
}

/** 回复来源的回执：只追加、永久保留，按时间顺序列出每一次排队、发送、失败与重试。 */
export function IntakeReceipts({ effectId, attempts }: IntakeReceiptsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const receipts = useIntakeStore((state) => state.receipts[effectId]);

  useEffect(() => {
    void useIntakeStore
      .getState()
      .loadReceipts(effectId)
      .catch(() => undefined);
  }, [effectId, attempts]);

  if (!receipts || receipts.length === 0) return null;
  return (
    <ol className="space-y-1" data-testid="intake-receipts">
      {receipts.map((receipt) => (
        <li key={receipt.id} className="break-words text-caption text-fg-secondary">
          <span className="tabular-nums text-fg-subtle">{formatDateTime(receipt.at, locale)}</span>{" "}
          {t(`issues.intake.receipt.${receipt.outcome}`, { defaultValue: receipt.outcome })}
          {receipt.detail && <span className="text-fg-muted"> · {receipt.detail}</span>}
        </li>
      ))}
    </ol>
  );
}
