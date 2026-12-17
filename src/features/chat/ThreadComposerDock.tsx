import type { ComponentProps } from "react";
import { BackgroundCompactRow } from "../background-compact/BackgroundCompactRow";
import { BackgroundSubagentBar } from "../background-subagents/BackgroundSubagentBar";
import { IntegrationBranchBar } from "../subagent-branches/IntegrationBranchBar";
import { DecisionDockChip } from "./decision-dock/DecisionDockChip";
import { DockChipHost } from "./dock-chips/DockChipHost";
import { EditChangesBar } from "./edit-changes";
import { PlanProgressBar } from "./todos/PlanProgressBar";
import { TodoProgressBar } from "./todos/TodoProgressBar";

/**
 * 对话输入框上方的停靠条：待确认（固定排第一个）、计划进度、待办、改动汇总、待应用的集成分支、后台子代理 / 终端、
 * 后台整理上下文等各出一个胶囊，由宿主按优先级排成每行 4 个；都没有内容时整块不占位。
 * 只读的子代理对话不显示后台任务。
 */
export function ThreadComposerDock({
  threadId,
  active,
  plan,
  todos,
  readOnly,
}: {
  threadId: string | null;
  active: boolean;
  plan: ComponentProps<typeof PlanProgressBar>["plan"];
  todos: ComponentProps<typeof TodoProgressBar>["todos"];
  readOnly: boolean;
}) {
  return (
    <DockChipHost>
      <DecisionDockChip threadId={threadId} />
      <PlanProgressBar plan={plan} />
      <TodoProgressBar todos={todos} />
      <EditChangesBar threadId={threadId} active={active} />
      {!readOnly && <IntegrationBranchBar threadId={threadId} active={active} />}
      {!readOnly && <BackgroundSubagentBar threadId={threadId} />}
      {!readOnly && <BackgroundCompactRow threadId={threadId} />}
    </DockChipHost>
  );
}
