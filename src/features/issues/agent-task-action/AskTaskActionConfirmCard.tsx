/**
 * Agent 调 `issue` 工具 accept / decline / approve / return 弹出的「处理同事任务」确认卡
 * （input_kind=task_action_confirm）入口：按作答与过期选「待确认 / 结局行 / 已过期」。
 *
 * 卡片只做本人的决定：点「确认」后按待办页同一套函数执行（`runTaskAction`），成功回
 * `task_action_done`，失败回 `task_action_failed` + 错误码；点「取消」回 `task_action_cancelled`。
 * 结束后收成一行结局；超时保留整卡，给「去待办页处理」。
 *
 * 验收（approve / return）的留言在卡上可改（`TaskActionMessageField`），确认时按卡上的原文发；
 * 结局行从回执取实际发出的留言，留言没发出时加一句提示。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ClipboardCheck, ExternalLink } from "../../../shared/ui/icons";
import {
  TASK_ACTION_MARKER,
  taskActionAnswer,
  type TaskActionSpec,
} from "../../../entities/chat/taskActionConfirmKind";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { DecisionCard, DecisionOutcomeRow, useDeadlineChip } from "../../chat/decision-card";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { useIssuesPageRequestStore } from "../issuesPageRequestStore";
import { ExtDecideConfirmCard } from "./ExtDecideConfirmCard";
import {
  actionKey,
  failedCodeOf,
  isNotPendingFailure,
  pageRequestOf,
  receiptOf,
  TASK_ACTION_I18N,
  TASK_ACTION_TEST_ID,
  taskActionStatus,
} from "./taskActionCardModel";
import { failedReceipt, TASK_ACTION_CODE } from "./taskActionErrors";
import { TaskActionDetail } from "./TaskActionDetail";
import { TaskActionMessageField } from "./TaskActionMessageField";
import {
  initialMessage,
  messageReady,
  messageRuleOf,
  sentMessageOf,
  withMessage,
} from "./taskActionMessage";

const TIMEOUT_TEXT_KEY = "question.timeoutRemaining";
const icon = <ClipboardCheck size={CHAT_BLOCK_ICON_SIZE} />;

export interface AskTaskActionConfirmCardProps {
  questionId: string;
  spec: UserQuestionSpec;
  answer?: string;
  answerExpired?: boolean;
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
}

type LiveProps = Omit<AskTaskActionConfirmCardProps, "spec" | "answer" | "answerExpired"> & {
  task: TaskActionSpec;
  specId: string;
  onExpire: () => void;
};

function TaskActionLive({ questionId, specId, task, onSubmit, onExpire, ...timing }: LiveProps) {
  const { t } = useTranslation("chat");
  const [running, setRunning] = useState(false);
  const rule = useMemo(() => messageRuleOf(task), [task]);
  const initial = useMemo(() => (rule ? initialMessage(task, rule) : null), [task, rule]);
  const [message, setMessage] = useState(initial?.text ?? "");
  const ready = messageReady(rule, message);
  const reply = useCallback(
    (marker: string, receipt = "") =>
      onSubmit(questionId, taskActionAnswer(specId, marker, receipt)),
    [onSubmit, questionId, specId],
  );
  const { chip, deadline } = useDeadlineChip({
    seconds: timing.timeoutSeconds,
    category: timing.timeoutCategory,
    active: true,
    fullTextKey: TIMEOUT_TEXT_KEY,
  });
  // 执行中数到 0 不打断：结果回来后照常作答，过期与否以 sidecar 为准。
  useEffect(() => {
    if (deadline.expired && !running) onExpire();
  }, [deadline.expired, running, onExpire]);

  const confirm = async () => {
    setRunning(true);
    try {
      // 执行链路拉着对话 store 和待办页的 store；点了才加载，卡片注册表不因此成环。
      const { runTaskAction } = await import("./taskActionRun");
      const outcome = await runTaskAction(rule ? withMessage(task, rule, message) : task);
      reply(outcome.marker, outcome.receipt);
    } catch {
      // 只有按需加载本身失败才会到这里（`runTaskAction` 不抛错）。
      reply(TASK_ACTION_MARKER.FAILED, failedReceipt(TASK_ACTION_CODE.FAILED, ""));
    }
  };

  return (
    <DecisionCard
      testId={TASK_ACTION_TEST_ID.card}
      dataState={running ? "running" : "waiting"}
      icon={icon}
      title={t(actionKey(task.action, "title"))}
      summary={task.title}
      status="waiting"
      deadline={chip}
      timeoutCategory={timing.timeoutCategory}
      footerHint={t(`${TASK_ACTION_I18N}.footer`)}
      actions={
        <>
          <button
            type="button"
            className={CHAT_BUTTON_PRIMARY_CLASS}
            disabled={running || !ready}
            onClick={() => void confirm()}
            data-testid={TASK_ACTION_TEST_ID.confirm}
          >
            {running ? t(`${TASK_ACTION_I18N}.running`) : t(actionKey(task.action, "confirm"))}
          </button>
          <button
            type="button"
            className={CHAT_BUTTON_GHOST_CLASS}
            disabled={running}
            onClick={() => reply(TASK_ACTION_MARKER.CANCELLED)}
            data-testid={TASK_ACTION_TEST_ID.cancel}
          >
            {t(`${TASK_ACTION_I18N}.cancel`)}
          </button>
        </>
      }
    >
      <div className={`flex flex-col gap-3 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <p className="text-body text-fg">{t(`${TASK_ACTION_I18N}.lead`)}</p>
        <TaskActionDetail spec={task} skip={rule?.field} />
        {rule && (
          <TaskActionMessageField
            rule={rule}
            value={message}
            clipped={initial?.clipped ?? false}
            disabled={running}
            onChange={setMessage}
          />
        )}
      </div>
    </DecisionCard>
  );
}

function TaskActionOutcome({ task, answer }: { task: TaskActionSpec; answer?: string }) {
  const { t } = useTranslation("chat");
  const status = taskActionStatus(answer, false);
  const notPending = isNotPendingFailure(answer);
  const rule = messageRuleOf(task);
  const sent = sentMessageOf(receiptOf(answer));
  // 执行成功时展开看到的是实际发出的留言（本人可能改过或清空）；其余结局显示 Agent 当时给的。
  const shown = rule && status === "approved" ? withMessage(task, rule, sent.text) : task;
  return (
    <DecisionOutcomeRow
      testId={TASK_ACTION_TEST_ID.outcome}
      status={status}
      title={t(actionKey(task.action, "title"))}
      summary={notPending ? t(`${TASK_ACTION_I18N}.failed.notPendingShort`) : task.title}
    >
      <div className="flex flex-col gap-2">
        <TaskActionDetail spec={shown} />
        {status === "approved" && sent.failedCode && (
          <InlineAlert tone="warning" role="status" data-testid={TASK_ACTION_TEST_ID.messageFailed}>
            {t(`${TASK_ACTION_I18N}.message.failed`, { code: sent.failedCode })}
          </InlineAlert>
        )}
        {status === "failed" && (
          <InlineAlert tone={notPending ? "info" : "danger"} role="status">
            {notPending
              ? t(`${TASK_ACTION_I18N}.failed.notPending`)
              : t(`${TASK_ACTION_I18N}.failed.generic`, { code: failedCodeOf(answer) })}
          </InlineAlert>
        )}
      </div>
    </DecisionOutcomeRow>
  );
}

function TaskActionExpired({
  task,
  timeoutCategory,
}: {
  task: TaskActionSpec;
  timeoutCategory?: string;
}) {
  const { t } = useTranslation("chat");
  const open = () => useIssuesPageRequestStore.getState().open(pageRequestOf(task));
  return (
    <DecisionCard
      testId={TASK_ACTION_TEST_ID.card}
      dataState="expired"
      icon={icon}
      title={t(actionKey(task.action, "title"))}
      summary={task.title}
      status="expired"
      timeoutCategory={timeoutCategory}
      timeoutExpired
      footerHint={t(`${TASK_ACTION_I18N}.expiredHint`)}
      actions={
        <button
          type="button"
          className={CHAT_BUTTON_SOFT_CLASS}
          onClick={open}
          data-testid={TASK_ACTION_TEST_ID.manual}
        >
          <ExternalLink size={CHAT_BUTTON_ICON_SIZE} />
          {t(`${TASK_ACTION_I18N}.manual`)}
        </button>
      }
    >
      <div className={CHAT_BLOCK_BODY_PAD_CLASS}>
        <TaskActionDetail spec={task} />
      </div>
    </DecisionCard>
  );
}

/** 题面解析不了：不落回普通表单（没有可选项），给一个只能取消的卡。 */
function InvalidCard({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <DecisionCard
      testId={TASK_ACTION_TEST_ID.card}
      dataState="invalid"
      icon={icon}
      title={t(`${TASK_ACTION_I18N}.invalidTitle`)}
      status="waiting"
      actions={
        <button
          type="button"
          className={CHAT_BUTTON_GHOST_CLASS}
          onClick={onCancel}
          data-testid={TASK_ACTION_TEST_ID.cancel}
        >
          {t(`${TASK_ACTION_I18N}.cancel`)}
        </button>
      }
    >
      <div className={`${CHAT_BLOCK_BODY_PAD_CLASS} text-caption text-fg-muted`} role="status">
        {t(`${TASK_ACTION_I18N}.invalid`)}
      </div>
    </DecisionCard>
  );
}

export function AskTaskActionConfirmCard({ spec, ...props }: AskTaskActionConfirmCardProps) {
  const [localExpired, setLocalExpired] = useState(false);
  const expire = useCallback(() => setLocalExpired(true), []);
  if (spec.extDecideConfirm) return <ExtDecideConfirmCard spec={spec} {...props} />;
  const task = spec.taskActionConfirm;
  const { questionId, answer, answerExpired, onSubmit } = props;
  if (!task) {
    if (answer || answerExpired) return null;
    const cancel = () =>
      onSubmit(questionId, taskActionAnswer(spec.id, TASK_ACTION_MARKER.CANCELLED));
    return <InvalidCard onCancel={cancel} />;
  }
  const status = taskActionStatus(answer, Boolean(answerExpired) || localExpired);
  if (status === "expired") {
    return <TaskActionExpired task={task} timeoutCategory={props.timeoutCategory} />;
  }
  if (status !== "waiting") return <TaskActionOutcome task={task} answer={answer} />;
  return (
    <TaskActionLive
      questionId={questionId}
      specId={spec.id}
      task={task}
      timeoutSeconds={props.timeoutSeconds}
      timeoutCategory={props.timeoutCategory}
      onSubmit={onSubmit}
      onExpire={expire}
    />
  );
}
