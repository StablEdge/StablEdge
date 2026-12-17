/**
 * 执行进度的读取与刷新节奏（Q175 ③b 返工）。
 *
 * - 只在组件挂着（详情面板打开）、页面可见、任务还在执行时刷新；面板关闭即卸载、页面隐藏
 *   （`document.visibilityState`）暂停、任务结束（`phase=ended`，或被停止）不再刷新。
 * - 事件驱动为主：负责对话的 `agent_stream` 出现 `todo_update` 帧（`todo_write` 改了清单），或该
 *   对话 `agent_thread_idle`（一轮收尾）时，等前端节流落盘后读一次。兜底轮询间隔见
 *   `PROGRESS_FALLBACK_MS`。宿主没有专门的「清单变了」事件（查过 docs/events.md，见报告）。
 * - 读失败时间隔逐次加倍到上限，成功一次回到兜底间隔；只保留最后一次成功的数据并标记失败，
 *   不弹提示。
 */
import { useEffect, useState } from "react";
import { EVENT, SSE_AGENT_EVENT, SSE_STREAM_THREAD_ID_FIELD } from "../../../platform/events";
import { getIssueProgress, type IssueProgressView } from "../../../platform/issueProgressCommands";
import { listenHostEvent } from "../../../platform/listen";
import { STREAM_SAVE_INTERVAL_MS } from "../../../stores/chatPersistence";
import { PROGRESS_EVENT_SETTLE_EXTRA_MS } from "./constants";
import {
  progressLive,
  progressRetryDelay,
  showsProgress,
  type ProgressIssue,
} from "./progressLogic";

const VISIBILITY_EVENT = "visibilitychange";
const HIDDEN_STATE: DocumentVisibilityState = "hidden";

export interface IssueProgressState {
  progress: IssueProgressView | null;
  /** 最近一次读取失败（数据是更早一次成功的结果）。 */
  failed: boolean;
}

function pageHidden(): boolean {
  return document.visibilityState === HIDDEN_STATE;
}

export function useIssueProgress(issue: ProgressIssue): IssueProgressState {
  const [state, setState] = useState<IssueProgressState>({ progress: null, failed: false });
  const visible = showsProgress(issue);
  const live = progressLive(issue);
  const threadId = issue.assigneeThreadId;
  const issueId = issue.id;

  useEffect(() => {
    if (!visible) return undefined;
    let alive = true;
    let timer: number | undefined;
    let failures = 0;
    const unlisteners: Array<Promise<() => void>> = [];

    const clear = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const schedule = (delay: number) => {
      clear();
      if (alive && live && !pageHidden()) timer = window.setTimeout(() => void load(), delay);
    };
    const load = async () => {
      clear();
      if (!alive || pageHidden()) return;
      try {
        const next = await getIssueProgress(issueId);
        if (!alive) return;
        if (!next) throw new Error("malformed issue progress");
        failures = 0;
        setState({ progress: next, failed: false });
      } catch {
        if (!alive) return;
        failures += 1;
        setState((prev) => ({ progress: prev.progress, failed: true }));
      }
      schedule(progressRetryDelay(failures));
    };
    // 失败退避期间不让事件插队，等退避到点再读。
    const onChange = () => {
      if (failures === 0) schedule(STREAM_SAVE_INTERVAL_MS + PROGRESS_EVENT_SETTLE_EXTRA_MS);
    };
    const onVisibility = () => {
      if (pageHidden()) clear();
      else void load();
    };

    void load();
    if (live && threadId) {
      document.addEventListener(VISIBILITY_EVENT, onVisibility);
      unlisteners.push(
        listenHostEvent(EVENT.HOST.AGENT_STREAM, (event) => {
          const frame = event.payload;
          if (
            frame.type === SSE_AGENT_EVENT.TODO_UPDATE &&
            frame[SSE_STREAM_THREAD_ID_FIELD] === threadId
          ) {
            onChange();
          }
        }),
        listenHostEvent(EVENT.HOST.AGENT_THREAD_IDLE, (event) => {
          if (event.payload.thread_id === threadId) onChange();
        }),
      );
    }
    return () => {
      alive = false;
      clear();
      document.removeEventListener(VISIBILITY_EVENT, onVisibility);
      for (const pending of unlisteners) {
        void pending.then((unlisten) => unlisten()).catch(() => undefined);
      }
    };
  }, [issueId, threadId, visible, live]);

  return visible ? state : { progress: null, failed: false };
}
