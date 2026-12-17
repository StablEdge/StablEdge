/**
 * 「处理外部审批」确认卡（S18–S20，task_action.action=decide_external）：Agent 只出卡，本人点确认后
 * 前端调 `issue_ext_decide(via=agent_card)`，和待办详情里的按钮是同一条命令。拒绝原因在卡上可改、
 * 不能清空（1–500 字）。外部原文（单子标题、发起人）整块用不可信样式。结束后收成结局行（8 种），
 * 超时保留整卡并给「去待办详情处理」；执行中数到 0 不打断（同 `TaskActionLive`）。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ClipboardCheck, ExternalLink } from "../../../shared/ui/icons";
import { EXT_CARD_DECISION, type ExtDecideSpec } from "../../../entities/chat/extDecideConfirmKind";
import { TASK_ACTION_MARKER, taskActionAnswer } from "../../../entities/chat/taskActionConfirmKind";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import { EXT_REASON_MAX, isReasonValid } from "../../../entities/issues/extSource";
import { CommandError } from "../../../platform/invoke";
import { EXT_DECIDE_VIA, issueExtApi } from "../../../platform/issueExt";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { DecisionCard, DecisionOutcomeRow, useDeadlineChip } from "../../chat/decision-card";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_DANGER_SOLID_CLASS,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { useIssuesPageRequestStore } from "../issuesPageRequestStore";
import { ExtDecideCardDetail } from "./ExtDecideCardDetail";
import {
  EXT_OUTCOME_META,
  extCardKey,
  extCardOutcome,
  extDoneReceipt,
  extPageRequestOf,
} from "./extDecideCardModel";
import {
  failedCodeOf,
  receiptOf,
  TASK_ACTION_I18N,
  TASK_ACTION_TEST_ID,
} from "./taskActionCardModel";
import { failedReceipt, TASK_ACTION_CODE } from "./taskActionErrors";
import { TaskActionMessageField } from "./TaskActionMessageField";
import { MESSAGE_FIELD, type MessageRule } from "./taskActionMessage";

const TIMEOUT_TEXT_KEY = "question.timeoutRemaining";
const I = TASK_ACTION_I18N;
const icon = <ClipboardCheck size={CHAT_BLOCK_ICON_SIZE} />;
const REASON_RULE: MessageRule = {
  field: MESSAGE_FIELD.REASON,
  max: EXT_REASON_MAX,
  required: true,
  toColleague: false,
};

export interface ExtDecideConfirmCardProps {
  questionId: string;
  spec: UserQuestionSpec;
  answer?: string;
  answerExpired?: boolean;
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
}

const openDetail = (ext: ExtDecideSpec) =>
  useIssuesPageRequestStore.getState().open(extPageRequestOf(ext));

function ExtLive({
  questionId,
  specId,
  ext,
  onSubmit,
  onExpire,
  timeoutSeconds,
  timeoutCategory,
}: Omit<ExtDecideConfirmCardProps, "spec" | "answer" | "answerExpired"> & {
  specId: string;
  ext: ExtDecideSpec;
  onExpire: () => void;
}) {
  const { t } = useTranslation("chat");
  const [running, setRunning] = useState(false);
  const reject = ext.decision === EXT_CARD_DECISION.REJECT;
  const [reason, setReason] = useState(ext.reason);
  const ready = !reject || isReasonValid(reason);
  const reply = useCallback(
    (marker: string, receipt = "") =>
      onSubmit(questionId, taskActionAnswer(specId, marker, receipt)),
    [onSubmit, questionId, specId],
  );
  const { chip, deadline } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: true,
    fullTextKey: TIMEOUT_TEXT_KEY,
  });
  useEffect(() => {
    if (deadline.expired && !running) onExpire();
  }, [deadline.expired, running, onExpire]);

  const confirm = async () => {
    setRunning(true);
    const sentReason = reject ? reason.trim() : null;
    try {
      const result = await issueExtApi.decide({
        intakeId: ext.intakeId || null,
        issueId: ext.issueId || null,
        decision: ext.decision,
        reason: sentReason,
        via: EXT_DECIDE_VIA.AGENT_CARD,
      });
      const receipt = extDoneReceipt(ext.decision, result.state);
      reply(TASK_ACTION_MARKER.DONE, sentReason ? `${receipt}\nreason=${sentReason}` : receipt);
    } catch (error: unknown) {
      const code = CommandError.is(error) ? String(error.code) : TASK_ACTION_CODE.FAILED;
      const detail = error instanceof Error ? error.message : String(error);
      reply(TASK_ACTION_MARKER.FAILED, failedReceipt(code, detail));
    }
  };

  return (
    <DecisionCard
      testId={TASK_ACTION_TEST_ID.card}
      dataState={running ? "running" : "waiting"}
      icon={icon}
      title={t(extCardKey("title", ext.decision))}
      summary={ext.title}
      status="waiting"
      deadline={chip}
      timeoutCategory={timeoutCategory}
      footerHint={t(`${I}.footer.decide_external`)}
      actions={
        <>
          <button
            type="button"
            className={reject ? CHAT_BUTTON_DANGER_SOLID_CLASS : CHAT_BUTTON_PRIMARY_CLASS}
            disabled={running || !ready}
            onClick={() => void confirm()}
            data-testid={TASK_ACTION_TEST_ID.confirm}
          >
            {running ? t(`${I}.running`) : t(extCardKey("confirm", ext.decision))}
          </button>
          <button
            type="button"
            className={CHAT_BUTTON_GHOST_CLASS}
            disabled={running}
            onClick={() => reply(TASK_ACTION_MARKER.CANCELLED)}
            data-testid={TASK_ACTION_TEST_ID.cancel}
          >
            {t(`${I}.cancel`)}
          </button>
        </>
      }
    >
      <div className={`flex flex-col gap-3 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <p className="text-body text-fg">{t(`${I}.lead.decide_external`)}</p>
        <ExtDecideCardDetail ext={ext} showReason={false} />
        {reject && (
          <TaskActionMessageField
            rule={REASON_RULE}
            value={reason}
            clipped={false}
            disabled={running}
            onChange={setReason}
            labelKey={`${I}.field.rejectReason`}
            hintKey={`${I}.message.hint.extReject`}
          />
        )}
      </div>
    </DecisionCard>
  );
}

/** 失败回执 `CODE: 说明` 里的说明部分。 */
function failedDetailOf(answer: string | undefined, code: string): string {
  const receipt = receiptOf(answer);
  return receipt.startsWith(code) ? receipt.slice(code.length).replace(/^:\s*/, "") : receipt;
}

function ExtOutcome({ ext, answer }: { ext: ExtDecideSpec; answer?: string }) {
  const { t } = useTranslation("chat");
  const outcome = extCardOutcome(answer, false, ext.decision);
  const meta = EXT_OUTCOME_META[outcome];
  const code = failedCodeOf(answer);
  return (
    <DecisionOutcomeRow
      testId={TASK_ACTION_TEST_ID.outcome}
      status={meta.status}
      label={meta.labelKey ? t(meta.labelKey) : undefined}
      tone={meta.tone}
      title={t(extCardKey("title", ext.decision))}
      summary={ext.title}
      defaultOpen={outcome === "failed"}
    >
      <div className="flex flex-col gap-2" data-outcome={outcome}>
        <ExtDecideCardDetail ext={ext} showReason />
        {outcome === "failed" && (
          <InlineAlert
            tone="danger"
            role="status"
            actions={
              <button
                type="button"
                className={CHAT_BUTTON_SOFT_CLASS}
                onClick={() => openDetail(ext)}
              >
                {t(`${I}.openDetail`)}
              </button>
            }
          >
            {t(`${I}.failed.ext`, { reason: failedDetailOf(answer, code) || code, code })}
          </InlineAlert>
        )}
      </div>
    </DecisionOutcomeRow>
  );
}

function ExtExpired({ ext, timeoutCategory }: { ext: ExtDecideSpec; timeoutCategory?: string }) {
  const { t } = useTranslation("chat");
  return (
    <DecisionCard
      testId={TASK_ACTION_TEST_ID.card}
      dataState="expired"
      icon={icon}
      title={t(extCardKey("title", ext.decision))}
      summary={ext.title}
      status="expired"
      timeoutCategory={timeoutCategory}
      timeoutExpired
      footerHint={t(`${I}.expiredHint.ext`)}
      actions={
        <button
          type="button"
          className={CHAT_BUTTON_SOFT_CLASS}
          onClick={() => openDetail(ext)}
          data-testid={TASK_ACTION_TEST_ID.manual}
        >
          <ExternalLink size={CHAT_BUTTON_ICON_SIZE} />
          {t(`${I}.manual.ext`)}
        </button>
      }
    >
      <div className={CHAT_BLOCK_BODY_PAD_CLASS}>
        <ExtDecideCardDetail ext={ext} showReason />
      </div>
    </DecisionCard>
  );
}

/** `AskTaskActionConfirmCard` 在题面带 `extDecideConfirm` 时分流过来。 */
export function ExtDecideConfirmCard({ spec, ...props }: ExtDecideConfirmCardProps) {
  const [localExpired, setLocalExpired] = useState(false);
  const expire = useCallback(() => setLocalExpired(true), []);
  const ext = spec.extDecideConfirm;
  if (!ext) return null;
  const outcome = extCardOutcome(
    props.answer,
    Boolean(props.answerExpired) || localExpired,
    ext.decision,
  );
  if (outcome === "expired")
    return <ExtExpired ext={ext} timeoutCategory={props.timeoutCategory} />;
  if (outcome !== "waiting") return <ExtOutcome ext={ext} answer={props.answer} />;
  return (
    <ExtLive
      questionId={props.questionId}
      specId={spec.id}
      ext={ext}
      timeoutSeconds={props.timeoutSeconds}
      timeoutCategory={props.timeoutCategory}
      onSubmit={props.onSubmit}
      onExpire={expire}
    />
  );
}
