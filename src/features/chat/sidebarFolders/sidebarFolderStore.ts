/**
 * 项目抽屉内的「子级抽屉」（侧栏分组）的**镜像**：0.4.7 起分组存 user.db，宿主 `folders_core`
 * 是唯一来源，终端桥、手机随行写的是同一份。
 *
 * - 首次 `ensureLoaded()`：先把旧 localStorage 分组导入一次（`folderImport`），再
 *   `folders_list(null)` 拿全量；之后按事件 `folders_changed{workspace_id}` 重读那个项目。
 * - 写入先乐观改镜像再调宿主；宿主失败给一条轻提示，并按宿主重读这个项目退回。
 * - 不持久化：换账号由 `resetUserStores` 调 `reset()` 清空，新账号下次 `ensureLoaded` 重拉。
 * - 归属指向已删除的对话、或对话已移到别的项目时，宿主快照里不会带上（宿主在写入时顺手清），
 *   渲染层另外按「分组必须在对话当前项目里」兜底。
 */
import { create } from "zustand";
import * as api from "../../../api/sidebarFolders";
import { i18n } from "../../../i18n";
import { listenFoldersChanged } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { showUndoToast } from "../../../shared/ui/undoToastStore";
import { SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID, SIDEBAR_FOLDER_LOAD_RETRY_MS } from "./constants";
import { importLegacyFolders } from "./folderImport";
import {
  isFolderColorKey,
  isFolderIconKey,
  type SidebarFolderColorKey,
  type SidebarFolderIconKey,
} from "./sidebarFolderAppearance";
import {
  mirrorFolder,
  mirrorOfAll,
  rankSorted,
  snapshotFor,
  withFolderPatch,
  withoutFolders,
  withoutKey,
  withWorkspaceSnapshot,
  type FolderFieldsPatch,
  type FolderMirror,
  type SidebarFolder,
} from "./sidebarFolderMirror";

/** 分组的形状定义在镜像里（避免 store ↔ mirror 互相引用），这里照旧导出给调用方。 */
export type { SidebarFolder };

/** 与输入框标题长度习惯保持一致，避免侧栏行被撑开（宿主同值：`MAX_FOLDER_NAME_CHARS`）。 */
export const SIDEBAR_FOLDER_NAME_MAX_LENGTH = 40;
/** 每个项目最多这么多个子抽屉；再多右键菜单和列表都难用（宿主同值，超了宿主也拒绝）。 */
export const MAX_SIDEBAR_FOLDERS_PER_WORKSPACE = 30;

type FolderAppearance = { icon?: SidebarFolderIconKey; color?: SidebarFolderColorKey };

interface SidebarFolderState extends FolderMirror {
  /** 拿到过一次宿主全量。 */
  loaded: boolean;
  /** 拉一次全量（已拉过直接返回；失败后 `SIDEBAR_FOLDER_LOAD_RETRY_MS` 内不重拉）。不抛错。 */
  ensureLoaded: () => Promise<void>;
  /** 按宿主重读：给了项目只换这个项目，不给换全量。不抛错。 */
  reload: (workspaceUuid?: string) => Promise<void>;
  /** 新建子抽屉；名称为空、达到上限或宿主失败时得到 `null`。 */
  createFolder: (
    workspaceUuid: string,
    name: string,
    appearance?: FolderAppearance,
  ) => Promise<string | null>;
  /** 改名称 / 图标 / 颜色；非法值忽略，名称改成空忽略。 */
  updateFolder: (
    workspaceUuid: string,
    folderId: string,
    patch: { name?: string } & FolderAppearance,
  ) => Promise<void>;
  renameFolder: (workspaceUuid: string, folderId: string, name: string) => Promise<void>;
  togglePinFolder: (workspaceUuid: string, folderId: string) => Promise<void>;
  /** 按给定 id 顺序重排本项目分组；未列出的接在末尾，不认识的 id 忽略。 */
  reorderFolders: (workspaceUuid: string, folderIds: readonly string[]) => Promise<void>;
  /** 删除子抽屉：只删定义并清掉归属，会话回到项目根层。 */
  deleteFolder: (workspaceUuid: string, folderId: string) => Promise<void>;
  /** 把会话移入子抽屉；`folderId` 为 `null` 表示移出。 */
  moveThread: (workspaceUuid: string, threadId: string, folderId: string | null) => Promise<void>;
  /** 删除项目后清掉镜像里这个项目的分组与归属（库里的由宿主删项目时一并清）。 */
  forgetWorkspace: (workspaceUuid: string) => void;
  /** 换账号：清空镜像，作废进行中的拉取。 */
  reset: () => void;
}

const INITIAL: FolderMirror & { loaded: boolean } = {
  foldersByWorkspace: {},
  folderIdByThread: {},
  loaded: false,
};

let loading: Promise<void> | null = null;
let failedAt: number | null = null;
/** `reset()` 加一：之前发出的拉取回来后丢弃，不把上一账号的数据写进新账号的镜像。 */
let generation = 0;
/** 全量拉取期间到了事件：快照可能已旧，拉完再整份重读一次。 */
let changedWhileLoading = false;
let subscribed = false;

const folderName = (value: string): string =>
  value.trim().slice(0, SIDEBAR_FOLDER_NAME_MAX_LENGTH).trim();

const folderOf = (state: FolderMirror, workspaceUuid: string, folderId: string) =>
  (state.foldersByWorkspace[workspaceUuid] ?? []).find((folder) => folder.id === folderId);

function subscribeOnce(): void {
  if (subscribed) return;
  subscribed = true;
  listenFoldersChanged((event) => {
    const store = useSidebarFolderStore.getState();
    if (store.loaded) {
      // 宿主不为全局对话发空项目的事件；万一收到就整份重读。
      void store.reload(event.payload.workspace_id || undefined);
    } else if (loading) {
      changedWhileLoading = true;
    }
  }).catch((error: unknown) => {
    // 下次全量拉取时再订阅。
    subscribed = false;
    logger.warn("[sidebar-folders] subscribe folders_changed failed", error);
  });
}

/** 宿主写入失败：提示一次，并按宿主退回这个项目的乐观改动。 */
function hostFailed(workspaceUuid: string, error: unknown): void {
  logger.warn("[sidebar-folders] host write failed", error);
  showUndoToast({
    message: i18n.t("sidebar.folderHostUnavailable", { ns: "workspace" }),
    testId: SIDEBAR_FOLDER_HOST_FAILED_TOAST_ID,
  });
  void useSidebarFolderStore.getState().reload(workspaceUuid);
}

/** 先乐观改镜像，再写宿主；失败按 `hostFailed` 退回。 */
async function writeThrough(workspaceUuid: string, write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    hostFailed(workspaceUuid, error);
  }
}

export const useSidebarFolderStore = create<SidebarFolderState>()((set, get) => ({
  ...INITIAL,

  ensureLoaded: () => {
    if (get().loaded) return Promise.resolve();
    if (loading) return loading;
    if (failedAt !== null && Date.now() - failedAt < SIDEBAR_FOLDER_LOAD_RETRY_MS) {
      return Promise.resolve();
    }
    subscribeOnce();
    const gen = generation;
    changedWhileLoading = false;
    loading = importLegacyFolders()
      .then(() => api.listFolders(null))
      .then((snapshots) => {
        if (gen !== generation) return;
        failedAt = null;
        set({ ...mirrorOfAll(snapshots), loaded: true });
        if (changedWhileLoading) void get().reload();
      })
      .catch((error: unknown) => {
        if (gen === generation) failedAt = Date.now();
        logger.warn("[sidebar-folders] list failed", error);
      })
      .finally(() => {
        if (gen === generation) loading = null;
      });
    return loading;
  },

  reload: async (workspaceUuid) => {
    const gen = generation;
    try {
      const snapshots = await api.listFolders(workspaceUuid ?? null);
      if (gen !== generation) return;
      if (workspaceUuid === undefined) {
        set({ ...mirrorOfAll(snapshots), loaded: true });
      } else {
        set((state) => withWorkspaceSnapshot(state, snapshotFor(snapshots, workspaceUuid)));
      }
    } catch (error) {
      logger.warn("[sidebar-folders] reload failed", error);
    }
  },

  createFolder: async (workspaceUuid, name, appearance) => {
    const folders = get().foldersByWorkspace[workspaceUuid] ?? [];
    const trimmed = folderName(name);
    if (!workspaceUuid || !trimmed || folders.length >= MAX_SIDEBAR_FOLDERS_PER_WORKSPACE) {
      return null;
    }
    const icon = appearance?.icon && isFolderIconKey(appearance.icon) ? appearance.icon : null;
    const color = appearance?.color && isFolderColorKey(appearance.color) ? appearance.color : null;
    try {
      const created = mirrorFolder(await api.createFolder(workspaceUuid, trimmed, icon, color));
      set((state) => {
        const current = state.foldersByWorkspace[workspaceUuid] ?? [];
        // 事件重读可能比命令返回先到，已经有了就不再追加。
        if (current.some((folder) => folder.id === created.id)) return state;
        const next = [...current, created];
        return { foldersByWorkspace: { ...state.foldersByWorkspace, [workspaceUuid]: next } };
      });
      return created.id;
    } catch (error) {
      hostFailed(workspaceUuid, error);
      return null;
    }
  },

  updateFolder: async (workspaceUuid, folderId, patch) => {
    if (!folderOf(get(), workspaceUuid, folderId)) return;
    const name = patch.name === undefined ? undefined : folderName(patch.name);
    if (patch.name !== undefined && !name) return;
    const fields: FolderFieldsPatch = {
      name,
      icon: patch.icon && isFolderIconKey(patch.icon) ? patch.icon : undefined,
      color: patch.color && isFolderColorKey(patch.color) ? patch.color : undefined,
    };
    if (!fields.name && !fields.icon && !fields.color) return;
    set((state) => withFolderPatch(state, workspaceUuid, folderId, fields));
    await writeThrough(workspaceUuid, () => api.updateFolder(folderId, fields));
  },

  renameFolder: (workspaceUuid, folderId, name) =>
    get().updateFolder(workspaceUuid, folderId, { name }),

  togglePinFolder: async (workspaceUuid, folderId) => {
    const folder = folderOf(get(), workspaceUuid, folderId);
    if (!folder) return;
    const pinned = !folder.pinned;
    set((state) => withFolderPatch(state, workspaceUuid, folderId, { pinned }));
    await writeThrough(workspaceUuid, () => api.updateFolder(folderId, { pinned }));
  },

  reorderFolders: async (workspaceUuid, folderIds) => {
    const folders = get().foldersByWorkspace[workspaceUuid];
    if (!folders || folders.length < 2) return;
    const known = new Set(folders.map((folder) => folder.id));
    // 宿主对不认识或重复的 id 整批拒绝：这里先滤掉，只发本项目认识的。
    const ordered = [...new Set(folderIds)].filter((id) => known.has(id));
    const next = rankSorted(folders, ordered);
    if (next.every((folder, index) => folder === folders[index])) return;
    set((state) => ({
      foldersByWorkspace: { ...state.foldersByWorkspace, [workspaceUuid]: next },
    }));
    await writeThrough(workspaceUuid, () => api.reorderFolders(workspaceUuid, ordered));
  },

  deleteFolder: async (workspaceUuid, folderId) => {
    if (!folderOf(get(), workspaceUuid, folderId)) return;
    set((state) => withoutFolders(state, workspaceUuid, new Set([folderId])));
    await writeThrough(workspaceUuid, () => api.deleteFolder(folderId));
  },

  moveThread: async (workspaceUuid, threadId, folderId) => {
    if (!threadId) return;
    if (folderId !== null && !folderOf(get(), workspaceUuid, folderId)) return;
    if ((get().folderIdByThread[threadId] ?? null) === folderId) return;
    set((state) => ({
      folderIdByThread:
        folderId === null
          ? withoutKey(state.folderIdByThread, threadId)
          : { ...state.folderIdByThread, [threadId]: folderId },
    }));
    await writeThrough(workspaceUuid, () => api.moveThreadToFolder(threadId, folderId));
  },

  forgetWorkspace: (workspaceUuid) => {
    if (!get().foldersByWorkspace[workspaceUuid]) return;
    set((state) => withoutFolders(state, workspaceUuid));
  },

  reset: () => {
    generation += 1;
    loading = null;
    failedAt = null;
    changedWhileLoading = false;
    set({ ...INITIAL });
  },
}));
