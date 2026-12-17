/**
 * 成员某次执行的过程：从他的隐藏线程里取出那一次的思考与工具步骤。
 *
 * 成员是持久实例，一个隐藏线程里攒着他在这间办公室做过的每一次；`worker_*` 事件把每次执行
 * 写成 turn id 为 `<线程>-<worker id>-run` 的片段（与子代理实况同一份数据）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { RenderTurn } from "../../entities/chat/renderTypes";
import { buildRenderTurns } from "../../stores/renderTurns";
import { MEMBER_RUN_TURN_SUFFIX } from "./constants";

/** 这次执行的过程；最后那段正文就是群里已经显示的结论，不再重复。没有片段时为 `null`。 */
export function processTurn(
  segments: ChatSegment[],
  threadId: string,
  workerId: string,
): RenderTurn | null {
  const turnId = `${threadId}-${workerId}${MEMBER_RUN_TURN_SUFFIX}`;
  const run = segments.filter((segment) => segment.turnId === turnId);
  const turn = buildRenderTurns(run).find((item) => item.role === "assistant");
  if (!turn) return null;
  const parts = turn.parts.at(-1)?.type === "output" ? turn.parts.slice(0, -1) : turn.parts;
  return parts.length > 0 ? { ...turn, parts } : null;
}
