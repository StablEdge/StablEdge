import { useMemo, useRef } from "react";
import { useChatStore } from "../../../stores/chatStore";
import type { QuestionSourceInfo } from "./questionSource";
import { collectQuestionSourcesCached } from "./questionSourceCache";

/**
 * 当前对话已加载段（完整段列表 + 渲染页）里非普通用户轮的来源，Host 索引不带来源时据此回退。
 * 选择器只取数组引用，段列表变了才重扫，store 的其他变化不触发遍历。
 * 流式输出时段列表频繁换新数组：已解析过的用户段走缓存，结果没变就沿用上一次的 Map 引用
 * （见 `collectQuestionSourcesCached`）。
 */
export function useLoadedQuestionSources(
  threadId: string | null,
  active: boolean,
): ReadonlyMap<string, QuestionSourceInfo> {
  const canonical = useChatStore((state) =>
    active && threadId ? state.segmentsByThread?.[threadId] : undefined,
  );
  const paged = useChatStore((state) =>
    active && threadId ? state.renderPagesByThread?.[threadId]?.segments : undefined,
  );
  const previous = useRef<ReadonlyMap<string, QuestionSourceInfo> | null>(null);
  return useMemo(() => {
    const next = collectQuestionSourcesCached([canonical, paged], previous.current);
    previous.current = next;
    return next;
  }, [canonical, paged]);
}
