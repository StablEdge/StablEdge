import { useTranslation } from "react-i18next";
import { HarnessInterruptedCard } from "../../../components/Chat/chatCards";
import type { StoredPlan } from "../../../stores/chatStore";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { TEAM_QUOTA } from "../../../flavor/teamQuota";
import { BUILD_CAPS } from "../../../platform/buildFlavor";
import { useMeDisabledProviderLabel } from "../../me-core/meDisabledProviders";
import { openSettingsPage } from "../../settings/ui/settingsPageNav";
import type { useModeAbandonConfirm } from "../useModeAbandonConfirm";

/** 结算提示里刷新按钮的图标尺寸。 */
const QUOTA_REFRESH_ICON_SIZE = 16;
const { QuotaRefreshButton } = TEAM_QUOTA;

interface ThreadOverlayNoticesProps {
  interruptedHarness: StoredPlan | null;
  isStreaming: boolean;
  onResumeHarness: () => void;
  onAbandonHarness: () => void;
  modeAbandon: ReturnType<typeof useModeAbandonConfirm>;
  /** 用量结算在后台确认中，且没有别的发送阻塞。 */
  showAccountingPending: boolean;
}

/**
 * 输入框上方只在活动标签渲染的一次性提示（从 ChatThreadView 拆出）：复杂任务续跑卡、
 * 切档位放弃确认、用量结算提示。隐藏副本不渲染，避免抢焦点或重复弹出。
 */
export function ThreadOverlayNotices({
  interruptedHarness,
  isStreaming,
  onResumeHarness,
  onAbandonHarness,
  modeAbandon,
  showAccountingPending,
}: ThreadOverlayNoticesProps) {
  const { t } = useTranslation("chat");
  return (
    <>
      {interruptedHarness && (
        <HarnessInterruptedCard
          plan={interruptedHarness}
          busy={isStreaming}
          onResume={onResumeHarness}
          onAbandon={onAbandonHarness}
        />
      )}
      {modeAbandon.open && (
        <PreviewConfirmDialog
          title={t("mode.switchFromComplex.title")}
          description={t("mode.switchFromComplex.description")}
          cancelLabel={t("mode.switchFromComplex.cancel")}
          confirmLabel={t("mode.switchFromComplex.confirm")}
          danger
          onCancel={() => modeAbandon.resolve(false)}
          onConfirm={() => modeAbandon.resolve(true)}
        >
          <p className="text-body text-fg">{t("mode.switchFromComplex.warning")}</p>
        </PreviewConfirmDialog>
      )}
      {/* 非阻塞提示：结算在后台确认，输入框与发送按钮照常可用。 */}
      {showAccountingPending && (
        <InlineAlert
          tone="info"
          role="status"
          className="mx-auto mb-2 w-full max-w-chat px-4 text-fg-muted"
          actions={
            <QuotaRefreshButton
              iconSize={QUOTA_REFRESH_ICON_SIZE}
              className="rounded p-0.5 text-info transition-colors hover:opacity-80 disabled:opacity-50"
            />
          }
        >
          {t("quota.accountingPending")}
        </InlineAlert>
      )}{" "}
    </>
  );
}

interface ModelRefreshFailedAlertProps {
  text: string | undefined;
  onRetry: () => void;
}

/** Me 没有可用模型时，提示条上去模型页添加供应商的落点（与右上角、首次引导同一页）。 */
const ME_MODEL_SETUP_PAGE = "agent.model";

/**
 * 发送前刷新模型仍失败时的提示与重试入口（从 ChatThreadView 拆出）。本地模型核心（Me）下是「还没有
 * 可用模型」的常驻引导：信息色，主按钮「去添加」打开模型页，另留「刷新模型」。
 */
export function ModelRefreshFailedAlert({ text, onRetry }: ModelRefreshFailedAlertProps) {
  const { t } = useTranslation("chat");
  const meDisabled = useMeDisabledProviderLabel();
  if (!text) return null;
  const me = BUILD_CAPS.LOCAL_MODEL_CORE;
  return (
    <InlineAlert
      tone={me ? "info" : "warning"}
      role="status"
      data-testid="model-refresh-failed"
      className="w-full text-body"
      actions={
        <>
          {me && (
            <button
              type="button"
              data-testid="me-add-model"
              className="font-medium text-info hover:underline"
              onClick={() => openSettingsPage(ME_MODEL_SETUP_PAGE)}
            >
              {t(meDisabled ? "meCore.status.openSettingsEnable" : "meCore.status.openSettings", {
                ns: "settings",
              })}
            </button>
          )}
          <button type="button" className="text-info hover:underline" onClick={onRetry}>
            {t("errors.actions.refreshModels")}
          </button>
        </>
      }
    >
      {text}
    </InlineAlert>
  );
}
