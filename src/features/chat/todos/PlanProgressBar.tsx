import { useTranslation } from "react-i18next";
import { Check, Circle, ClipboardList, Loader2, RotateCcw } from "../../../shared/ui/icons";
import type { StoredPlan, TodoItem } from "../../../entities/chat/types";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  DOCK_LIST_ICON,
  DOCK_LIST_ICON_NOW,
  DOCK_LIST_ICON_SIZE,
  DOCK_LIST_ROW,
  DOCK_LIST_ROW_NOW,
  DOCK_LIST_TEXT,
  DOCK_LIST_TEXT_DONE,
  DOCK_LIST_TEXT_NOW,
  DockProgress,
} from "../composerDock";
import { DOCK_CHIP_ICON_SIZE } from "../dock-chips/constants";
import { DockChip, type DockChipSegment } from "../dock-chips/DockChip";
import { usePlanDockStore } from "./planDockStore";

type PlanTodo = StoredPlan["todos"][number];

const RUNNING_STATUSES = new Set(["in_progress", "awaiting_review", "revision_required"]);

function isDone(todo: PlanTodo): boolean {
  return todo.status === "completed" || todo.status === "completed_unverified";
}

const SUB_ICON_SIZE = 12;

function StepIcon({ status }: { status: string }) {
  if (status === "completed" || status === "completed_unverified")
    return <Check size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON} />;
  if (status === "revision_required")
    return <RotateCcw size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON_NOW} />;
  if (status === "in_progress" || status === "awaiting_review")
    return <Loader2 size={DOCK_LIST_ICON_SIZE} className={`animate-spin ${DOCK_LIST_ICON_NOW}`} />;
  return <Circle size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON} />;
}

interface ExecutionListProps {
  items: readonly TodoItem[];
}

function ExecutionList({ items }: ExecutionListProps) {
  return (
    <ul className="space-y-0.5 py-0.5 pl-7 pr-1.5">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-2 text-caption text-fg-muted">
          {item.status === "completed" ? (
            <Check size={SUB_ICON_SIZE} className={DOCK_LIST_ICON} />
          ) : item.status === "in_progress" ? (
            <Loader2 size={SUB_ICON_SIZE} className={`animate-spin ${DOCK_LIST_ICON_NOW}`} />
          ) : (
            <Circle size={SUB_ICON_SIZE} className={DOCK_LIST_ICON} />
          )}
          <span className={`min-w-0 ${item.status === "completed" ? "line-through" : ""}`}>
            {item.status === "in_progress" ? item.activeForm || item.content : item.content}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 停靠条里的计划胶囊：complex 模式下正在执行的计划。
 * 胶囊露「计划 n/m 进度 · 计划名 · 当前步骤」，泡泡里看摘要、全部步骤和当前步骤的执行子任务。
 * 开合放在 store，正文原位的提示行也能打开它。
 */
export function PlanProgressBar({ plan }: { plan: StoredPlan | null | undefined }) {
  const { t } = useTranslation("chat");
  const expanded = usePlanDockStore((s) => Boolean(plan) && s.expandedPlanId === plan?.plan_id);
  const setExpanded = usePlanDockStore((s) => s.setExpanded);
  if (!plan) return null;

  const todos = plan.todos ?? [];
  const doneCount = todos.filter(isDone).length;
  const currentStep =
    todos.find((todo) => RUNNING_STATUSES.has(todo.status)) ??
    todos.find((todo) => todo.status === "pending");
  const tagFor = (status: string) =>
    status === "awaiting_review"
      ? t("plan.todo.reviewing")
      : status === "revision_required"
        ? t("plan.todo.revisionRequired")
        : status === "completed_unverified"
          ? t("plan.todo.completedUnverified")
          : null;

  const count = `${doneCount}/${todos.length}`;
  const secondary = currentStep ? `${plan.title} · ${currentStep.content}` : plan.title;
  const segments: DockChipSegment[] = [{ id: "title", content: t("dock.kind.plan") }];
  if (todos.length > 0) {
    segments.push(
      { id: "count", content: count },
      { id: "progress", content: <DockProgress done={doneCount} total={todos.length} /> },
    );
  }
  segments.push({ id: "step", content: secondary, secondary: true, title: secondary });

  return (
    <DockChip
      kind="plan"
      testId="plan-progress"
      icon={<ClipboardList size={DOCK_CHIP_ICON_SIZE} />}
      segments={segments}
      open={expanded}
      onOpenChange={(open) => setExpanded(plan.plan_id, open)}
      bubble={{
        title: plan.title,
        end: (
          <>
            <StatusTag tone="run">{t("plan.status.executing")}</StatusTag>
            {todos.length > 0 && (
              <>
                <DockProgress done={doneCount} total={todos.length} />
                <span>{count}</span>
              </>
            )}
          </>
        ),
      }}
    >
      {plan.summary && (
        <p className="mb-1 border-b border-chat-divider px-1.5 pb-1.5 pt-1 text-caption text-fg-muted">
          {plan.summary}
        </p>
      )}
      <ul className="space-y-0.5">
        {todos.map((todo) => {
          const running = RUNNING_STATUSES.has(todo.status);
          const done = isDone(todo);
          const tag = tagFor(todo.status);
          const executionTodos = running ? (plan.executionTodos?.[todo.id] ?? []) : [];
          return (
            <li key={todo.id}>
              <div className={`${DOCK_LIST_ROW} ${running ? DOCK_LIST_ROW_NOW : ""}`}>
                <StepIcon status={todo.status} />
                <span
                  className={`min-w-0 ${
                    done ? DOCK_LIST_TEXT_DONE : running ? DOCK_LIST_TEXT_NOW : DOCK_LIST_TEXT
                  }`}
                >
                  {todo.content}
                </span>
                {tag && (
                  <StatusTag
                    tone={todo.status === "completed_unverified" ? "off" : "wait"}
                    className="ml-auto"
                    title={
                      todo.reviewFeedback || todo.reviewReason || todo.degradedReason || undefined
                    }
                  >
                    {tag}
                  </StatusTag>
                )}
              </div>
              {executionTodos.length > 0 && <ExecutionList items={executionTodos} />}
            </li>
          );
        })}
      </ul>
    </DockChip>
  );
}
