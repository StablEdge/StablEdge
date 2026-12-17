/**
 * 按模型迭代归属 reasoning（回放 `reasoning_content` 与轮内逐字节一致）。
 *
 * 运行态一次迭代的 `reasoning_content` 是该迭代全部 thinking 增量的拼接
 * （`llm.proxy.stream_events` 把增量写进 `additional_kwargs.thinking`，LangChain 聚合时按序拼接）。
 * 按段落位置认领会丢：工具被预检拦下时没有 `tool_start`，thinking 段可能排在 tool_call 段之后，
 * 甚至在未执行回执之后才到，位置认领于是把它挂到下一条或丢掉，回放补成空串（抓包 round-0008 idx 10）。
 */
import type { ChatSegment } from "../entities/chat/types";
import { thinkingTextFromBlocks } from "../entities/chat/thinkingBlocks";

/**
 * 迭代没有 thinking 段（帧丢失 / 旧记录）时的兜底：签名思考块里 thinking 文本的拼接。
 * 上游 done 回传的块就是同一批增量的完整版，两者逐字相同（round-0007 idx 10 实测）。
 * 真源在 entities/chat/thinkingBlocks（仅签名块、隐藏块不贡献文字）；这里转出，原有引用不变。
 */
export { thinkingTextFromBlocks };

export interface IterationThinking {
  text: string;
  anchor?: number;
}

/** 有 tool_call 的迭代各自的 thinking 文本（按 seqNo 顺序拼接）；没有迭代 id 的段不收，留给按位置认领。 */
export function collectIterationThinking(
  turnSegments: ChatSegment[],
  toolIterations: ReadonlySet<string>,
): Map<string, IterationThinking> {
  const byIteration = new Map<string, IterationThinking>();
  for (const segment of turnSegments) {
    if (segment.role !== "assistant" || segment.segType !== "thinking") continue;
    const key = segment.modelIterationId;
    if (!key || !toolIterations.has(key) || !segment.content) continue;
    const current = byIteration.get(key);
    byIteration.set(key, {
      text: `${current?.text ?? ""}${segment.content}`,
      anchor: current?.anchor ?? segment.seqNo,
    });
  }
  return byIteration;
}

/** 这条段是否已按迭代认领（认领过的不再进入按位置累积）。 */
export function isIterationOwnedThinking(
  segment: ChatSegment,
  owned: ReadonlyMap<string, IterationThinking>,
): boolean {
  return (
    segment.segType === "thinking" &&
    !!segment.modelIterationId &&
    owned.has(segment.modelIterationId)
  );
}
