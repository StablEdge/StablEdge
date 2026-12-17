/**
 * 把 sidecar 回报的切点映射成 segment seqNo，并为切点之前的 segment 取指纹（非阻断式上下文压缩设计 §5.1）。
 *
 * 切点指向原样保留的第一条消息：`{seq}` 是该历史项首个 segment 的 seqNo，`{model_iteration_id}`
 * 是本轮某次模型迭代。`coversThroughSeqNo` 取该 segment 之前最大的 seqNo。映射失败一律返回 null，不猜。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { sortSegments } from "../../stores/renderTurns";
import { stableTextFingerprint } from "../../stores/historyTrim";
import { CUT_ANCHOR_MODEL_ITERATION_KEY, CUT_ANCHOR_SEQ_KEY } from "./backgroundCompactConstants";

const FINGERPRINT_FIELD_SEPARATOR = "\u0000";

function anchorSegment(sorted: ChatSegment[], cutAnchor: unknown): ChatSegment | undefined {
  if (!cutAnchor || typeof cutAnchor !== "object") return undefined;
  const anchor = cutAnchor as Record<string, unknown>;
  const seq = anchor[CUT_ANCHOR_SEQ_KEY];
  if (typeof seq === "number" && Number.isInteger(seq)) {
    return sorted.find((segment) => segment.seqNo === seq);
  }
  const iteration = anchor[CUT_ANCHOR_MODEL_ITERATION_KEY];
  if (typeof iteration === "string" && iteration) {
    return sorted.find((segment) => segment.modelIterationId === iteration);
  }
  return undefined;
}

/** 切点之前（被摘要覆盖）的最后一个 seqNo；锚点缺失、找不到或之前没有 segment 时为 null。 */
export function resolveCoversThroughSeqNo(
  segments: ChatSegment[],
  cutAnchor: unknown,
): number | null {
  const sorted = sortSegments(segments);
  const anchor = anchorSegment(sorted, cutAnchor);
  if (!anchor) return null;
  let covers: number | null = null;
  for (const segment of sorted) {
    if (segment.seqNo >= anchor.seqNo) break;
    covers = segment.seqNo;
  }
  return covers;
}

/** seqNo 不大于 `coversThroughSeqNo` 的 segment 的指纹（id、seqNo、内容）。 */
export function coveredPrefixFingerprint(
  segments: ChatSegment[],
  coversThroughSeqNo: number,
): string {
  const parts = sortSegments(segments)
    .filter((segment) => segment.seqNo <= coversThroughSeqNo)
    .map((segment) =>
      [segment.id, String(segment.seqNo), stableTextFingerprint(segment.content || "")].join(
        FINGERPRINT_FIELD_SEPARATOR,
      ),
    );
  return stableTextFingerprint(parts.join("\n"));
}
