/**
 * 岛对话列表与状态的 React 订阅（切换器、小球状态环、标题提醒点共用）。
 *
 * 选择器只返回原始值或经 `useShallow` 比较的数组，避免每次 store 变化都给出新引用而反复渲染。
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { Thread } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  parseIslandThreadIds,
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_THREADS,
  PREF_KEY_ISLAND_WORKSPACE,
} from "./islandPrefs";
import {
  aggregateIslandStatus,
  isIslandAlertStatus,
  threadIslandStatus,
  type IslandStatus,
} from "./islandStatus";
import { selectIslandThreads } from "./islandRoster";

interface IslandScope {
  ids: readonly string[];
  workspaceUuid: string | null;
}

/** 偏好里的岛列表与岛工作区；字符串不变就复用同一个数组。 */
function useIslandScope(): IslandScope {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_ISLAND_THREADS]);
  const current = useUiPreferences((s) => s.values[PREF_KEY_ISLAND_THREAD] || null);
  const workspaceUuid = useUiPreferences((s) => s.values[PREF_KEY_ISLAND_WORKSPACE] || null);
  const ids = useMemo(() => parseIslandThreadIds(raw, current), [raw, current]);
  return { ids, workspaceUuid };
}

/** 岛列表（置顶在前、其余按时间倒序）。 */
export function useIslandThreads(): Thread[] {
  const { ids, workspaceUuid } = useIslandScope();
  return useChatStore(useShallow((s) => selectIslandThreads(s.threads, ids, workspaceUuid)));
}

/** 小球状态环：所有岛对话里优先级最高的状态。 */
export function useIslandAggregateStatus(): IslandStatus {
  const { ids, workspaceUuid } = useIslandScope();
  return useChatStore((s) =>
    aggregateIslandStatus(
      selectIslandThreads(s.threads, ids, workspaceUuid).map((t) => threadIslandStatus(s, t.id)),
    ),
  );
}

/** 标题旁的提醒点：当前对话以外的岛对话有「等你处理」或「未读」。 */
export function useIslandBackgroundAlert(currentId: string | null): boolean {
  const { ids, workspaceUuid } = useIslandScope();
  return useChatStore((s) =>
    selectIslandThreads(s.threads, ids, workspaceUuid).some(
      (t) => t.id !== currentId && isIslandAlertStatus(threadIslandStatus(s, t.id)),
    ),
  );
}

/** 单条对话的状态（切换列表每一行）。 */
export function useIslandThreadStatus(threadId: string): IslandStatus {
  return useChatStore((s) => threadIslandStatus(s, threadId));
}
