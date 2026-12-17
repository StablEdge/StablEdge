/**
 * 测试专用：内存里的分组宿主，替身 `api/sidebarFolders`（只给 vitest 用，运行时不引用）。
 *
 * 只模拟镜像依赖的几条宿主规则：显示顺序置顶在前、再按 `position`；重排对不认识或重复的 id
 * 整批拒绝、没列出的接在末尾；删分组清掉指向它的归属；移入要求分组存在。名字裁剪、上限由
 * store 先做，这里不重复。用法（路径按测试文件位置改）：
 *
 *   vi.mock("../../../api/sidebarFolders", async () =>
 *     (await import("./sidebarFolderTestHost")).fakeFolderApi);
 *
 * 不得在运行时 import store（store 会 import 被替身的 api，形成循环）；要同步镜像时把 store
 * 传给 `seedFolders`。
 */
import type {
  FolderImportEntry,
  FolderPatch,
  FolderSnapshot,
  HostSidebarFolder,
} from "../../../api/sidebarFolders";
import {
  DEFAULT_SIDEBAR_FOLDER_COLOR,
  DEFAULT_SIDEBAR_FOLDER_ICON,
} from "./sidebarFolderAppearance";
import type { FolderMirror } from "./sidebarFolderMirror";

export const FAKE_HOST_DOWN = "fake folder host is down";
export const FAKE_HOST_REJECTED = "fake folder host rejected";
const FAKE_ID_PREFIX = "folder-fake-";

export const fakeFolderHost = {
  folders: [] as HostSidebarFolder[],
  /** 对话 → 分组。 */
  assignments: new Map<string, string>(),
  /** 每次调用记一条：`<函数名> <主要参数>`。 */
  calls: [] as string[],
  /** 为真时写入（建 / 改 / 删 / 排 / 移 / 导入）失败；读照常，便于看退回。 */
  failing: false,
  /** 为真时 `listFolders` 失败（模拟宿主整个不可用）。 */
  listFailing: false,
  imported: [] as FolderImportEntry[],
  nextId: 0,
};

export function resetFakeFolderHost(): void {
  fakeFolderHost.folders = [];
  fakeFolderHost.assignments = new Map();
  fakeFolderHost.calls = [];
  fakeFolderHost.failing = false;
  fakeFolderHost.listFailing = false;
  fakeFolderHost.imported = [];
  fakeFolderHost.nextId = 0;
}

function enter(call: string, failing = fakeFolderHost.failing): void {
  fakeFolderHost.calls.push(call);
  if (failing) throw new Error(FAKE_HOST_DOWN);
}

const reject = (): never => {
  throw new Error(FAKE_HOST_REJECTED);
};

const byId = (folderId: string) =>
  fakeFolderHost.folders.find((folder) => folder.id === folderId) ?? reject();

function displayOrder(workspaceId: string): HostSidebarFolder[] {
  return fakeFolderHost.folders
    .filter((folder) => folder.workspace_id === workspaceId)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.position - b.position);
}

function snapshotOf(workspaceId: string): FolderSnapshot {
  const folders = displayOrder(workspaceId);
  const ids = new Set(folders.map((folder) => folder.id));
  const assignments = [...fakeFolderHost.assignments]
    .filter(([, folderId]) => ids.has(folderId))
    .map(([thread_id, folder_id]) => ({ thread_id, folder_id }));
  return { workspace_id: workspaceId, folders: folders.map((f) => ({ ...f })), assignments };
}

function hostFolder(workspaceId: string, name: string, position: number): HostSidebarFolder {
  fakeFolderHost.nextId += 1;
  return {
    id: `${FAKE_ID_PREFIX}${fakeFolderHost.nextId}`,
    workspace_id: workspaceId,
    name,
    icon: DEFAULT_SIDEBAR_FOLDER_ICON,
    color: DEFAULT_SIDEBAR_FOLDER_COLOR,
    pinned: false,
    position,
    created_at: 0,
    updated_at: 0,
  };
}

export const fakeFolderApi = {
  listFolders: async (workspaceId: string | null): Promise<FolderSnapshot[]> => {
    enter(`list ${workspaceId ?? "*"}`, fakeFolderHost.listFailing);
    if (workspaceId !== null) return [snapshotOf(workspaceId)];
    const workspaces = new Set(fakeFolderHost.folders.map((folder) => folder.workspace_id));
    return [...workspaces].map(snapshotOf);
  },
  createFolder: async (
    workspaceId: string,
    name: string,
    icon: string | null,
    color: string | null,
  ): Promise<HostSidebarFolder> => {
    enter(`create ${workspaceId} ${name}`);
    const folder = hostFolder(workspaceId, name, displayOrder(workspaceId).length);
    if (icon) folder.icon = icon;
    if (color) folder.color = color;
    fakeFolderHost.folders.push(folder);
    return { ...folder };
  },
  updateFolder: async (folderId: string, patch: FolderPatch): Promise<HostSidebarFolder> => {
    enter(`update ${folderId}`);
    const folder = byId(folderId);
    folder.name = patch.name ?? folder.name;
    folder.icon = patch.icon ?? folder.icon;
    folder.color = patch.color ?? folder.color;
    folder.pinned = patch.pinned ?? folder.pinned;
    return { ...folder };
  },
  deleteFolder: async (folderId: string): Promise<void> => {
    enter(`delete ${folderId}`);
    byId(folderId);
    fakeFolderHost.folders = fakeFolderHost.folders.filter((folder) => folder.id !== folderId);
    for (const [threadId, assigned] of fakeFolderHost.assignments) {
      if (assigned === folderId) fakeFolderHost.assignments.delete(threadId);
    }
  },
  reorderFolders: async (workspaceId: string, orderedIds: string[]): Promise<void> => {
    enter(`reorder ${workspaceId} ${orderedIds.join(",")}`);
    const current = fakeFolderHost.folders
      .filter((folder) => folder.workspace_id === workspaceId)
      .sort((a, b) => a.position - b.position);
    const known = new Set(current.map((folder) => folder.id));
    if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !known.has(id))) {
      reject();
    }
    const rest = current.filter((folder) => !orderedIds.includes(folder.id)).map((f) => f.id);
    [...orderedIds, ...rest].forEach((id, index) => {
      byId(id).position = index;
    });
  },
  moveThreadToFolder: async (threadId: string, folderId: string | null): Promise<void> => {
    enter(`move ${threadId} ${folderId ?? "-"}`);
    if (folderId === null) {
      fakeFolderHost.assignments.delete(threadId);
      return;
    }
    byId(folderId);
    fakeFolderHost.assignments.set(threadId, folderId);
  },
  importFolders: async (entries: FolderImportEntry[]): Promise<number> => {
    enter(`import ${entries.length}`);
    fakeFolderHost.imported.push(...entries);
    return entries.length;
  },
};

interface MirrorStore {
  setState: (partial: FolderMirror & { loaded: boolean }) => void;
}

/**
 * 让宿主与镜像同时有这些分组（顺序即 `position`）。给了 `store` 就把镜像设成已拉过，组件测试里
 * `ensureLoaded` 不再去拉。
 */
export function seedFolders(mirror: FolderMirror, store?: MirrorStore): void {
  resetFakeFolderHost();
  for (const [workspaceId, folders] of Object.entries(mirror.foldersByWorkspace)) {
    folders.forEach((folder, position) => {
      fakeFolderHost.folders.push({ ...hostFolder(workspaceId, folder.name, position), ...folder });
    });
  }
  for (const [threadId, folderId] of Object.entries(mirror.folderIdByThread)) {
    fakeFolderHost.assignments.set(threadId, folderId);
  }
  store?.setState({ ...mirror, loaded: true });
}
