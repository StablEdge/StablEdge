/**
 * 手机对话摘要里的安全档四个字段（docs/mode/手机安全档契约.md §3.7）：直接读镜像，每条对话都带。
 */
import {
  threadSafetySource,
  useThreadSafetyStore,
  type ThreadSafetyLevel,
  type ThreadSafetySource,
} from "../../stores/threadSafetyStore";
import { SAFETY_SOURCE } from "./constants";

export interface ThreadSafetySummary {
  thread_safety_level: ThreadSafetyLevel;
  thread_safety_source: ThreadSafetySource;
  thread_safety_expires_at: number | null;
  thread_safety_revision: number;
}

export function safetySummaryOf(threadId: string): ThreadSafetySummary {
  const state = useThreadSafetyStore.getState();
  const entry = state.entries[threadId];
  const source = threadSafetySource(state, threadId);
  return {
    thread_safety_level: entry?.level ?? state.globalLevel,
    thread_safety_source: source,
    thread_safety_expires_at: source === SAFETY_SOURCE.MOBILE ? (entry?.expires_at ?? null) : null,
    thread_safety_revision: state.revision,
  };
}
