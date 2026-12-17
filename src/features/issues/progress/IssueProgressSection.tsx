import { useId, useState } from "react";
import { Check, ChevronDown, ChevronUp, MessageCircle } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { IssueStepStatusView } from "../../../platform/issueProgressCommands";
import { openPeerThread } from "../../peer-inbox/peerMessages";
import { ISSUE_I18N_NS } from "../constants";
import { DETAIL_ICON_BUTTON_CLASS, DETAIL_ICON_SIZE } from "../detail/detailConstants";
import { minutesSince } from "../issueTime";
import {
  JUST_NOW_MINUTES,
  PROGRESS_COUNT_CLASS,
  PROGRESS_IDLE_CLASS,
  PROGRESS_KEY,
  PROGRESS_LIST_CLASS,
  PROGRESS_ROW_CLASS,
  PROGRESS_STRIP_CLASS,
  STEP_CHECK_ICON_SIZE,
  STEP_DOT_BASE_CLASS,
  STEP_DOT_CLASS,
  STEP_ROW_CLASS,
  STEP_TEXT_CLASS,
  STEPPER_CLASS,
  STEPPER_LABEL_CLASS,
  STEPPER_LINK_CLASS,
  STEPPER_LINK_DONE_CLASS,
  STEPPER_LINK_TODO_CLASS,
  STEPPER_NODE_CLASS,
} from "./constants";
import type { ProgressIssue } from "./progressLogic";
import { useIssueProgress } from "./useIssueProgress";

const DONE: IssueStepStatusView = "completed";
const RUNNING: IssueStepStatusView = "in_progress";

function StepDot({ status }: { status: IssueStepStatusView }) {
  return (
    <span className={`${STEP_DOT_BASE_CLASS} ${STEP_DOT_CLASS[status]}`}>
      {status === DONE && <Check size={STEP_CHECK_ICON_SIZE} aria-hidden="true" />}
    </span>
  );
}

export interface IssueProgressSectionProps {
  issue: ProgressIssue;
  /** 当前时间，测试可固定；默认渲染时取（每次读到新数据都会重渲染）。 */
  now?: number;
}

/**
 * 执行进度，固定在详情左侧底部的一条（详情稿 v13）。Agent 报了计划（`todo_write`）时显示
 * 「已完成 / 总数」和一行节点，每步一个，正在做的那步在节点旁写出名称；点右边的箭头在上方展开
 * 完整步骤，正在做的那行右侧是「最近一次动作 X 分钟前」。没报计划时只显示
 * 「进行中 · 最近一次动作 X 分钟前」，不拿工具调用凑步骤。有执行对话时给「打开执行对话」。
 * 刷新节奏见 `useIssueProgress`；读失败时保留上次结果，只加一个不显眼的「刷新失败」；
 * 从没读成功过就整条不显示。
 */
export function IssueProgressSection({ issue, now }: IssueProgressSectionProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { progress, failed } = useIssueProgress(issue);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  if (!progress) return null;
  const minutes = minutesSince(progress.lastActivityAt, now ?? Date.now());
  const ago =
    minutes < JUST_NOW_MINUTES
      ? t("issues.progress.justNow")
      : t("issues.progress.minutesAgo", { count: minutes });
  const { steps } = progress;
  const unlisted = progress.total - steps.length;
  const threadId = issue.assigneeThreadId;
  const openLabel = t("issues.progress.openThread");
  const foldLabel = t(expanded ? PROGRESS_KEY.collapse : PROGRESS_KEY.expand);

  return (
    <section className={PROGRESS_STRIP_CLASS} data-testid="issue-progress">
      {expanded && steps.length > 0 && (
        <div id={listId} className={PROGRESS_LIST_CLASS}>
          <ol className="flex flex-col gap-0.5">
            {steps.map((step, index) => (
              <li
                key={`${index}:${step.title}`}
                className={`${STEP_ROW_CLASS} ${STEP_TEXT_CLASS[step.status]}`}
                data-step-row={step.status}
              >
                <StepDot status={step.status} />
                <span className="min-w-0 flex-1 break-words">{step.title}</span>
                {step.status === RUNNING && (
                  <span className="shrink-0 text-micro text-fg-subtle">
                    {t(PROGRESS_KEY.lastActivity, { ago })}
                  </span>
                )}
              </li>
            ))}
          </ol>
          {unlisted > 0 && (
            <p className="text-micro text-fg-subtle">
              {t("issues.progress.more", { count: unlisted })}
            </p>
          )}
        </div>
      )}
      <div className={PROGRESS_ROW_CLASS}>
        {progress.total > 0 ? (
          <>
            <span className={PROGRESS_COUNT_CLASS}>
              {t("issues.progress.count", { done: progress.done, total: progress.total })}
            </span>
            <ol className={STEPPER_CLASS} aria-label={t("issues.progress.title")}>
              {steps.map((step, index) => (
                <li
                  key={`${index}:${step.title}`}
                  className={index === 0 ? STEPPER_NODE_CLASS : `${STEPPER_NODE_CLASS} flex-1`}
                  title={step.title}
                  data-step-status={step.status}
                >
                  {index > 0 && (
                    <span
                      aria-hidden="true"
                      className={`${STEPPER_LINK_CLASS} ${
                        steps[index - 1]?.status === DONE
                          ? STEPPER_LINK_DONE_CLASS
                          : STEPPER_LINK_TODO_CLASS
                      }`}
                    />
                  )}
                  <StepDot status={step.status} />
                  {/* 正在做的那步写出名称，其余只给读屏；展开时完整步骤在上面的列表里，这里不重复。 */}
                  {!expanded && (
                    <span className={step.status === RUNNING ? STEPPER_LABEL_CLASS : "sr-only"}>
                      {step.title}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </>
        ) : (
          <span className={PROGRESS_IDLE_CLASS} data-testid="issue-progress-idle">
            {t("issues.progress.noPlan", { ago })}
          </span>
        )}
        {failed && (
          <span
            className="mr-2 shrink-0 text-micro text-fg-subtle"
            data-testid="issue-progress-stale"
          >
            {t("issues.progress.refreshFailed")}
          </span>
        )}
        {threadId && (
          <button
            type="button"
            className={DETAIL_ICON_BUTTON_CLASS}
            aria-label={openLabel}
            title={openLabel}
            onClick={() => void openPeerThread(threadId)}
          >
            <MessageCircle size={DETAIL_ICON_SIZE} aria-hidden="true" />
          </button>
        )}
        {steps.length > 0 && (
          <button
            type="button"
            className={DETAIL_ICON_BUTTON_CLASS}
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-label={foldLabel}
            title={foldLabel}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? (
              <ChevronDown size={DETAIL_ICON_SIZE} aria-hidden="true" />
            ) : (
              <ChevronUp size={DETAIL_ICON_SIZE} aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    </section>
  );
}
