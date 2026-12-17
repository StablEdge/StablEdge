/**
 * 问题导航里来信行引用到的对话标题，导航层统一订阅一次。
 *
 * 每行各自 `useChatStore(find)` 时，store 每更新一次（任意对话的每个 token）都要跑
 * 「来信行数 × 对话数」次查找；这里 selector 按 `threads` 引用缓存，`threads` 没换就直接
 * 返回上次的结果（O(1)），换了才建一次 id → 标题索引。结果用 `useShallow` 逐项比较，
 * 标题都没变时导航不重渲；变了也只有标题变了的那几行 props 变。
 */
import { useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../../stores/chatStore";

type ChatThreads = ReturnType<typeof useChatStore.getState>["threads"];
/** 与 ids 对齐；`undefined` 表示对话不在本窗口列表里（已删除或未同步）。 */
type AlignedTitles = readonly (string | undefined)[];

const NO_IDS: readonly string[] = [];
const NO_TITLES: AlignedTitles = [];

interface TitleCache {
  threads: ChatThreads | null;
  ids: readonly string[];
  titles: AlignedTitles;
}

function lookupTitles(threads: ChatThreads, ids: readonly string[]): AlignedTitles {
  if (ids.length === 0) return NO_TITLES;
  const wanted = new Set(ids);
  const byId = new Map<string, string>();
  for (const thread of threads) {
    if (wanted.has(thread.id)) byId.set(thread.id, thread.title);
  }
  return ids.map((id) => byId.get(id));
}

/** 来信行引用的对话 id（去重、保序）；没有来信时返回同一个空数组。 */
export function referencedThreadIds(
  questions: readonly { peerFromThreadId?: string }[],
): readonly string[] {
  const ids = new Set<string>();
  for (const question of questions) {
    if (question.peerFromThreadId) ids.add(question.peerFromThreadId);
  }
  return ids.size === 0 ? NO_IDS : [...ids];
}

/**
 * ids 引用稳定时（调用方按问题列表 memo），返回的 Map 只在某个标题变化时换新。
 * Map 里没有的 id 即对话不在列表里。
 */
export function useNavThreadTitles(ids: readonly string[]): ReadonlyMap<string, string> {
  const cache = useRef<TitleCache>({ threads: null, ids: NO_IDS, titles: NO_TITLES });
  const titles = useChatStore(
    useShallow((state) => {
      const last = cache.current;
      if (last.threads === state.threads && last.ids === ids) return last.titles;
      const next = lookupTitles(state.threads, ids);
      cache.current = { threads: state.threads, ids, titles: next };
      return next;
    }),
  );
  return useMemo(() => {
    const map = new Map<string, string>();
    ids.forEach((id, i) => {
      const title = titles[i];
      if (title !== undefined) map.set(id, title);
    });
    return map;
  }, [ids, titles]);
}
