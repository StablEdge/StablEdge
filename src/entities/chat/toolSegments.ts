/**
 * 工具类片段：表示这一轮已经发出或执行过工具（含子代理执行）。
 *
 * 错误条重试（Q-86）用它判断失败轮「执行过工具」：工具可能已写文件、跑 shell、发消息，
 * 原地重跑会把副作用静默再做一遍，所以这类轮次不提供重试。
 */
import type { ChatSegment, SegmentType } from "./types";

/**
 * 工具调用、工具结果、工具授权卡，以及子代理执行组（`worker_group`：子代理在其中调用
 * 工具，同样可能已产生副作用）。
 */
export const TOOL_SEGMENT_TYPES: ReadonlySet<SegmentType> = new Set<SegmentType>([
  "tool_call",
  "tool_result",
  "tool_permission",
  "worker_group",
]);

/** 是否为工具类片段：工具角色，或段类型属于 {@link TOOL_SEGMENT_TYPES}。不论工具成败、是否已结束。 */
export function isToolSegment(seg: Pick<ChatSegment, "role" | "segType">): boolean {
  return seg.role === "tool" || TOOL_SEGMENT_TYPES.has(seg.segType);
}
