import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Loader2,
  Check,
  CheckCircle2,
  Circle,
  ClipboardList,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  RotateCcw,
} from "../../../shared/ui/icons";
import type { PlanTodo, RevisePlanHandler, StoredPlan } from "../../../entities/chat/types";
import { PLAN_STATUS } from "../../../entities/chat/planConstants";
import { normalizeTodoItems, renderablePlanTodos } from "../../../entities/chat/planNormalize";
import { asText, asTextList } from "../../../shared/text/payloadText";
import {
  effectivePlanStatus,
  isPlanExecutable,
  isPlanExecuting,
} from "../../../stores/planHelpers";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_ICON_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_FIELD_CLASS,
  CHAT_LIST_ICON_CLASS,
  CHAT_LIST_ICON_NOW_CLASS,
  CHAT_LIST_ICON_SIZE,
  CHAT_LIST_ROW_CLASS,
  CHAT_LIST_ROW_DONE_CLASS,
  CHAT_LIST_ROW_NOW_CLASS,
  CHAT_LIST_SUB_ICON_SIZE,
  CHAT_SECTION_DIVIDER_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import {
  ChatTaskCardFooter,
  ChatTaskCardHeader,
  ChatTaskCardProgress,
  ChatTaskCardShell,
} from "./ChatTaskCardShell";
import { getTodoCollapsedText } from "./TodoListCard.logic";
import { PlanCardActions } from "./PlanCardActions";

function isPlanTodoDone(todo: PlanTodo): boolean {
  return todo.status === "completed" || todo.status === "completed_unverified";
}

function currentPlanTodoText(todos: PlanTodo[], fallback: string): string {
  return (
    todos.find((todo) =>
      ["in_progress", "awaiting_review", "revision_required"].includes(todo.status),
    )?.content ??
    todos.find((todo) => todo.status === "pending")?.content ??
    fallback
  );
}

export function PlanCard({
  plan,
  onExecute,
  onRevise,
}: {
  plan: StoredPlan;
  onExecute?: (plan: StoredPlan, answeredQuestions?: Record<string, string>) => void;
  /** 卡内修改：由调用方发起带 `intent=revise` 的 plan 请求。 */
  onRevise?: RevisePlanHandler;
}) {
  const { t } = useTranslation("chat");
  const [showAssumptions, setShowAssumptions] = useState(false);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [collapsed, setCollapsed] = useState(false);
  const todos = useMemo(() => renderablePlanTodos(plan.todos), [plan.todos]);
  const [collapsedExecutionTodos, setCollapsedExecutionTodos] = useState<Record<string, boolean>>(
    () => Object.fromEntries(todos.filter(isPlanTodoDone).map((todo) => [todo.id, true])),
  );
  const previousTodoStatusRef = useRef(
    Object.fromEntries(todos.map((todo) => [todo.id, todo.status])),
  );
  const doneCount = todos.filter(
    (todo) => todo.status === "completed" || todo.status === "completed_unverified",
  ).length;
  const total = todos.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  // 执行链路（计划执行 / harness）只推进 todo 状态、不回写 plan.status，
  // 全部步骤完成即视为已完成——否则卡片永远停在"执行中"。
  const allDone = total > 0 && doneCount === total;
  const isExecuting = isPlanExecuting(plan);
  const status = effectivePlanStatus(plan);
  const isCompleted = status === PLAN_STATUS.COMPLETED || (!isExecuting && allDone);
  const isAbandoned = status === PLAN_STATUS.ABANDONED;
  const isHandedOff = !isCompleted && status === PLAN_STATUS.HANDED_OFF;
  const isSuperseded = status === PLAN_STATUS.SUPERSEDED;
  // 非 harness 的 executing（本轮执行在途 / 旧数据）已按 handed_off 归一，同样不能再执行。
  const isSettled = isCompleted || isExecuting || isAbandoned || isHandedOff || isSuperseded;
  const openQuestions = asTextList(plan.open_questions);
  const assumptions = asTextList(plan.assumptions);
  const hasOpenQuestions = openQuestions.length > 0;
  const allQuestionsAnswered =
    !hasOpenQuestions || openQuestions.every((_, idx) => (answers[idx] ?? "").trim().length > 0);
  const canExecute = allQuestionsAnswered && isPlanExecutable(plan);
  const collapsedStepText = currentPlanTodoText(todos, asText(plan.title));

  useEffect(() => {
    const previous = previousTodoStatusRef.current;
    setCollapsedExecutionTodos((current) => {
      let changed = false;
      const next = { ...current };
      for (const todo of todos) {
        const wasDone =
          previous[todo.id] === "completed" || previous[todo.id] === "completed_unverified";
        const nowDone = isPlanTodoDone(todo);
        if (nowDone && !wasDone && next[todo.id] !== true) {
          next[todo.id] = true;
          changed = true;
        } else if (
          wasDone &&
          !nowDone &&
          ["in_progress", "awaiting_review", "revision_required"].includes(todo.status) &&
          next[todo.id] !== false
        ) {
          next[todo.id] = false;
          changed = true;
        }
      }
      return changed ? next : current;
    });
    previousTodoStatusRef.current = Object.fromEntries(todos.map((todo) => [todo.id, todo.status]));
  }, [todos]);

  const [statusTone, statusLabel]: [StatusTagTone, string] = isExecuting
    ? ["run", t("plan.status.executing")]
    : isCompleted
      ? ["ok", t("plan.status.completed")]
      : isHandedOff
        ? ["ok", t("plan.status.handedOff")]
        : isSuperseded
          ? ["off", t("plan.status.superseded")]
          : isAbandoned
            ? ["off", t("plan.status.abandoned")]
            : hasOpenQuestions && !allQuestionsAnswered
              ? ["wait", t("plan.status.pendingInfo")]
              : ["wait", t("plan.status.pendingConfirm")];

  const buildAnsweredMap = (): Record<string, string> => {
    const result: Record<string, string> = {};
    openQuestions.forEach((q, idx) => {
      const a = (answers[idx] ?? "").trim();
      if (a) result[q] = a;
    });
    return result;
  };

  return (
    <ChatTaskCardShell>
      {/* header */}
      <ChatTaskCardHeader
        icon={<ClipboardList size={CHAT_BLOCK_ICON_SIZE} className={CHAT_BLOCK_ICON_CLASS} />}
        title={asText(plan.title)}
        titleClassName="text-body font-semibold text-fg"
        description={collapsed ? collapsedStepText : asText(plan.summary)}
        onToggle={() => setCollapsed((value) => !value)}
        expanded={!collapsed}
        className="py-3"
        trailing={
          <div className="flex items-center gap-2">
            <StatusTag tone={statusTone}>{statusLabel}</StatusTag>
            <ChevronDown
              size={CHAT_BUTTON_ICON_SIZE}
              className={`text-fg-muted transition-transform ${collapsed ? "-rotate-90" : ""}`}
            />
          </div>
        }
      />

      {!collapsed && (
        <>
          {/* progress + todos */}
          {total > 0 && (
            <>
              <ChatTaskCardProgress value={pct} complete={doneCount === total} />
              <div className="flex items-center justify-between px-4 py-1.5 text-caption text-fg-muted">
                <span>{t("plan.steps")}</span>
                <span className="font-mono tabular-nums">
                  {doneCount}/{total}
                  {(isExecuting || isCompleted) && (
                    <span className="ml-1.5 text-fg-subtle">{pct}%</span>
                  )}
                </span>
              </div>
              <div>
                {todos.map((todo) => {
                  const isActive = todo.status === "in_progress";
                  const isDone = todo.status === "completed";
                  const isReviewing = todo.status === "awaiting_review";
                  const needsRevision = todo.status === "revision_required";
                  const isUnverified = todo.status === "completed_unverified";
                  const executionTodos = normalizeTodoItems(plan.executionTodos?.[todo.id]);
                  const isNow = isActive || isReviewing || needsRevision;
                  return (
                    <div key={todo.id}>
                      <div
                        className={`${CHAT_LIST_ROW_CLASS} ${
                          isNow
                            ? CHAT_LIST_ROW_NOW_CLASS
                            : isDone || isUnverified
                              ? CHAT_LIST_ROW_DONE_CLASS
                              : ""
                        }`}
                      >
                        {isDone || isUnverified ? (
                          <Check size={CHAT_LIST_ICON_SIZE} className={CHAT_LIST_ICON_CLASS} />
                        ) : needsRevision ? (
                          <RotateCcw
                            size={CHAT_LIST_ICON_SIZE}
                            className={CHAT_LIST_ICON_NOW_CLASS}
                          />
                        ) : isNow ? (
                          <Loader2
                            size={CHAT_LIST_ICON_SIZE}
                            className={`animate-spin ${CHAT_LIST_ICON_NOW_CLASS}`}
                          />
                        ) : (
                          <Circle size={CHAT_LIST_ICON_SIZE} className={CHAT_LIST_ICON_CLASS} />
                        )}
                        <span className="min-w-0">{todo.content}</span>
                        {(isReviewing || needsRevision || isUnverified) && (
                          <StatusTag
                            tone={isUnverified ? "off" : "wait"}
                            className="ml-auto select-none"
                            title={
                              todo.reviewFeedback ||
                              todo.reviewReason ||
                              todo.degradedReason ||
                              undefined
                            }
                          >
                            {isReviewing
                              ? t("plan.todo.reviewing")
                              : needsRevision
                                ? t("plan.todo.revisionRequired")
                                : t("plan.todo.completedUnverified")}
                          </StatusTag>
                        )}
                        {executionTodos.length > 0 && (
                          <button
                            type="button"
                            aria-expanded={!collapsedExecutionTodos[todo.id]}
                            onClick={() =>
                              setCollapsedExecutionTodos((current) => ({
                                ...current,
                                [todo.id]: !current[todo.id],
                              }))
                            }
                            className={`shrink-0 rounded-chat-tag p-0.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg ${
                              isReviewing || needsRevision || isUnverified ? "" : "ml-auto"
                            }`}
                          >
                            <span className="sr-only">{todo.content}</span>
                            <ChevronDown
                              size={CHAT_BUTTON_ICON_SIZE}
                              className={`transition-transform ${
                                collapsedExecutionTodos[todo.id] ? "-rotate-90" : ""
                              }`}
                            />
                          </button>
                        )}
                      </div>
                      {executionTodos.length > 0 &&
                        collapsedExecutionTodos[todo.id] &&
                        !isDone &&
                        !isUnverified && (
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedExecutionTodos((current) => ({
                                ...current,
                                [todo.id]: false,
                              }))
                            }
                            className="flex w-full items-center gap-2 pb-2 pl-11 pr-4 text-left text-caption text-fg-muted transition-colors hover:text-fg-secondary"
                          >
                            <span className="block min-w-0 flex-1 truncate">
                              {getTodoCollapsedText(executionTodos)}
                            </span>
                          </button>
                        )}
                      {executionTodos.length > 0 && !collapsedExecutionTodos[todo.id] && (
                        <div className="pb-2 pl-11 pr-4 space-y-1">
                          {executionTodos.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center gap-2 text-caption text-fg-muted"
                            >
                              {item.status === "completed" ? (
                                <Check
                                  size={CHAT_LIST_SUB_ICON_SIZE}
                                  className={CHAT_LIST_ICON_CLASS}
                                />
                              ) : item.status === "in_progress" ? (
                                <Loader2
                                  size={CHAT_LIST_SUB_ICON_SIZE}
                                  className={`animate-spin ${CHAT_LIST_ICON_NOW_CLASS}`}
                                />
                              ) : (
                                <Circle
                                  size={CHAT_LIST_SUB_ICON_SIZE}
                                  className={CHAT_LIST_ICON_CLASS}
                                />
                              )}
                              <span className={item.status === "completed" ? "line-through" : ""}>
                                {item.status === "in_progress" ? item.activeForm : item.content}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* interactive open questions */}
          {hasOpenQuestions && !isSettled && (
            <div className={CHAT_SECTION_DIVIDER_CLASS}>
              <div className="px-4 py-2.5 flex items-center gap-2">
                <HelpCircle size={CHAT_BUTTON_ICON_SIZE} className={CHAT_BLOCK_ICON_CLASS} />
                <span className="text-caption font-semibold text-fg-secondary">
                  {t("plan.questionsTitle")}
                </span>
                <span className="font-mono text-caption text-fg-subtle tabular-nums">
                  ({Object.values(answers).filter((v) => v.trim()).length}/{openQuestions.length})
                </span>
              </div>
              <div className="px-4 pb-3 space-y-3">
                {openQuestions.map((q, idx) => {
                  const val = answers[idx] ?? "";
                  const filled = val.trim().length > 0;
                  return (
                    <div key={idx} className="space-y-1.5">
                      <div className="flex items-start gap-2 text-body">
                        <span
                          className={`mt-0.5 shrink-0 ${filled ? "text-fg-muted" : "text-chat-selected-fg"}`}
                        >
                          {filled ? (
                            <CheckCircle2 size={CHAT_LIST_ICON_SIZE} />
                          ) : (
                            <Circle size={CHAT_LIST_ICON_SIZE} />
                          )}
                        </span>
                        <span className="text-fg-secondary">{q}</span>
                      </div>
                      <div className="ml-6">
                        <input
                          type="text"
                          value={val}
                          onChange={(e) =>
                            setAnswers((prev) => ({ ...prev, [idx]: e.target.value }))
                          }
                          placeholder={t("plan.answerPlaceholder")}
                          className={CHAT_FIELD_CLASS}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* collapsible assumptions */}
          {assumptions.length > 0 && (
            <div className={CHAT_SECTION_DIVIDER_CLASS}>
              <button
                onClick={() => setShowAssumptions((v) => !v)}
                className="flex w-full items-center gap-1.5 px-4 py-2 text-caption font-medium text-fg-muted hover:text-fg-secondary transition-colors"
              >
                {showAssumptions ? (
                  <ChevronUp size={CHAT_BUTTON_ICON_SIZE} />
                ) : (
                  <ChevronDown size={CHAT_BUTTON_ICON_SIZE} />
                )}
                {t("plan.assumptions")}
                <span className="font-mono text-fg-subtle tabular-nums">
                  ({assumptions.length})
                </span>
              </button>
              {showAssumptions && (
                <div className="px-4 pb-3">
                  {assumptions.map((item, idx) => (
                    <div key={idx} className="flex items-start gap-1.5 text-body text-fg-muted">
                      <span className="text-fg-subtle mt-0.5">•</span>
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* action buttons：仅待确认阶段展示。执行中状态由头部状态点 + 进度条
          表达，不再渲染禁用的"执行中…"按钮占位（harness 卡片同样适用——
          其计划自动开跑，从无待确认阶段）。 */}
          {!isSettled && (
            <ChatTaskCardFooter padded={false}>
              {!canExecute && hasOpenQuestions && (
                <div className="px-4 py-2 text-caption text-fg-muted flex items-center gap-1.5">
                  <HelpCircle size={CHAT_BUTTON_ICON_SIZE} />
                  {t("plan.answerAllToExecuteHint")}
                </div>
              )}
              <PlanCardActions
                canExecute={canExecute}
                onExecute={() => onExecute?.(plan, buildAnsweredMap())}
                onRevise={(text) => onRevise?.(plan, text, buildAnsweredMap())}
              />
            </ChatTaskCardFooter>
          )}
        </>
      )}
    </ChatTaskCardShell>
  );
}
