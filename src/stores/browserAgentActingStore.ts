/**
 * Agent 操作用户浏览器标签的指示条状态（按 tab_id）。
 *
 * 真相源在宿主 `agent_browser::user_tab::acting`；本 store 只镜像三个宿主事件
 * （`EVENT.HOST.BROWSER_TAB_AGENT_ACTING_STARTED / _STEP / _ENDED`，见 docs/events.md「指示条事件」）
 * 并提供「停止」action。只放状态和 action：事件订阅由指示条组件挂载时完成，
 * 把 payload 交给 `onStarted / onStep / onEnded`。
 */
import { create } from "zustand";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import type {
  BrowserTabAgentActingEndedPayload,
  BrowserTabAgentActingStartedPayload,
  BrowserTabAgentActingStepPayload,
} from "../generated/commands";

/** 结束原因（宿主 `EndReason::wire`）。 */
export type BrowserAgentEndReason = "done" | "error" | "stopped" | "took_over";

export interface BrowserAgentActing {
  threadId: string;
  /** 最近一步的 i18n key（`editor.browserAgent.step.<step>`）；刚开始时为 null。 */
  step: string | null;
  /** 指示条是否处于「Agent 正在操作」状态。 */
  active: boolean;
  /** 结束原因；进行中为 null。 */
  endedReason: BrowserAgentEndReason | null;
}

interface BrowserAgentActingState {
  byTab: Record<string, BrowserAgentActing>;
  onStarted: (payload: BrowserTabAgentActingStartedPayload) => void;
  onStep: (payload: BrowserTabAgentActingStepPayload) => void;
  onEnded: (payload: BrowserTabAgentActingEndedPayload) => void;
  /** 用户点「停止」。返回宿主是否确有进行中的操作被停下。 */
  stop: (tabId: string) => Promise<boolean>;
  /** 指示条关闭（用户看过结束提示后收起）。 */
  dismiss: (tabId: string) => void;
}

function asEndReason(reason: string): BrowserAgentEndReason {
  return reason === "done" || reason === "stopped" || reason === "took_over" ? reason : "error";
}

export const useBrowserAgentActingStore = create<BrowserAgentActingState>()((set) => ({
  byTab: {},
  onStarted: ({ tab_id, thread_id }) =>
    set((s) => ({
      byTab: {
        ...s.byTab,
        [tab_id]: { threadId: thread_id, step: null, active: true, endedReason: null },
      },
    })),
  onStep: ({ tab_id, thread_id, step }) =>
    set((s) => ({
      byTab: {
        ...s.byTab,
        [tab_id]: { threadId: thread_id, step, active: true, endedReason: null },
      },
    })),
  onEnded: ({ tab_id, thread_id, reason }) =>
    set((s) => ({
      byTab: {
        ...s.byTab,
        [tab_id]: {
          threadId: thread_id,
          step: s.byTab[tab_id]?.step ?? null,
          active: false,
          endedReason: asEndReason(reason),
        },
      },
    })),
  stop: (tabId) => invokeCmd(CMD.BROWSER_TAB_AGENT_STOP, { tabId }),
  dismiss: (tabId) =>
    set((s) => {
      const { [tabId]: _removed, ...rest } = s.byTab;
      return { byTab: rest };
    }),
}));
