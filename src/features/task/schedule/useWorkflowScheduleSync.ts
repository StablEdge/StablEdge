/**
 * 「工作流」一组的数据常驻（随 `useTaskHostEvents` 挂在 AppShell，任务中心不打开也工作）。
 *
 * - 登录 / 换号后（作用域令牌已装好）整份读一次；
 * - `TASK_RUN_CHANGED`：防抖后只重读那个任务（运行开始、结束都会触发）；
 * - 任务中心的列表变了（启停、改定时、删除）：防抖后整份重读；
 * - 在任务中心自己打开了某任务的运行记录：记为看过（设计稿第 11 节 ⑯）。
 */
import { useEffect } from "react";
import { EVENT } from "../../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../../platform/listen";
import {
  accountScopeReadyForRefresh as scopeReady,
  useRefreshOnAccountScope,
} from "../../../stores/accountScopeRefresh";
import { useTaskStore } from "../taskStore";
import { WORKFLOW_SCHEDULE_REFRESH_DEBOUNCE_MS } from "./constants";
import { lastScheduledFinishedAt } from "./workflowScheduleCards";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "./workflowScheduleStore";

function refreshAll(): void {
  void useWorkflowScheduleStore.getState().refresh();
}

export interface WorkflowScheduleSync {
  onRunChanged: (taskId: string) => void;
  onTasksChanged: () => void;
  /** 立刻执行挂起的刷新（测试与卸载前用）。 */
  flush: () => Promise<void>;
  dispose: () => void;
}

/** 事件 → 防抖刷新；与 React 无关，便于单测。 */
export function createWorkflowScheduleSync(
  debounceMs: number = WORKFLOW_SCHEDULE_REFRESH_DEBOUNCE_MS,
): WorkflowScheduleSync {
  const changedTasks = new Set<string>();
  let fullRefresh = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const tasks = [...changedTasks];
    const full = fullRefresh;
    changedTasks.clear();
    fullRefresh = false;
    if (!scopeReady()) return;
    const store = useWorkflowScheduleStore.getState();
    if (full || tasks.length > 1) await store.refresh();
    else if (tasks.length === 1) await store.refreshTask(tasks[0]);
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), debounceMs);
  };

  return {
    onRunChanged: (taskId) => {
      changedTasks.add(taskId);
      schedule();
    },
    onTasksChanged: () => {
      fullRefresh = true;
      schedule();
    },
    flush,
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      changedTasks.clear();
      fullRefresh = false;
    },
  };
}

/**
 * 跟着任务中心的 store：列表变了就整份重读；用户在任务中心自己打开了某任务的运行记录
 * （选中任务、运行列表读到），把它的看过时间记到最近一次定时运行的结束时间（⑰）。
 */
export function subscribeTaskCenter(
  sync: Pick<WorkflowScheduleSync, "onTasksChanged">,
): UnlistenFn {
  return useTaskStore.subscribe((state, prev) => {
    if (state.tasks !== prev.tasks && state.tasksLoaded) sync.onTasksChanged();
    if (state.runs === prev.runs || !state.selectedTaskId) return;
    const finishedAt = lastScheduledFinishedAt(state.runs);
    if (finishedAt === null) return;
    useWorkflowScheduleSeenStore.getState().markSeen({ [state.selectedTaskId]: finishedAt });
  });
}

export function useWorkflowScheduleSync(): void {
  // 登录 / 换号后整份读；Me 不走登录，等令牌装好读一次（同 P-027）。
  useRefreshOnAccountScope(refreshAll, "workflow-schedule");

  useEffect(() => {
    let disposed = false;
    const unlistens: UnlistenFn[] = [];
    const sync = createWorkflowScheduleSync();

    unlistens.push(subscribeTaskCenter(sync));

    void (async () => {
      const onChanged = await listenHostEvent(EVENT.HOST.TASK_RUN_CHANGED, (event) =>
        sync.onRunChanged(event.payload.task_id),
      );
      if (disposed) {
        onChanged();
        return;
      }
      unlistens.push(onChanged);
    })();

    return () => {
      disposed = true;
      sync.dispose();
      unlistens.forEach((fn) => fn());
    };
  }, []);
}
