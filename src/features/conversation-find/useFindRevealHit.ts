/**
 * 折叠 / 开窗内容与对话内查找的衔接：当前命中落在某块折叠内容里时，先把它展开、
 * 把开窗裁掉的部分放回来，DOM 里有了文字，定位才找得到关键词。
 *
 * segment id 全局唯一，所以不必知道所在对话，直接在所有对话的定位请求里找。
 */
import { useEffect, useMemo, useRef } from "react";
import { useConversationFindStore } from "./conversationFindStore";
import { pendingReveal } from "./pendingReveal";

const ID_SEPARATOR = "\n";

/** 命中这些 segment 的待定位请求序号；没有命中（或已消费）时为 0。每次跳转序号都会变。 */
export function useFindRevealNonce(segmentIds: readonly (string | undefined)[]): number {
  const key = segmentIds.filter(Boolean).join(ID_SEPARATOR);
  const ids = useMemo(() => new Set(key ? key.split(ID_SEPARATOR) : []), [key]);
  return useConversationFindStore((state) => {
    if (ids.size === 0) return 0;
    for (const request of Object.values(state.revealByThread)) {
      if (pendingReveal(request) && ids.has(request.segmentId)) return request.nonce;
    }
    return 0;
  });
}

/**
 * 跳到这些 segment 时调用 `onHit`（展开折叠 / 放回开窗裁掉的部分）。
 * 之后用户仍可自己收起；下一次跳到这里会再调用。
 */
export function useOnFindHit(segmentIds: readonly (string | undefined)[], onHit: () => void): void {
  const nonce = useFindRevealNonce(segmentIds);
  const onHitRef = useRef(onHit);
  onHitRef.current = onHit;
  useEffect(() => {
    if (nonce) onHitRef.current();
  }, [nonce]);
}

interface PartWithSegment {
  type: string;
  segmentId?: string;
}

/** 一组 part 里可被查找的正文段 id（助手正文 output 才带 segmentId）。 */
export function partSegmentIds(parts: readonly PartWithSegment[]): string[] {
  const ids: string[] = [];
  for (const part of parts) {
    if (part.type === "output" && part.segmentId) ids.push(part.segmentId);
  }
  return ids;
}
