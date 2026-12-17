/**
 * 任务中心宿主事件桥（AppShell 挂载一次，全局生效——调度触发不依赖
 * 任务页是否打开，设计 §7 触发链）。
 *
 * - `TASK_DUE`：调度器已落 `queued` run 并 emit；前端加载定义执行节点图，
 *   终态记录覆盖写同一 runId；`trigger: manual` 是终端 `task.run` 转交的运行，
 *   带终端给的 `start_inputs`；
 * - `TASK_RUN_CHANGED`：任何 run 记录落盘后刷新列表徽标 / 展开中的记录；
 * - 「对话定时」页的收件箱与系统通知同样常驻（`useThreadScheduleInboxSync`）；
 * - 定时工作流的数据也常驻（`useWorkflowScheduleSync`），供消息中心「定时」页签里的工作流条目。
 */
import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent, listenHostEventInWindow, type UnlistenFn } from "../../platform/listen";
import { useThreadScheduleInboxSync } from "../thread-schedule/inbox/useThreadScheduleInboxSync";
import { useWorkflowScheduleSync } from "./schedule/useWorkflowScheduleSync";
import { useTaskStore } from "./taskStore";

export function useTaskHostEvents(): void {
  useThreadScheduleInboxSync();
  useWorkflowScheduleSync();
  useEffect(() => {
    let disposed = false;
    const unlistens: UnlistenFn[] = [];

    void (async () => {
      const onDue = await listenHostEventInWindow(EVENT.HOST.TASK_DUE, (event) => {
        const { task_id, run_id, trigger, start_inputs } = event.payload;
        void useTaskStore.getState().handleTaskDue(task_id, run_id, trigger, start_inputs);
      });
      const onChanged = await listenHostEvent(EVENT.HOST.TASK_RUN_CHANGED, (event) => {
        const { task_id } = event.payload;
        void useTaskStore.getState().refreshRuns(task_id);
      });
      if (disposed) {
        onDue();
        onChanged();
        return;
      }
      unlistens.push(onDue, onChanged);
    })();

    return () => {
      disposed = true;
      unlistens.forEach((fn) => fn());
    };
  }, []);
}
