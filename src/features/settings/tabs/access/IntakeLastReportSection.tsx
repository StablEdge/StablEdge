/**
 * 收进待办的「最近研判」（接入 v3 第 8 步）：最近一轮轮询的计数、失败 / 推迟条数和前几条错误。
 *
 * 数据来自宿主 `issue_intake_last_report`；本进程还没跑过一轮时显示「还没有记录」。摘要里没有逐条
 * id，所以这里不放逐条重试（待办面板里每条都有「重新研判」），只给「立即检查一次」。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatDateTime, getLocale } from "../../../../i18n";
import { logger } from "../../../../platform/log";
import {
  getIntakeLastReport,
  type IntakeTickSummaryView,
} from "../../../../platform/issueIntakeReportCommands";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { SettingsActionButton, SettingsSection } from "../../ui/SettingsRows";

const P = `${INTAKE_SETTINGS_I18N_PREFIX}.lastReport`;
/** 宿主收到「立即检查」后异步跑一轮，稍等再读摘要。 */
export const LAST_REPORT_REFRESH_DELAY_MS = 1500;

export function IntakeLastReportSection() {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const [report, setReport] = useState<IntakeTickSummaryView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getIntakeLastReport()
      .then(setReport)
      .catch((error: unknown) => logger.warn("[intake] last report failed", error))
      .finally(() => setLoaded(true));
  }, []);
  useEffect(load, [load]);

  const pollNow = () => {
    setBusy(true);
    useIntakeStore
      .getState()
      .pollNow()
      .catch((error: unknown) => logger.warn("[intake] poll now failed", error))
      .finally(() =>
        window.setTimeout(() => {
          load();
          setBusy(false);
        }, LAST_REPORT_REFRESH_DELAY_MS),
      );
  };

  return (
    <SettingsSection title={t(`${P}.title`)} description={t(`${P}.desc`)}>
      <div className="space-y-2 px-4 py-3 text-caption">
        {!loaded ? null : report ? (
          <>
            <p className="text-fg-muted">
              {t(`${P}.at`, { time: formatDateTime(report.at, getLocale()) })}
            </p>
            <p className="text-fg">
              {t(`${P}.counts`, {
                queued: report.queued,
                judged: report.judged,
                autoAccepted: report.autoAccepted,
                duplicates: report.duplicates,
              })}
            </p>
            {(report.judgeFailed > 0 || report.judgeDeferred > 0) && (
              <p className="text-warning">
                {t(`${P}.judgeProblems`, {
                  failed: report.judgeFailed,
                  deferred: report.judgeDeferred,
                })}
              </p>
            )}
            {report.errorCount > 0 && (
              <ul className="space-y-1 text-danger" aria-label={t(`${P}.errors`)}>
                {report.errors.map((error, index) => (
                  <li key={index} className="break-all">
                    {error}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="text-fg-subtle">{t(`${P}.empty`)}</p>
        )}
        <SettingsActionButton inline disabled={busy} onClick={pollNow}>
          {t(`${P}.pollNow`)}
        </SettingsActionButton>
      </div>
    </SettingsSection>
  );
}
