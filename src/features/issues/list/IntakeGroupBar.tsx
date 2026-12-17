/**
 * 待接入组头上的附件（原 `IntakePanel` 顶部那条横幅拆开）：
 * - `IntakeGroupAside`：组名旁的 ⓘ（关机期间的任务下次打开会补上）和非默认模式的小标签；
 * - `IntakeGroupActions`：组头右侧的「显示全部 / 只看待处理」（确实有被藏起来的条目才出现）和刷新图标；
 * - `IntakeGroupBar`：组头下方，只在拉取失败、读取失败时出现的提示。
 */
import { Info, RefreshCw } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatDateTime, getLocale } from "../../../i18n";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ToneTag } from "../../../shared/ui/ToneTag";
// TODO(0.4.6-shared-ui): FieldHint 移到 shared/ui（2026-11-04）
import { FieldHint } from "../../remote-control/FieldHint";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { INTAKE_DEFAULT_MODE } from "../intake/constants";
import { useIntakeStore } from "../intake/intakeStore";
import {
  ISSUE_LIST_GROUP_HEAD_ICON_BUTTON_CLASS,
  ISSUE_LIST_GROUP_HEAD_ICON_SIZE,
  ISSUE_LIST_GROUP_HEAD_SPIN_CLASS,
  ISSUE_LIST_GROUP_HEAD_TEXT_BUTTON_CLASS,
} from "./constants";

export function IntakeGroupAside() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const mode = useIntakeStore((state) => state.listing?.mode ?? null);
  return (
    <>
      <FieldHint text={t("issues.intake.offlineHint")} icon={Info} />
      {mode !== null && mode !== INTAKE_DEFAULT_MODE && (
        <ToneTag tone="neutral" title={t(`issues.intake.mode.${mode}`)}>
          <span data-testid="intake-mode-tag">{t(`issues.intake.modeTag.${mode}`)}</span>
        </ToneTag>
      )}
    </>
  );
}

export function IntakeGroupActions() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const lastPollAt = useIntakeStore((state) => state.listing?.lastPollAt ?? null);
  const pendingOnly = useIntakeStore((state) => state.pendingOnly);
  const hiddenCount = useIntakeStore((state) => state.hiddenCount);
  const [polling, setPolling] = useState(false);
  const lastPoll =
    lastPollAt !== null
      ? t("issues.intake.lastPoll", { at: formatDateTime(lastPollAt, locale) })
      : t("issues.intake.neverPolled");
  // 只看待处理时，确实有藏起来的才给「显示全部」；已经在看全部时一直留着切回的入口。
  const showToggle = !pendingOnly || (hiddenCount ?? 0) > 0;
  const pollNow = () => {
    setPolling(true);
    void useIntakeStore
      .getState()
      .pollNow()
      .catch(() => undefined)
      .finally(() => setPolling(false));
  };

  return (
    <>
      {showToggle && (
        <button
          type="button"
          className={ISSUE_LIST_GROUP_HEAD_TEXT_BUTTON_CLASS}
          onClick={() => void useIntakeStore.getState().setPendingOnly(!pendingOnly)}
        >
          {t(pendingOnly ? "issues.intake.showAll" : "issues.intake.showPending")}
        </button>
      )}
      <button
        type="button"
        aria-label={t("issues.intake.pollNow")}
        title={t("issues.intake.pollNowTitle", { lastPoll })}
        aria-busy={polling}
        disabled={polling}
        onClick={pollNow}
        className={ISSUE_LIST_GROUP_HEAD_ICON_BUTTON_CLASS}
      >
        <RefreshCw
          size={ISSUE_LIST_GROUP_HEAD_ICON_SIZE}
          aria-hidden
          className={polling ? ISSUE_LIST_GROUP_HEAD_SPIN_CLASS : undefined}
        />
      </button>
    </>
  );
}

export function IntakeGroupBar() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const pollError = useIntakeStore((state) => state.listing?.lastPollError ?? null);
  const loadError = useIntakeStore((state) => state.loadError);
  if (!pollError && loadError === null) return null;

  return (
    <div className="space-y-2 px-5 pb-2" data-testid="intake-group-bar">
      {pollError && (
        <InlineAlert tone="warning" role="status">
          {t("issues.intake.pollError", { detail: pollError })}
        </InlineAlert>
      )}
      {loadError !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(issueErrorKey(loadError), { detail: issueErrorDetail(loadError) })}
        </InlineAlert>
      )}
    </div>
  );
}
