/**
 * 轮中送达的收尾对账：`midround_delivery_applied` 帧只发一次，帧丢了（宿主→前端途中、
 * 或流断在帧之前）模型这一轮已经看到了送达，界面与下一轮历史里却没有它。
 *
 * 收尾帧带本条流已注入的送达清单（`MID_ROUND_LEDGER_FIELD`）：sidecar 的 done / error 帧
 * 自带；宿主在用户停止、断流时合成收尾帧前先向 sidecar 查一次（`stream_midround.rs`）。
 * 这里按 `delivery_id` 补写还没有段的那几条，已有段的跳过——补写与正常帧同时到达也只落一段。
 *
 * 补写的段排在本轮末尾、各占一个 `${root}-steer-N` 用户回合（已不知道它原本落在哪个续答回合前，
 * 与断流补写插话同口径）；之后随收尾整轮保存。
 */
import {
  hasMidRoundDeliverySegment,
  parseMidRoundDeliveryLedger,
} from "../../entities/chat/midRoundDelivery";
import { steerRunCount, steerUserTurnId } from "../../entities/chat/userSteer";
import type { ChatState } from "../chatState";
import { withMidRoundDeliverySegment } from "./streamMidRoundDelivery";
import type { StreamContext } from "./streamSegments";

/** 补写收尾帧清单里还没有段的轮中送达；返回补写了几条。 */
export function settleMidRoundDeliveries(evt: Record<string, unknown>, ctx: StreamContext): number {
  const { threadId: tid } = ctx;
  const listed = parseMidRoundDeliveryLedger(evt);
  if (listed.length === 0) return 0;
  const current = ctx.get().segmentsByThread[tid] || [];
  const missing = listed.filter(
    (delivery) => !hasMidRoundDeliverySegment(current, delivery.delivery_id),
  );
  if (missing.length === 0) return 0;
  const root = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  let run = Math.max(ctx.steerRun ?? 0, steerRunCount(current, root));
  ctx.set((s: ChatState) => {
    let segments = s.segmentsByThread[tid] || [];
    for (const delivery of missing) {
      if (hasMidRoundDeliverySegment(segments, delivery.delivery_id)) continue;
      run += 1;
      segments = withMidRoundDeliverySegment(segments, tid, steerUserTurnId(root, run), delivery);
    }
    return { segmentsByThread: { ...s.segmentsByThread, [tid]: segments } };
  });
  ctx.rootAssistantTurnId = root;
  ctx.steerRun = run;
  return missing.length;
}
