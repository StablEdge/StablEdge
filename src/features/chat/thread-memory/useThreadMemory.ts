/**
 * 一个对话的「本对话记忆」：打开时读一次，宿主广播 `thread_memory_changed`（Agent 写入、
 * 别的窗口改动）时重读；改 / 删带期望修订号，冲突时重读后把错误交给面板显示。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadMemoryEntry } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { invokeCmd } from "../../../platform/invoke";
import { listenHostEvent } from "../../../platform/listen";
import { THREAD_MEMORY_STATUS, type ThreadMemoryStatus } from "./constants";

export interface ThreadMemoryState {
  status: ThreadMemoryStatus;
  entries: ThreadMemoryEntry[];
  error: unknown;
  update: (entry: ThreadMemoryEntry, text: string) => Promise<void>;
  remove: (entry: ThreadMemoryEntry) => Promise<void>;
}

export function useThreadMemory(threadId: string | null | undefined): ThreadMemoryState {
  const [status, setStatus] = useState<ThreadMemoryStatus>(THREAD_MEMORY_STATUS.LOADING);
  const [entries, setEntries] = useState<ThreadMemoryEntry[]>([]);
  const [error, setError] = useState<unknown>(null);
  // 切换对话后，上一个对话迟到的读取结果不能覆盖当前列表。
  const current = useRef(threadId);
  current.current = threadId;

  const reload = useCallback(async () => {
    if (!threadId) {
      setEntries([]);
      setStatus(THREAD_MEMORY_STATUS.READY);
      return;
    }
    try {
      const list = await invokeCmd(CMD.THREAD_MEMORY_LIST, { threadId });
      if (current.current !== threadId) return;
      setEntries(list);
      setError(null);
      setStatus(THREAD_MEMORY_STATUS.READY);
    } catch (failure: unknown) {
      if (current.current !== threadId) return;
      setError(failure);
      setStatus(THREAD_MEMORY_STATUS.FAILED);
    }
  }, [threadId]);

  useEffect(() => {
    setStatus(THREAD_MEMORY_STATUS.LOADING);
    void reload();
    if (!threadId) return;
    const off = listenHostEvent(EVENT.HOST.THREAD_MEMORY_CHANGED, (event) => {
      if (event.payload.thread_id === threadId) void reload();
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, [threadId, reload]);

  /** 失败时先重读（冲突说明 Agent 刚改过，面板要显示最新内容），再把错误抛给调用方。 */
  const mutate = useCallback(
    async (run: () => Promise<ThreadMemoryEntry>, apply: (entry: ThreadMemoryEntry) => void) => {
      try {
        apply(await run());
      } catch (failure: unknown) {
        await reload();
        throw failure;
      }
    },
    [reload],
  );

  const update = useCallback(
    (entry: ThreadMemoryEntry, text: string) =>
      mutate(
        () =>
          invokeCmd(CMD.THREAD_MEMORY_UPDATE, {
            threadId: threadId ?? "",
            id: entry.id,
            expectedRevision: entry.revision,
            text,
            scopeToken: requireAccountScopeToken(),
          }),
        (next) => setEntries((list) => list.map((item) => (item.id === next.id ? next : item))),
      ),
    [mutate, threadId],
  );

  const remove = useCallback(
    (entry: ThreadMemoryEntry) =>
      mutate(
        () =>
          invokeCmd(CMD.THREAD_MEMORY_DELETE, {
            threadId: threadId ?? "",
            id: entry.id,
            expectedRevision: entry.revision,
            scopeToken: requireAccountScopeToken(),
          }),
        (gone) => setEntries((list) => list.filter((item) => item.id !== gone.id)),
      ),
    [mutate, threadId],
  );

  return { status, entries, error, update, remove };
}
