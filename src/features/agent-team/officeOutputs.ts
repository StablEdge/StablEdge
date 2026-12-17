/**
 * 办公室对话里负责人登记的产出文件。
 *
 * 流式中到的文件在聊天 store 的 `fileOutputsByThread` 里；以前各轮的要从库里读，打开办公室和每轮结束时各读一次。
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { AgentFileOutput } from "../../entities/chat/renderTypes";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";

const NO_OUTPUTS: AgentFileOutput[] = [];

interface OfficeOutputState {
  byThread: Record<string, AgentFileOutput[]>;
}

const useOfficeOutputStore = create<OfficeOutputState>(() => ({ byThread: {} }));

export async function loadOfficeOutputs(threadId: string): Promise<void> {
  try {
    const rows = await invokeCmd(CMD.AGENT_OUTPUT_LIST, { threadId });
    const outputs = rows.map(
      (row): AgentFileOutput => ({
        id: row.id,
        file_name: row.file_name,
        stored_path: row.stored_path,
        file_size: row.file_size,
        mime_type: row.mime_type,
        created_at: row.created_at,
        turnId: row.turn_id,
        title: row.title,
        description: row.description,
        source: row.source,
        primary: row.primary,
      }),
    );
    useOfficeOutputStore.setState((state) => ({
      byThread: { ...state.byThread, [threadId]: outputs },
    }));
  } catch (error) {
    logger.warn("office outputs load failed:", error);
  }
}

const outputKey = (output: AgentFileOutput) => `${output.turnId}:${output.stored_path}`;

/** 库里的与流式中到的合在一起，同一轮的同一个文件只留一份（流式中到的不一定带 id）。 */
export function mergeOutputs(
  stored: AgentFileOutput[],
  live: AgentFileOutput[],
): AgentFileOutput[] {
  const seen = new Set(stored.map(outputKey));
  return [...stored, ...live.filter((output) => !seen.has(outputKey(output)))];
}

export function useOfficeOutputs(
  threadId: string | undefined,
  streaming: boolean,
): AgentFileOutput[] {
  const stored = useOfficeOutputStore((state) => (threadId ? state.byThread[threadId] : undefined));
  const live = useChatStore((state) =>
    threadId ? state.fileOutputsByThread[threadId] : undefined,
  );

  useEffect(() => {
    if (threadId && !streaming) void loadOfficeOutputs(threadId);
  }, [threadId, streaming]);

  return useMemo(() => mergeOutputs(stored ?? NO_OUTPUTS, live ?? NO_OUTPUTS), [stored, live]);
}
