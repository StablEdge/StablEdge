import type { Thread } from "../entities/chat/types";
import { isMainWindow } from "../platform/windowIdentity";
import { scopedPersistStorage } from "../platform/scopedStorage";
import { STORAGE_KEY } from "../platform/storage";
import { CHAT_GROUPS_MAX } from "./chatActions/chatGroupActions";
import type { ChatGroup, ChatState } from "./chatState";

/** v2 起附带胶囊（主从对话）展开 / 记录的从对话标签；v1 读入时迁移为空记录。 */
const SNAPSHOT_VERSION = 2;
const SNAPSHOT_VERSION_V1 = 1;

/** `pinnedTabIds`：前置标签，没有前置时省略（旧快照里也没有这一段）。 */
export type ConversationTabsSnapshot = Pick<
  ChatState,
  "chatGroups" | "focusedChatGroupId" | "openTabIds" | "activeThreadId"
> & { pinnedTabIds?: string[] };
export type ConversationTabsState = ConversationTabsSnapshot & Pick<ChatState, "_loaded">;

/** 按主对话 id 记录的胶囊状态：是否展开、关闭胶囊时开着的从对话标签。 */
export interface CapsuleRecord {
  expanded?: boolean;
  openSlaves?: string[];
}
export type CapsuleRecords = Record<string, CapsuleRecord>;

/**
 * 快照里的附加段由功能模块注册（store 不反向依赖 features）：读出时交给 hydrate，
 * 写入时由 capture 取当前值。
 */
export interface TabsSnapshotExtras {
  capture: () => CapsuleRecords;
  hydrate: (capsules: CapsuleRecords) => void;
}

let snapshotExtras: TabsSnapshotExtras | null = null;
/** 注册前读到的附加段先暂存，注册时补交；未注册时写入也原样带回，不丢记录。 */
let pendingCapsules: CapsuleRecords = {};

export function registerTabsSnapshotExtras(extras: TabsSnapshotExtras | null): void {
  snapshotExtras = extras;
  extras?.hydrate(pendingCapsules);
}

function hydrateCapsules(capsules: CapsuleRecords): void {
  pendingCapsules = capsules;
  snapshotExtras?.hydrate(capsules);
}

/** 分栏布局树（v2 可选段）：结构由注册方解析校验，这里只原样存取。 */
export interface TabsLayoutExtras {
  capture: () => unknown;
  hydrate: (layout: unknown) => void;
}

let layoutExtras: TabsLayoutExtras | null = null;
let pendingLayout: unknown = null;

export function registerTabsLayoutExtras(extras: TabsLayoutExtras | null): void {
  layoutExtras = extras;
  extras?.hydrate(pendingLayout);
}

function hydrateLayout(layout: unknown): void {
  pendingLayout = layout ?? null;
  layoutExtras?.hydrate(pendingLayout);
}

interface StoredSnapshot {
  version: number;
  groups: ChatGroup[];
  focusedGroupId: string;
  capsules?: CapsuleRecords;
  /** v2 可选段：前置标签的对话 id。 */
  pinnedTabIds?: string[];
  /** v2 可选段：分栏布局树（没有上下分栏时省略）。 */
  layout?: unknown;
}

function parsePinned(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && !!id))];
}

function withPinned<T extends object>(target: T, pinnedTabIds: string[]): T {
  return pinnedTabIds.length > 0 ? { ...target, pinnedTabIds } : target;
}

function parseCapsules(value: unknown): CapsuleRecords {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: CapsuleRecords = {};
  for (const [masterId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!masterId || !raw || typeof raw !== "object") continue;
    const candidate = raw as { expanded?: unknown; openSlaves?: unknown };
    const record: CapsuleRecord = {};
    if (typeof candidate.expanded === "boolean") record.expanded = candidate.expanded;
    if (Array.isArray(candidate.openSlaves)) {
      record.openSlaves = candidate.openSlaves.filter(
        (id): id is string => typeof id === "string" && !!id,
      );
    }
    out[masterId] = record;
  }
  return out;
}

/** 把任一受支持版本的快照升到当前版本；不受支持返回 null。 */
export function migrateStoredSnapshot(
  candidate: Partial<StoredSnapshot>,
): (Partial<StoredSnapshot> & { capsules: CapsuleRecords }) | null {
  if (candidate.version === SNAPSHOT_VERSION_V1) {
    return { ...candidate, version: SNAPSHOT_VERSION, capsules: {} };
  }
  if (candidate.version === SNAPSHOT_VERSION) {
    return { ...candidate, capsules: parseCapsules(candidate.capsules) };
  }
  return null;
}

function parseGroup(value: unknown): ChatGroup | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { id?: unknown; tabIds?: unknown; activeId?: unknown };
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  if (!Array.isArray(candidate.tabIds)) return null;
  const tabIds = candidate.tabIds.filter((id): id is string => typeof id === "string" && !!id);
  if (tabIds.length !== candidate.tabIds.length) return null;
  if (candidate.activeId !== null && typeof candidate.activeId !== "string") return null;
  return { id: candidate.id, tabIds, activeId: candidate.activeId };
}

function withFocusedGroup(
  groups: ChatGroup[],
  focusedGroupId: string,
): ConversationTabsSnapshot | null {
  const focused = groups.find((group) => group.id === focusedGroupId) ?? groups[0];
  if (!focused) return null;
  return {
    chatGroups: groups,
    focusedChatGroupId: focused.id,
    openTabIds: [...focused.tabIds],
    activeThreadId: focused.activeId,
  };
}

function parseSnapshot(
  raw: string,
): { snapshot: ConversationTabsSnapshot; capsules: CapsuleRecords; layout: unknown } | null {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") return null;
  const candidate = migrateStoredSnapshot(parsed as Partial<StoredSnapshot>);
  if (!candidate || !Array.isArray(candidate.groups)) return null;
  if (candidate.groups.length === 0 || candidate.groups.length > CHAT_GROUPS_MAX) return null;
  if (typeof candidate.focusedGroupId !== "string" || !candidate.focusedGroupId) return null;
  const groups: ChatGroup[] = [];
  const groupIds = new Set<string>();
  for (const value of candidate.groups) {
    const group = parseGroup(value);
    if (!group || groupIds.has(group.id)) return null;
    groupIds.add(group.id);
    groups.push(group);
  }
  if (!groupIds.has(candidate.focusedGroupId)) return null;
  const snapshot = withFocusedGroup(groups, candidate.focusedGroupId);
  if (!snapshot) return null;
  return {
    snapshot: withPinned(snapshot, parsePinned(candidate.pinnedTabIds)),
    capsules: candidate.capsules,
    layout: candidate.layout ?? null,
  };
}

export function captureConversationTabs(state: ConversationTabsState): ConversationTabsSnapshot {
  const snapshot: ConversationTabsSnapshot = {
    chatGroups: state.chatGroups.map((group) =>
      group.id === state.focusedChatGroupId
        ? { ...group, tabIds: [...state.openTabIds], activeId: state.activeThreadId }
        : { ...group, tabIds: [...group.tabIds] },
    ),
    focusedChatGroupId: state.focusedChatGroupId,
    openTabIds: [...state.openTabIds],
    activeThreadId: state.activeThreadId,
  };
  return withPinned(snapshot, [...(state.pinnedTabIds ?? [])]);
}

/** 仅主窗口恢复标签；运行期新开的窗口按 `window_boot_thread` 打开对话或停在空状态。 */
export async function readConversationTabs(): Promise<ConversationTabsSnapshot | null> {
  if (!isMainWindow()) return null;
  try {
    const raw = await scopedPersistStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1);
    const parsed = raw ? parseSnapshot(raw) : null;
    hydrateCapsules(parsed?.capsules ?? {});
    hydrateLayout(parsed?.layout);
    return parsed?.snapshot ?? null;
  } catch {
    return null;
  }
}

/** 未读当前账号快照前禁止写入，避免启动空状态覆盖真正的标签布局。 */
export function writeConversationTabs(state: ConversationTabsState): void {
  if (!state._loaded || !isMainWindow()) return;
  const key = STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1;
  if (!scopedPersistStorage.isHydrated(key)) return;
  const snapshot = captureConversationTabs(state);
  const layout = layoutExtras ? layoutExtras.capture() : pendingLayout;
  const stored: StoredSnapshot = {
    version: SNAPSHOT_VERSION,
    groups: snapshot.chatGroups,
    focusedGroupId: snapshot.focusedChatGroupId,
    capsules: snapshotExtras?.capture() ?? pendingCapsules,
    ...(snapshot.pinnedTabIds ? { pinnedTabIds: snapshot.pinnedTabIds } : {}),
    ...(layout ? { layout } : {}),
  };
  try {
    scopedPersistStorage.setItem(key, JSON.stringify(stored));
  } catch {
    // 存储不可用只影响下次启动恢复，不打断当前标签操作。
  }
}

/** 过滤已删除、重复或已在其它窗口打开的对话，再恢复分栏、顺序和选中项。 */
export function restoreConversationTabs(
  snapshot: ConversationTabsSnapshot | null,
  threads: readonly Thread[],
  isOpenElsewhere: (threadId: string) => boolean,
): ConversationTabsSnapshot | null {
  if (!snapshot) return null;
  const available = new Set(
    threads.filter((thread) => !isOpenElsewhere(thread.id)).map((thread) => thread.id),
  );
  const hadTabs = snapshot.chatGroups.some((group) => group.tabIds.length > 0);
  const seen = new Set<string>();
  const mapped = snapshot.chatGroups.map((group) => {
    const tabIds = group.tabIds.filter((id) => {
      if (!available.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return { ...group, tabIds };
  });
  const groups = (hadTabs ? mapped.filter((group) => group.tabIds.length > 0) : mapped).map(
    (group) => ({
      ...group,
      activeId:
        group.activeId && group.tabIds.includes(group.activeId)
          ? group.activeId
          : (group.tabIds[0] ?? null),
    }),
  );
  const restored = withFocusedGroup(groups, snapshot.focusedChatGroupId);
  if (!restored) return null;
  const open = new Set(groups.flatMap((group) => group.tabIds));
  return withPinned(
    restored,
    (snapshot.pinnedTabIds ?? []).filter((id) => open.has(id)),
  );
}
