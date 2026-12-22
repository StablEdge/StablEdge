import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, History } from "../../../../shared/ui/icons";
import {
  getLastExit,
  type ExitReason,
  type ExitRecord,
  type LastExitStatus,
} from "../../../../api/diagnostics";
import { LogBundleSavedNotice, useLogBundleExport } from "../../../diagnostics/log-bundle";
import { formatDateTime, getLocale } from "../../../../i18n";
import { logger } from "../../../../platform/log";
import { isMacOS } from "../../../../platform/os";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";

/** 退出原因 → 文案 key；宿主新增原因时 TS 会在这里报缺项。 */
const REASON_KEY: Record<ExitReason, string> = {
  normal: "lastExit.reason.normal",
  user_exit: "lastExit.reason.user_exit",
  tray_exit: "lastExit.reason.tray_exit",
  relaunch: "lastExit.reason.relaunch",
  update_restart: "lastExit.reason.update_restart",
  panic: "lastExit.reason.panic",
  unclean: "lastExit.reason.unclean",
  webview_reload: "lastExit.reason.webview_reload",
  renderer_crash: "lastExit.reason.renderer_crash",
  renderer_stall: "lastExit.reason.renderer_stall",
};

/** macOS 没有「托盘」，对应的是菜单栏图标；其余原因与 Windows 同一词条。 */
function exitReasonKey(reason: ExitReason, mac: boolean = isMacOS()): string {
  return mac && reason === "tray_exit" ? "lastExit.reason.tray_exitMac" : REASON_KEY[reason];
}

function formatAt(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatDateTime(date, getLocale());
}

function recordPlace(record: ExitRecord): string | null {
  return record.location ?? record.detail ?? null;
}

/**
 * 设置 › 诊断 › 退出记录：宿主启动时已判定上次会话怎么结束；异常结束时给出时间、原因、位置，
 * 旁边一键打包本地日志。
 */
export function LastExitSection() {
  const { t } = useTranslation("diagnostics");
  const [status, setStatus] = useState<LastExitStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const bundle = useLogBundleExport();

  useEffect(() => {
    let cancelled = false;
    getLastExit()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        logger.warn("[settings] 读取上次退出记录失败", cause);
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const previous = status?.previous ?? null;
  const abnormal = status?.abnormal ?? false;
  const reasonText = previous ? t(exitReasonKey(previous.reason)) : null;
  const description = (() => {
    if (loadFailed) return t("lastExit.loadFailed");
    if (!status) return t("lastExit.loading");
    if (!previous) return t("lastExit.none");
    const time = formatAt(previous.at) ?? "";
    if (!abnormal) return t("lastExit.normal", { reason: reasonText, time });
    return t("lastExit.abnormalSummary", {
      time,
      reason: reasonText,
      place: recordPlace(previous) ?? t("lastExit.unknownPlace"),
    });
  })();
  const startedAt = formatAt(previous?.started_at);
  const busy = bundle.state.status === "busy";

  return (
    <SettingsSection
      title={t("lastExit.title")}
      icon={<History size={16} />}
      description={t("lastExit.description")}
    >
      <SettingsControlRow
        title={t(abnormal ? "lastExit.abnormalTitle" : "lastExit.statusTitle")}
        description={description}
        hint={startedAt ? t("lastExit.startedAt", { time: startedAt }) : undefined}
      >
        <SettingsActionButton onClick={() => void bundle.run()} disabled={busy}>
          {busy ? <RingSpinner size={14} /> : <Archive size={14} aria-hidden />}
          {t("logBundle.action")}
        </SettingsActionButton>
      </SettingsControlRow>
      {abnormal && previous?.payload ? (
        <InlineAlert tone="warning">
          <span className="break-all font-mono">{previous.payload}</span>
        </InlineAlert>
      ) : null}
      {status && status.incidents.length > 0 ? (
        <div className="space-y-1 px-4 py-3 text-caption text-fg-muted">
          <div className="font-medium text-fg-secondary">{t("lastExit.incidentsTitle")}</div>
          <ul className="space-y-0.5">
            {status.incidents.map((incident) => (
              <li key={`${incident.at}-${incident.reason}`} className="break-all">
                {t("lastExit.incident", {
                  time: formatAt(incident.at) ?? "",
                  reason: t(exitReasonKey(incident.reason)),
                  place: recordPlace(incident) ?? t("lastExit.unknownPlace"),
                })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <LogBundleSavedNotice bundle={bundle} />
    </SettingsSection>
  );
}
