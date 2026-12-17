/**
 * 研判失败卡片：写明原因、说明不影响接入，给「重试研判」；没选模型（错误码 `INTAKE_JUDGE_NO_MODEL`）
 * 时把「去选模型」放在前面（设计稿 11-03），跳到设置的模型页。
 * 宿主拒绝重试（已不是待处理）时就地显示错误，不影响下面的接入表单。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import { emitUiEvent } from "../../../platform/emit";
import { EVENT } from "../../../platform/events";
import { logger } from "../../../platform/log";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import {
  INTAKE_JUDGE_NOT_BLOCKING_KEY,
  INTAKE_JUDGE_OPEN_SETTINGS_KEY,
  INTAKE_JUDGE_RETRY_KEY,
} from "./constants";
import { intakeJudgeFailure, type IntakeJudgeFields } from "./intakeLogic";
import { useIntakeStore } from "./intakeStore";

export interface IntakeJudgeFailureProps {
  item: IntakeJudgeFields & Pick<IntakeItem, "id">;
}

export function IntakeJudgeFailure({ item }: IntakeJudgeFailureProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const failure = intakeJudgeFailure(item);
  if (!failure) return null;
  const settingsTab = failure.settingsLink;

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await useIntakeStore.getState().retryJudge(item.id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const openSettings = () => {
    if (!settingsTab) return;
    emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: settingsTab }).catch((e: unknown) =>
      logger.warn("[issues] open judge settings failed", e),
    );
  };

  return (
    <div className="space-y-2" data-testid="intake-judge-failure">
      <InlineAlert tone="danger" role="status">
        <p>{t(failure.messageKey)}</p>
        <p className="text-caption text-fg-secondary">{t(INTAKE_JUDGE_NOT_BLOCKING_KEY)}</p>
      </InlineAlert>
      <div className="flex flex-wrap items-center gap-2">
        {settingsTab && (
          <button
            type="button"
            onClick={openSettings}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            {t(INTAKE_JUDGE_OPEN_SETTINGS_KEY)}
          </button>
        )}
        {failure.canRetry && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void retry()}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            {t(INTAKE_JUDGE_RETRY_KEY)}
          </button>
        )}
      </div>
      {error !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
        </InlineAlert>
      )}
    </div>
  );
}
