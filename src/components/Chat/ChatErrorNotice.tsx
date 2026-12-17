import { useEffect, useRef, useState } from "react";
import { Archive, Check, Copy, Download, RefreshCw, RotateCcw, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CMD } from "../../platform/commands";
import { pickSaveFilePath } from "../../platform/dialog";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { ChatErrorNotice as ChatErrorNoticeState } from "../../stores/chatState";
import { errorReportFileName, reportFallbackModels } from "../../features/chat/errors/errorReport";
import { ModelFallbackPicker } from "../../features/model-delisting/ModelFallbackPicker";
import { resolveNoticeReportText } from "../../features/chat/errors/noticeReportText";
import { LogBundleSavedNotice, useLogBundleExport } from "../../features/diagnostics/log-bundle";
import { TEAM_BILLING } from "../../flavor/teamBilling";
import { ME_MODEL_SETTINGS_PAGE, errorNoticeText } from "../../features/me-core/meErrorText";
import { openSettingsPage } from "../../features/settings/ui/settingsPageNav";
import { copyText } from "./messageText";

const COPIED_FEEDBACK_MS = 1500;
const { BalanceInsufficientNotice, RealNameWebButton } = TEAM_BILLING;

function buildReport(notice: ChatErrorNoticeState, threadId: string | null) {
  return resolveNoticeReportText(notice, threadId);
}

export function ChatErrorNotice({
  notice,
  threadId = null,
  onDismiss,
  onRefreshModels,
  onRetry,
}: {
  notice: ChatErrorNoticeState;
  threadId?: string | null;
  onDismiss: () => void;
  onRefreshModels: () => void;
  /** 原地重跑失败的一轮；只在 `decision.canRetry` 为真且调用方给了它时显示按钮（Q-86）。 */
  onRetry?: () => void;
}) {
  const { t } = useTranslation("chat");
  const { t: tDiag } = useTranslation("diagnostics");
  const logBundle = useLogBundleExport();
  const canRefreshModels = notice.decision.actions.includes("refresh_models");
  const canPickModel = Boolean(threadId) && notice.decision.actions.includes("pick_model");
  // 个人余额不足：说明换成余额提示，重试入口改在里面（「我已充值，重试」）。
  const recharge = notice.decision.actions.includes("recharge");
  // 个人未实名（Q-304）：说明后面跟现有的「去网页实名」，重试按钮改叫「我已实名，重试」。
  const realName = notice.decision.actions.includes("verify_real_name");
  const text = errorNoticeText(notice.decision);
  // 模型失败（带「换个模型」）：错误行和下面的下拉行共用一块淡蓝底、不描边（P-017 B3）。
  // 余额不足、实名等其他错误仍是红底。
  const modelFailure = canPickModel && !recharge && !realName;
  // 记下已点过重试的那条错误条：同一条只发一次，换成新的错误条后按钮自然恢复。
  const [retriedNotice, setRetriedNotice] = useState<ChatErrorNoticeState | null>(null);
  const retrying = retriedNotice === notice;
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(copiedTimerRef.current ?? undefined), []);

  const handleCopy = async () => {
    if (!(await copyText(await buildReport(notice, threadId)))) return;
    setCopied(true);
    clearTimeout(copiedTimerRef.current ?? undefined);
    copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };

  const handleDownload = async () => {
    try {
      const path = await pickSaveFilePath({
        defaultPath: errorReportFileName(notice),
        filters: [{ name: "Text", extensions: ["txt"] }],
      });
      if (!path) return;
      await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: await buildReport(notice, threadId) });
    } catch (error) {
      logger.warn("[chat] 保存错误详情失败", error);
    }
  };

  const handleRetry = () => {
    if (retrying || !onRetry) return;
    setRetriedNotice(notice);
    onRetry();
  };

  const iconButton = "shrink-0 rounded p-0.5 text-fg-muted hover:text-fg";

  return (
    <div className="flex w-full flex-col gap-1">
      <div
        className={`flex w-full flex-col gap-1 ${modelFailure ? "rounded-lg bg-info-soft py-2" : ""}`}
        data-testid="chat-error-notice-box"
      >
        <div
          role="alert"
          className={`flex w-full items-center gap-2 px-3 text-body text-fg ${
            modelFailure ? "" : "rounded-lg bg-danger-soft py-2"
          }`}
        >
          {recharge ? (
            <span className="min-w-0 flex-1">
              <BalanceInsufficientNotice
                balance={notice.detail.personalBalance}
                onRetry={notice.decision.canRetry && onRetry ? handleRetry : undefined}
                retryDisabled={retrying}
              />
            </span>
          ) : realName ? (
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0">{t(text.textKey, { ns: text.ns })}</span>
              <RealNameWebButton />
            </span>
          ) : (
            <span className="min-w-0 flex-1">{t(text.textKey, { ns: text.ns })}</span>
          )}
          {text.openModelSettings && (
            <button
              type="button"
              className="shrink-0 font-medium text-info hover:underline"
              onClick={() => openSettingsPage(ME_MODEL_SETTINGS_PAGE)}
            >
              {t("errors.actions.openModelSettings")}
            </button>
          )}
          {canRefreshModels && (
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 text-info hover:underline"
              onClick={onRefreshModels}
            >
              <RefreshCw size={14} aria-hidden />
              {t("errors.actions.refreshModels")}
            </button>
          )}
          {!recharge && notice.decision.canRetry && onRetry && (
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 text-info hover:underline disabled:opacity-50"
              disabled={retrying}
              onClick={handleRetry}
            >
              <RotateCcw size={14} aria-hidden />
              {t(realName ? "errors.actions.retryAfterRealName" : "errors.actions.retry")}
            </button>
          )}
          <button
            type="button"
            className={iconButton}
            title={t(copied ? "errors.actions.copiedDetails" : "errors.actions.copyDetails")}
            aria-label={t("errors.actions.copyDetails")}
            onClick={() => void handleCopy()}
          >
            {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          </button>
          <button
            type="button"
            className={iconButton}
            title={t("errors.actions.downloadDetails")}
            aria-label={t("errors.actions.downloadDetails")}
            onClick={() => void handleDownload()}
          >
            <Download size={16} aria-hidden />
          </button>
          <button
            type="button"
            className={iconButton}
            title={tDiag("logBundle.action")}
            aria-label={tDiag("logBundle.action")}
            disabled={logBundle.state.status === "busy"}
            onClick={() => void logBundle.run()}
          >
            <Archive size={16} aria-hidden />
          </button>
          <button
            type="button"
            className={iconButton}
            aria-label={t("errors.actions.dismiss")}
            onClick={onDismiss}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
        {canPickModel && threadId && (
          <ModelFallbackPicker
            threadId={threadId}
            excludeKeys={reportFallbackModels(notice.report)}
            onPicked={onDismiss}
          />
        )}
      </div>
      <LogBundleSavedNotice bundle={logBundle} />
    </div>
  );
}
