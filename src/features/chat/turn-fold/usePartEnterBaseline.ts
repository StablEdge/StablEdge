import { useRef } from "react";
import { PART_ENTER_BURST_MAX } from "./constants";

/** 不淡入：比任何 seqNo 都大的基线。 */
export const NO_PART_ENTER = Number.POSITIVE_INFINITY;

interface Baseline {
  /** 已见过的最大 seqNo。 */
  seen: number;
  /** seqNo 大于它的段才淡入。 */
  enterAfter: number;
}

/**
 * 只有「在眼前新长出来」的段才淡入：挂载时已有的段（重开对话、重启后恢复流式）一律不播，
 * 一次涌进来太多段（回放、补齐）也不播。几百个段同时起一个位移动画会各自升成合成层，
 * WebView 来不及重绘，旧位置的画面会残留在新内容上。
 */
export function usePartEnterBaseline(seqNos: readonly number[], streaming: boolean): number {
  const lastSeqNo = seqNos.length > 0 ? seqNos[seqNos.length - 1] : -1;
  const baselineRef = useRef<Baseline | null>(null);
  const baseline = baselineRef.current;
  if (baseline === null) {
    baselineRef.current = { seen: lastSeqNo, enterAfter: lastSeqNo };
  } else if (lastSeqNo > baseline.seen) {
    const arrived = seqNos.filter((seqNo) => seqNo > baseline.seen).length;
    baselineRef.current = {
      seen: lastSeqNo,
      enterAfter: arrived > PART_ENTER_BURST_MAX ? lastSeqNo : baseline.seen,
    };
  }
  return streaming ? (baselineRef.current?.enterAfter ?? NO_PART_ENTER) : NO_PART_ENTER;
}
