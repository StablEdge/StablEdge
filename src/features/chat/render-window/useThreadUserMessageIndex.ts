import { useEffect, useMemo, useState } from "react";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import type { RenderTurn } from "../../../stores/chatStore";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { parseHostOrigin } from "../question-nav/questionSource";
import { useLoadedQuestionSources } from "../question-nav/useLoadedQuestionSources";
import {
  buildQuestions,
  buildRemoteIndex,
  createUserMessageIndexCache,
  type HostUserMessage,
} from "./userMessageIndexCache";

const pending = new Map<string, Promise<HostUserMessage[]>>();
const EMPTY: HostUserMessage[] = [];

/** A→B→A 时复用同一账号同一对话的在途索引；完成后不额外保留旧数据。 */
function readIndex(threadId: string, key: string) {
  const existing = pending.get(key);
  if (existing) return existing;
  const flight = invokeCmd(CMD.THREAD_USER_MESSAGES_LIST, { threadId })
    .then(parseHostMessages)
    .finally(() => {
      if (pending.get(key) === flight) pending.delete(key);
    });
  pending.set(key, flight);
  return flight;
}

function parseHostMessages(value: unknown): HostUserMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (
      typeof record.turnId !== "string" ||
      typeof record.seqNo !== "number" ||
      typeof record.content !== "string"
    ) {
      return [];
    }
    return [
      {
        turnId: record.turnId,
        ...(typeof record.id === "string" && record.id ? { segmentId: record.id } : {}),
        seqNo: record.seqNo,
        content: record.content,
        origin: parseHostOrigin(record.origin),
        ...(typeof record.createdAt === "number" ? { createdAt: record.createdAt } : {}),
        ...(typeof record.modelKey === "string" && record.modelKey
          ? { modelKey: record.modelKey }
          : {}),
      },
    ];
  });
}

/**
 * 独立于消息页和 DOM 窗口读取当前对话的全部用户气泡索引。
 * Host 只返回 user 内容，不把大体积 assistant/tool 正文带入 WebView。
 * 来源优先用 Host 下发的 `origin`；旧 Host 或尚未落库的本地轮次按已加载段的 metadata、
 * 再按正文送达标记回退。
 * 流式输出时本地轮次频繁换新数组：Host 层不跟着重算，逐条结果按输入缓存，列表没变就沿用
 * 上一次的数组引用（见 `userMessageIndexCache`）。
 */
export function useThreadUserMessageIndex(
  threadId: string | null,
  active: boolean,
  liveTurns: RenderTurn[],
): UserQuestionAnchor[] {
  const generation = currentAccountScopeGeneration();
  const key = `${generation}:${threadId}`;
  const [loaded, setLoaded] = useState<{ key: string; rows: HostUserMessage[] }>();
  const remote = loaded?.key === key ? loaded.rows : EMPTY;
  const loadedSources = useLoadedQuestionSources(threadId, active);
  const cache = useMemo(() => createUserMessageIndexCache(), [key]);

  useEffect(() => {
    let cancelled = false;
    if (!active || !threadId || generation < 0) return;
    const current = () => !cancelled && generation === currentAccountScopeGeneration();
    void Promise.resolve()
      .then(() => (current() ? readIndex(threadId, key) : null))
      .then((rows) => {
        if (rows && current()) setLoaded({ key, rows });
      })
      .catch((error) => {
        logger.warn("[chat] failed to load user message index", { threadId, error: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [active, generation, key, threadId]);

  const remoteIndex = useMemo(
    () => buildRemoteIndex(remote, loadedSources, cache),
    [cache, loadedSources, remote],
  );
  return useMemo(
    () => buildQuestions(remoteIndex, liveTurns, loadedSources, cache),
    [cache, liveTurns, loadedSources, remoteIndex],
  );
}
