/**
 * `midround_delivery_applied`：后台子代理结论 / 提问在本轮还没结束时被主图注入了上下文。
 *
 * 前端据此写一条系统轮用户段（`${root}-steer-N`，与插话共用编号），之后的回答换到
 * `${root}-run-N`。段 metadata 见 `entities/chat/midRoundDelivery`：界面按 `systemOrigin`
 * 画成与轮末送达同样的提示条并标「轮中送达」，重载后从持久化的段里原样恢复；模型当时看到的
 * 全文经 `streamDefinition.withUserModelText` 写进 metadata，下一轮 `historyAssembly` 原样回放。
 * 按 `delivery_id` 去重。
 *
 * 本文件同时导出轮中注入两类帧（插话、后台送达）的分发表，由 `streamHandlers/index` 展开。
 */
import {
  hasMidRoundDeliverySegment,
  midRoundDeliveryMetadata,
  parseMidRoundDelivery,
} from "../../entities/chat/midRoundDelivery";
import type { ChatSegment } from "../../entities/chat/types";
import type { MidRoundDelivery } from "../../generated/midRoundDeliveryProtocol";
import { SSE_AGENT_EVENT } from "../../platform/events";
import { createSegment, getNextSeqNo } from "../renderTurns";
import { withUserModelText } from "./streamDefinition";
import type { StreamContext } from "./streamSegments";
import { handleUserSteerApplied, injectUserTurn } from "./streamUserSteer";

/** 在末尾追加一条轮中送达段；已存在同 delivery_id 的段时原样返回。 */
export function withMidRoundDeliverySegment(
  segments: ChatSegment[],
  threadId: string,
  turnId: string,
  delivery: MidRoundDelivery,
): ChatSegment[] {
  if (hasMidRoundDeliverySegment(segments, delivery.delivery_id)) return segments;
  const segment = createSegment(
    threadId,
    turnId,
    getNextSeqNo(segments),
    "user",
    "user",
    delivery.content,
    {
      metadata: withUserModelText(
        midRoundDeliveryMetadata(delivery),
        delivery.model_content,
        delivery.content,
      ),
    },
  );
  return [...segments, segment];
}

export function handleMidRoundDeliveryApplied(evt: Record<string, unknown>, ctx: StreamContext) {
  const delivery = parseMidRoundDelivery(evt);
  if (!delivery) return;
  const { threadId: tid } = ctx;
  const current = ctx.get().segmentsByThread[tid] || [];
  if (hasMidRoundDeliverySegment(current, delivery.delivery_id)) return;
  injectUserTurn(ctx, current, (segments, turnId) =>
    withMidRoundDeliverySegment(segments, tid, turnId, delivery),
  );
}

/** 轮中注入帧：都在工具 → 思考之间写一条独立用户段并换回合。 */
export const MID_ROUND_INJECTION_HANDLERS: Record<
  string,
  (evt: Record<string, unknown>, ctx: StreamContext) => void
> = {
  [SSE_AGENT_EVENT.USER_STEER_APPLIED]: handleUserSteerApplied,
  [SSE_AGENT_EVENT.MIDROUND_DELIVERY_APPLIED]: handleMidRoundDeliveryApplied,
};
