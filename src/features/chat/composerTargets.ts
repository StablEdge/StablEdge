import { useCallback, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId } from "../../stores/chatActions/chatGroupActions";
import type { ComposerContent } from "./composerContent";
import { insertIntoComposer, useComposerInsertRegistry } from "./composerInsert";

/** 一个可以写入文字的对话分屏。 */
export interface ComposerTarget {
  threadId: string;
  title: string;
  /** 分屏序号，从 1 开始，按屏幕上从左到右。 */
  pane: number;
  focused: boolean;
}

/** 各分屏当前显示的、输入框已挂载的对话，按分屏从左到右排列。 */
export function useComposerTargets(): ComposerTarget[] {
  // 选择器只返回原始值的扁平数组，useShallow 才能判定「没变」，否则每次都是新对象会无限重渲染。
  const threadIds = useChatStore(
    useShallow((s) => (s.chatGroups ?? []).map((group) => chatGroupActiveId(s, group.id) ?? "")),
  );
  const focusedFlags = useChatStore(
    useShallow((s) => (s.chatGroups ?? []).map((group) => group.id === s.focusedChatGroupId)),
  );
  const titles = useChatStore(
    useShallow((s) =>
      threadIds.map((id) => s.threads?.find((thread) => thread.id === id)?.title ?? ""),
    ),
  );
  const insertable = useComposerInsertRegistry((s) => s.ids);
  return useMemo(
    () =>
      threadIds.flatMap((threadId, index) =>
        threadId && insertable[threadId]
          ? [{ threadId, title: titles[index], pane: index + 1, focused: focusedFlags[index] }]
          : [],
      ),
    [focusedFlags, insertable, threadIds, titles],
  );
}

/**
 * React 之外的调用方（编辑器右键「引用到对话」）用：写进哪个对话的输入框。聚焦分屏优先，
 * 否则按分屏从左到右取第一个，与标注发送条、HTML 标注的取目标规则一致；没有可写的输入框为 null。
 */
export function currentComposerThreadId(): string | null {
  const state = useChatStore.getState();
  const insertable = useComposerInsertRegistry.getState().ids;
  const candidates = (state.chatGroups ?? []).flatMap((group) => {
    const threadId = chatGroupActiveId(state, group.id);
    return threadId && insertable[threadId]
      ? [{ threadId, focused: group.id === state.focusedChatGroupId }]
      : [];
  });
  return (candidates.find((item) => item.focused) ?? candidates[0])?.threadId ?? null;
}

export interface CopyToComposer {
  targets: ComposerTarget[];
  /** 正在让用户从多个分屏里挑一个。 */
  choosing: boolean;
  /** 只有一个分屏时直接写入并返回 true；多个时进入挑选状态，返回 false。 */
  start: () => boolean;
  pick: (threadId: string) => void;
  cancel: () => void;
}

/**
 * 「复制到对话」：只有一个对话分屏时直接写进它的输入框；有多个时先让用户选写进哪一个，
 * 避免默默写进某个看不见焦点的分屏。
 */
export function useCopyToComposer(
  getContent: () => ComposerContent,
  onDone?: () => void,
): CopyToComposer {
  const targets = useComposerTargets();
  const [choosing, setChoosing] = useState(false);
  const pick = useCallback(
    (threadId: string) => {
      setChoosing(false);
      insertIntoComposer(threadId, getContent());
      onDone?.();
    },
    [getContent, onDone],
  );
  const start = useCallback(() => {
    if (targets.length === 1) {
      pick(targets[0].threadId);
      return true;
    }
    if (targets.length > 1) setChoosing(true);
    return false;
  }, [pick, targets]);
  const cancel = useCallback(() => setChoosing(false), []);
  return { targets, choosing, start, pick, cancel };
}
