/**
 * 「对话定时」收件箱的宿主事件桥：随 `useTaskHostEvents`（AppShell 常驻）挂载，任务中心页
 * 不打开时入口角标和系统通知也照常工作。
 *
 * - `thread_schedule_run_changed`：先就地改本地那一条（已读 / 状态），运行结束且未读的记下来；
 *   对话正摆在前台就直接标已读；防抖后重读第一页，再按读到的记录发通知（每条 run 只一次）。
 * - `thread_schedule_changed`：防抖后重读定时项与第一页；`deleted` 先把该项和它的运行记录从本地抹掉
 *   （宿主不为被删的记录另发事件，翻过的更早页重读不到）。
 *
 * 外层壳不随账号重挂：登录 / 换号后（scopeRevision 或登录态变了、新令牌已装好）重读一次，
 * 同 `useIssueHostEvents`。换号前攒下、还没发的通知属于旧账号，刷新时丢弃。
 */
import { useEffect } from "react";
import type {
  ThreadScheduleChangedPayload,
  ThreadScheduleRunChangedPayload,
} from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { EVENT } from "../../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../../platform/listen";
import {
  accountScopeReadyForRefresh as scopeReadyForRefresh,
  useRefreshOnAccountScope,
} from "../../../stores/accountScopeRefresh";
import { INBOX_REFRESH_DEBOUNCE_MS, SCHEDULE_CHANGE_REASON } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { markReadIfDisplayed } from "./runActions";
import {
  isRunFinishedUnread,
  notifyRunFinished,
  retractRunNotification,
} from "./scheduleNotifications";

export interface InboxSync {
  onRunChanged: (payload: ThreadScheduleRunChangedPayload) => void;
  onScheduleChanged: (payload: ThreadScheduleChangedPayload) => void;
  /** 立刻执行挂起的刷新（测试与卸载前用）。 */
  flush: () => Promise<void>;
  dispose: () => void;
}

function refreshInbox(): void {
  void useScheduleInboxStore.getState().refresh();
}

/** 事件 → 防抖刷新 + 通知；与 React 无关，便于单测。 */
export function createInboxSync(debounceMs: number = INBOX_REFRESH_DEBOUNCE_MS): InboxSync {
  const finished = new Map<string, ThreadScheduleRunChangedPayload>();
  let batchGeneration = currentAccountScopeGeneration();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const sameScope = isCurrentAccountScopeGeneration(batchGeneration);
    const batch = sameScope ? [...finished.values()] : [];
    finished.clear();
    batchGeneration = currentAccountScopeGeneration();
    if (!scopeReadyForRefresh()) return;
    const generation = currentAccountScopeGeneration();
    await useScheduleInboxStore.getState().refresh();
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const runs = useScheduleInboxStore.getState().runs;
    for (const payload of batch) {
      notifyRunFinished(
        payload,
        runs.find((run) => run.id === payload.run_id),
      );
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), debounceMs);
  };

  return {
    onRunChanged: (payload) => {
      useScheduleInboxStore.getState().applyRunChanged(payload);
      retractRunNotification(payload);
      if (!isCurrentAccountScopeGeneration(batchGeneration)) {
        finished.clear();
        batchGeneration = currentAccountScopeGeneration();
      }
      if (isRunFinishedUnread(payload)) finished.set(payload.run_id, payload);
      markReadIfDisplayed(payload);
      schedule();
    },
    onScheduleChanged: (payload) => {
      if (payload.reason === SCHEDULE_CHANGE_REASON.DELETED) {
        useScheduleInboxStore.getState().forgetSchedule(payload.schedule_id);
      }
      schedule();
    },
    flush,
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      finished.clear();
    },
  };
}

export function useThreadScheduleInboxSync(): void {
  // 登录 / 换号后重读；Me 不走登录，等令牌装好读一次（同 P-027）。
  useRefreshOnAccountScope(refreshInbox, "schedule-inbox");

  useEffect(() => {
    let disposed = false;
    const unlistens: UnlistenFn[] = [];
    const sync = createInboxSync();

    void (async () => {
      const onRun = await listenHostEvent(EVENT.HOST.THREAD_SCHEDULE_RUN_CHANGED, (event) =>
        sync.onRunChanged(event.payload),
      );
      const onSchedule = await listenHostEvent(EVENT.HOST.THREAD_SCHEDULE_CHANGED, (event) =>
        sync.onScheduleChanged(event.payload),
      );
      if (disposed) {
        onRun();
        onSchedule();
        return;
      }
      unlistens.push(onRun, onSchedule);
    })();

    return () => {
      disposed = true;
      sync.dispose();
      unlistens.forEach((fn) => fn());
    };
  }, []);
}
