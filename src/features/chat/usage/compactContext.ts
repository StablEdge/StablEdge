import type { ChatSegment } from "../../../entities/chat/types";
import { memoBySegments } from "../../../entities/chat/segmentLookup";
import { useChatStore } from "../../../stores/chatStore";
import type { ChatState } from "../../../stores/chatState";
import { coversThroughSeqNoOf } from "../../../stores/historyAssembly";

function latestSummary(segments: readonly ChatSegment[]): ChatSegment | undefined {
  let latest: ChatSegment | undefined;
  for (const segment of segments) {
    if (segment.segType === "summary" && (!latest || segment.seqNo > latest.seqNo)) {
      latest = segment;
    }
  }
  return latest;
}

/**
 * 最新摘要覆盖到的 seqNo。后台压缩换入的摘要追加在末尾、只覆盖 `coversThroughSeqNo` 及之前，
 * 其后原样保留的尾部仍可再压（非阻断式上下文压缩设计 §5.1）；旧摘要以自身 seqNo 为界。
 */
function summaryCut(summary: ChatSegment | undefined): number {
  if (!summary) return Number.NEGATIVE_INFINITY;
  return coversThroughSeqNoOf(summary) ?? summary.seqNo;
}

/**
 * 最新摘要覆盖范围之后是否还有用户轮次。没有就没有可压的内容：history 已经从那条摘要开始，
 * 再压一次只会把摘要再总结一遍。
 *
 * 用量环的选择器每次 store 更新都会调用：结果按段数组引用缓存；用户段从尾部往前找，
 * 新的用户轮通常就在末尾。
 */
export const hasCompactableTurns = memoBySegments((segments: readonly ChatSegment[]): boolean => {
  const cut = summaryCut(latestSummary(segments));
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.role === "user" && segment.seqNo > cut) return true;
  }
  return false;
});

/**
 * 按 store 里能拿到的段判断某个对话是否可压。
 *
 * 打开长对话时默认只分页加载尾部（`renderPagesByThread`），`segmentsByThread` 要到发送等
 * 操作才会完整水合；只看后者会让未水合的对话一律显示「没有新对话」。尾页是对话末尾的
 * 连续片段，所以页内有用户段在摘要覆盖范围之后时可直接判定。页内没有摘要、或摘要的覆盖
 * 范围之后还有段不在页内（后台摘要的保留尾部可能早于页首）时无法排除，只要更早还有段就
 * 按可压处理，交给压缩流程自己兜底。
 */
export function threadHasCompactableTurns(state: ChatState, threadId: string): boolean {
  const full = state.segmentsByThread[threadId];
  if (full && threadId in state.hydratedRevisionByThread) return hasCompactableTurns(full);
  const page = state.renderPagesByThread[threadId];
  if (!page) return hasCompactableTurns(full ?? []);
  if (hasCompactableTurns(page.segments)) return true;
  if (!page.hasMoreBefore) return false;
  const summary = latestSummary(page.segments);
  if (!summary) return true;
  const firstSeqNo = page.minSeqNo ?? summary.seqNo;
  return summaryCut(summary) < firstSeqNo - 1;
}

/**
 * 发起一轮主动压缩：走普通发送管线，只是不写用户段、不调主模型。Sidecar 启动后台压缩任务后
 * 本轮立即结束，摘要轮后经 worker 通道送达（`postTurnCompaction`）；选不出切点等情况才当轮
 * 同步压缩（非阻断式上下文压缩设计 §4.4）。模型与档位按这条对话当前的选择。
 */
export function compactThreadContext(threadId: string): void {
  const state = useChatStore.getState();
  state.sendMessage({
    threadId,
    content: "",
    compactOnly: true,
    chatMode: state.modeByThread[threadId],
  });
}
