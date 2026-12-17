import { useChatStore } from "../../../stores/chatStore";
import type { ChatState } from "../../../stores/chatState";
import { pendingInterventionOf } from "../intervention/pendingIntervention";
import type { ThreadLinkGroup } from "./threadLinkApi";
import {
  CAPSULE_DOT_MAX,
  LINK_DOT_PRIORITY,
  LINK_DOT_TONE,
  REPORT_STATE,
  type LinkDotTone,
} from "./constants";

/** 从对话的界面状态：宿主报错优先，其次等用户、运行中，否则空闲。 */
export function slaveTone(
  state: Pick<ChatState, "streamingByThread" | "segmentsByThread">,
  threadId: string,
  reportState: string | null,
): LinkDotTone {
  if (reportState === REPORT_STATE.ERROR) return LINK_DOT_TONE.ERROR;
  if (pendingInterventionOf(state.segmentsByThread[threadId])) return LINK_DOT_TONE.WAIT;
  if (state.streamingByThread[threadId]) return LINK_DOT_TONE.RUN;
  return LINK_DOT_TONE.IDLE;
}

export interface DotSummary {
  tones: LinkDotTone[];
  /** 超出 CAPSULE_DOT_MAX 的个数。 */
  overflow: number;
  hasError: boolean;
}

/** 按优先级排序（报错最前）后截到上限。 */
export function summarizeDots(tones: readonly LinkDotTone[], max = CAPSULE_DOT_MAX): DotSummary {
  const sorted = [...tones].sort((a, b) => LINK_DOT_PRIORITY[a] - LINK_DOT_PRIORITY[b]);
  return {
    tones: sorted.slice(0, max),
    overflow: Math.max(0, sorted.length - max),
    hasError: sorted.includes(LINK_DOT_TONE.ERROR),
  };
}

const TONE_SEPARATOR = ",";

/**
 * 订阅一组从对话的状态。拼成字符串比较：流式 token 每次都换 segments 引用，
 * 不能让标签栏 / 左栏跟着重渲。
 */
export function useSlaveTones(groups: readonly ThreadLinkGroup[]): Record<string, LinkDotTone> {
  const key = useChatStore((s) =>
    groups
      .flatMap((group) => group.slaves)
      .map((slave) => `${slave.thread_id}=${slaveTone(s, slave.thread_id, slave.report_state)}`)
      .join(TONE_SEPARATOR),
  );
  const out: Record<string, LinkDotTone> = {};
  if (!key) return out;
  for (const entry of key.split(TONE_SEPARATOR)) {
    const index = entry.lastIndexOf("=");
    out[entry.slice(0, index)] = entry.slice(index + 1) as LinkDotTone;
  }
  return out;
}
