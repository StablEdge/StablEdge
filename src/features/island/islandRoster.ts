/**
 * 岛对话名册（岛列表）：哪些对话算「岛里的」、按什么顺序列、哪条算空对话。
 *
 * 来源标记只落 UI 偏好 `island.threadIds`（见 `islandPrefs.ts`），不动存储层：岛里新建的对话
 * 一律经 `adoptIslandThread` 登记，删除时 `forgetIslandThread` 移出。列表只认登记过且仍属于
 * 岛工作区的对话——项目里原有的对话不会混进来，换了岛工作目录后旧的也自动隐藏。
 *
 * 顺序：置顶在前，其余按最后修改时间倒序（与切换器里「置顶 + 时间分组」平铺后的顺序一致，
 * 删除当前对话后「切到下一条」也按这个顺序找）。
 */
import type { Thread } from "../../entities/chat/types";
import { groupThreadsByTime } from "../../components/Chat/threadTimeGroups";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  parseIslandThreadIds,
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_THREADS,
  serializeIslandThreadIds,
} from "./islandPrefs";

/** 置顶分组的稳定 id（时间分组 id 见 `THREAD_TIME_GROUP`）。 */
export const ISLAND_PINNED_SECTION_ID = "pinned";

export interface IslandThreadSection {
  id: string;
  label: string;
  threads: Thread[];
}

type PrefValues = Record<string, string | undefined>;

/** 当前岛对话 id（`island.threadId`）；未设置为 `null`。 */
export function currentIslandThreadId(values: PrefValues = useUiPreferences.getState().values) {
  return values[PREF_KEY_ISLAND_THREAD] || null;
}

/** 登记过的岛对话 id（含旧版单值偏好里的那条）。 */
export function readIslandThreadIds(values: PrefValues = useUiPreferences.getState().values) {
  return parseIslandThreadIds(values[PREF_KEY_ISLAND_THREADS], currentIslandThreadId(values));
}

function writeIslandThreadIds(ids: readonly string[]): void {
  const next = serializeIslandThreadIds(ids);
  const store = useUiPreferences.getState();
  if (store.values[PREF_KEY_ISLAND_THREADS] !== next) store.set(PREF_KEY_ISLAND_THREADS, next);
}

/** 把一条对话设为当前岛对话并登记进岛列表；返回该 id，便于调用方直接 `return`。 */
export function adoptIslandThread(id: string): string {
  const ids = readIslandThreadIds();
  writeIslandThreadIds(ids.includes(id) ? ids : [id, ...ids]);
  const store = useUiPreferences.getState();
  if (store.values[PREF_KEY_ISLAND_THREAD] !== id) store.set(PREF_KEY_ISLAND_THREAD, id);
  return id;
}

/** 从岛列表移出（对话已删除）。 */
export function forgetIslandThread(id: string): void {
  const ids = readIslandThreadIds();
  if (!ids.includes(id)) return;
  writeIslandThreadIds(ids.filter((known) => known !== id));
  if (currentIslandThreadId() === id) useUiPreferences.getState().set(PREF_KEY_ISLAND_THREAD, "");
}

function byPinnedThenRecent(a: Thread, b: Thread): number {
  const pinned = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
  return pinned !== 0 ? pinned : b.updatedAt - a.updatedAt;
}

/** 岛列表：登记过、仍存在且属于岛工作区的对话，置顶在前、其余按时间倒序。 */
export function selectIslandThreads(
  threads: readonly Thread[],
  ids: readonly string[],
  workspaceUuid: string | null,
): Thread[] {
  if (!workspaceUuid || ids.length === 0) return [];
  const known = new Set(ids);
  return threads
    .filter((thread) => known.has(thread.id) && (thread.workspaceUuid ?? null) === workspaceUuid)
    .sort(byPinnedThenRecent);
}

/** 切换器分组：置顶一组在最前，其余按时间分组（最近 / 2 小时 / …）。 */
export function buildIslandThreadSections(
  threads: readonly Thread[],
  now: number,
  pinnedLabel: string,
): IslandThreadSection[] {
  const pinned = threads.filter((thread) => thread.isPinned);
  const rest = threads.filter((thread) => !thread.isPinned);
  const sections: IslandThreadSection[] = pinned.length
    ? [{ id: ISLAND_PINNED_SECTION_ID, label: pinnedLabel, threads: pinned }]
    : [];
  return [...sections, ...groupThreadsByTime(rest, now)];
}

interface EmptyCheckState {
  threads: readonly Thread[];
  segmentsByThread: Record<string, readonly unknown[] | undefined>;
  streamingByThread: Record<string, unknown>;
}

/** 空对话：存在、没在回复、没有任何消息（已载入的段为空且宿主记的消息数为 0）。 */
export function isIslandThreadEmpty(state: EmptyCheckState, id: string): boolean {
  if (state.streamingByThread[id]) return false;
  const thread = state.threads.find((t) => t.id === id);
  if (!thread || (thread.msgCount ?? 0) > 0) return false;
  return (state.segmentsByThread[id]?.length ?? 0) === 0;
}
