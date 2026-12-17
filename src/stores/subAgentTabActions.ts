/**
 * 子代理标签的打开动作（P5）。
 *
 * WorkerGroupCard 的 worker 行点击 → 在对话工作区打开对应隐藏线程。
 */
import { subagentThreadId, type WorkerInfo } from "../entities/chat/types";
import { livePhaseThisSession } from "../features/subagent-dialog/sessionLive";
import { useChatStore } from "./chatStore";

/** 标签标题缺省名与截断长度（task 摘要过长时收口）。 */
const SUB_AGENT_TAB_DEFAULT_TITLE = "子代理";
const SUB_AGENT_TAB_TITLE_MAX_CHARS = 24;

function capabilitiesOf(worker: Partial<WorkerInfo> | undefined, workerId: string) {
  return {
    workerId: worker?.id || workerId,
    steerable: worker?.steerable,
    dialog: worker?.dialog,
    interactive: worker?.interactive,
  };
}

export function openSubAgentTab(
  workerId: string,
  title?: string,
  worker?: Partial<WorkerInfo>,
): void {
  if (!workerId) return;
  const id = worker?.instanceThreadId || subagentThreadId(workerId);
  const store = useChatStore.getState();
  const existing = store.subagentTabs[id];
  const display = (title || SUB_AGENT_TAB_DEFAULT_TITLE).slice(0, SUB_AGENT_TAB_TITLE_MAX_CHARS);
  const parentThreadId =
    worker?.parentThreadId || existing?.parentThreadId || store.activeThreadId || "";
  const workspaceUuid =
    existing?.workspaceUuid ??
    store.threads.find((thread) => thread.id === parentThreadId)?.workspaceUuid ??
    null;
  const capabilities = existing?.workerId ? {} : capabilitiesOf(worker, workerId);
  // 标签还没有 phase 时，用本次运行亲眼见过的状态回填（不用卡片上落库的 phase）。
  const live = existing?.phase
    ? undefined
    : livePhaseThisSession(existing?.workerId || worker?.id || workerId);
  useChatStore.setState((state) => ({
    subagentTabs: {
      ...state.subagentTabs,
      [id]: {
        // 对话能力与状态（workerId / phase / steerable …）由 worker_* 事件维护，打开标签时保留。
        // 标签状态不在（重载、关掉后重开、派出时没有标签）：从卡片回填 worker 与能力；phase
        // 不取卡片上落库的旧值，只取本次运行收到过的（`sessionLive`），重启后仍等下一帧 worker_state。
        ...capabilities,
        ...existing,
        ...(live ? { phase: live } : {}),
        threadId: id,
        instanceId: worker?.instanceId,
        parentThreadId,
        workspaceUuid,
        title: display,
        capability: worker?.capability,
      },
    },
  }));
  store.switchThread(id);
}
