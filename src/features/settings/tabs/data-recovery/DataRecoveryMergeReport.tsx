import { useTranslation } from "react-i18next";
import type {
  RecoveryMergeCounter,
  RecoveryMergeReport,
  RecoverySession,
} from "../../../../generated/commands";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";

/** 一次数据找回 apply 完成后的逐域计数与提示（从 `DataRecoverySection` 拆出）。 */
export function DataRecoveryMergeReport({
  report,
  session,
}: {
  report: RecoveryMergeReport;
  session: RecoverySession;
}) {
  const { t } = useTranslation("settings");
  const rows: Array<{ label: string; counter: RecoveryMergeCounter }> = session.checkpoints
    .filter((checkpoint) => checkpoint.domain !== "finalize")
    .map((checkpoint) => ({
      label: t(`dataRecovery.report.domains.${checkpoint.domain}`),
      counter: checkpoint.counter,
    }));
  const hasFailure = rows.some((row) => row.counter.failed > 0 || row.counter.conflicted > 0);
  return (
    <InlineAlert tone={hasFailure ? "warning" : "success"}>
      <div className="space-y-1">
        <div className="font-medium">{t("dataRecovery.merge.done")}</div>
        {rows.map((row) => (
          <div key={row.label} className="flex gap-2 text-caption">
            <span className="w-16 shrink-0 font-medium">{row.label}</span>
            <span>{t("dataRecovery.report.counter", row.counter)}</span>
          </div>
        ))}
        {report.skills.imported > 0 && !report.skillsResynced ? (
          <div className="text-caption">{t("dataRecovery.report.skillsResyncPending")}</div>
        ) : null}
        {report.warnings.length > 0 ? (
          <details className="text-caption">
            <summary className="cursor-pointer">
              {t("dataRecovery.report.warnings", { count: report.warnings.length })}
            </summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono">
              {report.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </InlineAlert>
  );
}
