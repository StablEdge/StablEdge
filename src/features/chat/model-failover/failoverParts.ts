/**
 * 兜底模型切换 / 断网轮询 / 输出上限提示段 → 渲染 part（renderTurns 已到行数上限，转换独立在这里）。
 */
import type { ChatSegment, RenderTurn } from "../../../entities/chat/types";
import {
  FAILOVER_FAILED_META_KEY,
  NETWORK_WAIT_STATUS,
  NOTICE_SEG_TYPES,
  RESPONDED_MODEL_META_KEY,
} from "./constants";

type AssistantPart = RenderTurn["parts"][number];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * 该段记录的「实际应答模型」；没有时返回空串。
 * 0.4.4 及更早落盘的 model_failover 段没有显式字段，回落到它的 toModel，历史回放同样正确。
 */
export function respondedModelOf(segment: ChatSegment): string {
  const meta = segment.metadata ?? {};
  const explicit = str(meta[RESPONDED_MODEL_META_KEY]);
  if (explicit) return explicit;
  return segment.segType === NOTICE_SEG_TYPES.MODEL_FAILOVER ? str(meta.toModel) : "";
}

/** 回复底部模型标签显示的模型：发生过兜底切换时取实际应答模型，否则取发起时选的模型。 */
export function turnLabelModelKey(turn: Pick<RenderTurn, "modelKey" | "respondedModelKey">) {
  return turn.respondedModelKey || turn.modelKey || "";
}

/** 不是这几类提示段时返回 null，由调用方继续走其它分支。 */
export function failoverNoticePart(segment: ChatSegment): AssistantPart | null {
  const meta = segment.metadata ?? {};
  if (segment.segType === NOTICE_SEG_TYPES.MODEL_FAILOVER) {
    return {
      type: "model_failover",
      seqNo: segment.seqNo,
      fromModel: str(meta.fromModel),
      toModel: str(meta.toModel),
      reason: str(meta.reason),
      ...(meta[FAILOVER_FAILED_META_KEY] === true ? { failed: true } : {}),
    };
  }
  if (segment.segType === NOTICE_SEG_TYPES.NETWORK_WAIT) {
    return {
      type: "network_wait",
      seqNo: segment.seqNo,
      status:
        meta.status === NETWORK_WAIT_STATUS.RESTORED
          ? NETWORK_WAIT_STATUS.RESTORED
          : NETWORK_WAIT_STATUS.WAITING,
      waitedSeconds: typeof meta.waitedSeconds === "number" ? meta.waitedSeconds : 0,
    };
  }
  if (segment.segType === NOTICE_SEG_TYPES.OUTPUT_LIMIT) {
    return { type: "output_limit", seqNo: segment.seqNo };
  }
  return null;
}
