/**
 * 宿主分组快照 → 前端镜像形状（`sidebarFolderStore`）的纯函数；不碰 store、不调宿主。
 *
 * 镜像形状沿用 0.4.7 前的本地 store：`foldersByWorkspace` 按宿主显示顺序（置顶在前、再按用户
 * 排序），`folderIdByThread` 是全局扁平的对话 → 分组表。
 */
import type { FolderSnapshot, HostSidebarFolder } from "../../../api/sidebarFolders";
import {
  DEFAULT_SIDEBAR_FOLDER_COLOR,
  DEFAULT_SIDEBAR_FOLDER_ICON,
  isFolderColorKey,
  isFolderIconKey,
  type SidebarFolderColorKey,
  type SidebarFolderIconKey,
} from "./sidebarFolderAppearance";

/** 一个分组（侧栏「子级抽屉」）；`sidebarFolderStore` 照原名再导出。 */
export interface SidebarFolder {
  id: string;
  name: string;
  icon: SidebarFolderIconKey;
  color: SidebarFolderColorKey;
  /** 置顶的分组排在项目抽屉最上面；同一档内按用户排序（可拖动调整）。 */
  pinned: boolean;
}

export interface FolderMirror {
  /** 项目 → 分组（宿主显示顺序）；没有分组的项目没有键。 */
  foldersByWorkspace: Record<string, SidebarFolder[]>;
  /** 对话 → 分组 id；没有记录即未分组。 */
  folderIdByThread: Record<string, string>;
}

export type FolderFieldsPatch = Partial<Omit<SidebarFolder, "id">>;

export const withoutKey = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _dropped, ...rest } = record;
  return rest;
};

/** 宿主的图标 / 颜色键前端不认识（宿主比前端新）时补默认，免得渲染出空图标。 */
export function mirrorFolder(folder: HostSidebarFolder): SidebarFolder {
  return {
    id: folder.id,
    name: folder.name || folder.id,
    icon: isFolderIconKey(folder.icon) ? folder.icon : DEFAULT_SIDEBAR_FOLDER_ICON,
    color: isFolderColorKey(folder.color) ? folder.color : DEFAULT_SIDEBAR_FOLDER_COLOR,
    pinned: folder.pinned,
  };
}

/** 全量快照（`folders_list(null)`）：整份替换。 */
export function mirrorOfAll(snapshots: readonly FolderSnapshot[]): FolderMirror {
  const foldersByWorkspace: Record<string, SidebarFolder[]> = {};
  const folderIdByThread: Record<string, string> = {};
  for (const snapshot of snapshots) {
    if (!snapshot.workspace_id) continue;
    if (snapshot.folders.length > 0) {
      foldersByWorkspace[snapshot.workspace_id] = snapshot.folders.map(mirrorFolder);
    }
    for (const assignment of snapshot.assignments) {
      folderIdByThread[assignment.thread_id] = assignment.folder_id;
    }
  }
  return { foldersByWorkspace, folderIdByThread };
}

/** 去掉指向这些分组的归属。 */
export function withoutAssignmentsTo(
  folderIdByThread: Record<string, string>,
  folderIds: ReadonlySet<string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(folderIdByThread).filter(([, folderId]) => !folderIds.has(folderId)),
  );
}

/** 单个项目的快照：只替换这个项目的分组与指向它们的归属，别的项目不动。 */
export function withWorkspaceSnapshot(state: FolderMirror, snapshot: FolderSnapshot): FolderMirror {
  const workspaceUuid = snapshot.workspace_id;
  const touched = new Set([
    ...(state.foldersByWorkspace[workspaceUuid] ?? []).map((folder) => folder.id),
    ...snapshot.folders.map((folder) => folder.id),
  ]);
  const folderIdByThread = withoutAssignmentsTo(state.folderIdByThread, touched);
  for (const assignment of snapshot.assignments) {
    folderIdByThread[assignment.thread_id] = assignment.folder_id;
  }
  const foldersByWorkspace =
    snapshot.folders.length > 0
      ? { ...state.foldersByWorkspace, [workspaceUuid]: snapshot.folders.map(mirrorFolder) }
      : withoutKey(state.foldersByWorkspace, workspaceUuid);
  return { foldersByWorkspace, folderIdByThread };
}

/** `folders_list(项目)` 的结果里取这个项目；宿主没回（没有分组）当空快照。 */
export function snapshotFor(snapshots: readonly FolderSnapshot[], workspaceUuid: string) {
  const empty: FolderSnapshot = { workspace_id: workspaceUuid, folders: [], assignments: [] };
  return snapshots.find((item) => item.workspace_id === workspaceUuid) ?? empty;
}

/** 去掉一个项目里的这些分组（`folderIds` 不给 = 整个项目）及指向它们的归属。 */
export function withoutFolders(
  state: FolderMirror,
  workspaceUuid: string,
  folderIds?: ReadonlySet<string>,
): FolderMirror {
  const folders = state.foldersByWorkspace[workspaceUuid] ?? [];
  const dropped = folderIds ?? new Set(folders.map((folder) => folder.id));
  const kept = folders.filter((folder) => !dropped.has(folder.id));
  return {
    foldersByWorkspace:
      kept.length > 0
        ? { ...state.foldersByWorkspace, [workspaceUuid]: kept }
        : withoutKey(state.foldersByWorkspace, workspaceUuid),
    folderIdByThread: withoutAssignmentsTo(state.folderIdByThread, dropped),
  };
}

/** 改一个分组的字段；`undefined` 的字段不动。 */
export function withFolderPatch(
  state: FolderMirror,
  workspaceUuid: string,
  folderId: string,
  patch: FolderFieldsPatch,
): Pick<FolderMirror, "foldersByWorkspace"> {
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as FolderFieldsPatch;
  const folders = state.foldersByWorkspace[workspaceUuid] ?? [];
  return {
    foldersByWorkspace: {
      ...state.foldersByWorkspace,
      [workspaceUuid]: folders.map((folder) =>
        folder.id === folderId ? { ...folder, ...defined } : folder,
      ),
    },
  };
}

/**
 * 按给定 id 顺序重排；稳定排序：未列出的分组（如刚在别的窗口新建的）保持原相对顺序接在末尾，
 * 不认识的 id 忽略。与宿主 `reorder` 的补齐规则一致。
 */
export function rankSorted(
  folders: readonly SidebarFolder[],
  folderIds: readonly string[],
): SidebarFolder[] {
  const rank = new Map(folderIds.map((id, index) => [id, index]));
  const rankOf = (id: string) => rank.get(id) ?? folderIds.length;
  return [...folders].sort((a, b) => rankOf(a.id) - rankOf(b.id));
}
