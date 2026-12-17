/**
 * 侧栏分组宿主命令（0.4.7 起分组存 user.db，读写在宿主 `folders_core`，终端桥、手机随行调的是
 * 同一套）。前端只调这些命令，并按事件 `folders_changed` 重读镜像（`sidebarFolderStore`）。
 * 写命令带当前账号的作用域令牌。命令名与契约在 `platform/foldersCommands.ts`。
 */
import type {
  FolderImportEntry,
  FolderSnapshot,
  SidebarFolder as HostSidebarFolder,
} from "../generated/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { FOLDERS_CMD, invokeFoldersCmd } from "../platform/foldersCommands";

export type { FolderImportEntry, FolderSnapshot, HostSidebarFolder };

/** 分组快照：给了项目只回这一个（没有分组时 `folders` 为空），`null` 回所有有分组的项目。 */
export const listFolders = (workspaceId: string | null): Promise<FolderSnapshot[]> =>
  invokeFoldersCmd(FOLDERS_CMD.LIST, { workspaceId });

export const createFolder = (
  workspaceId: string,
  name: string,
  icon: string | null,
  color: string | null,
): Promise<HostSidebarFolder> =>
  invokeFoldersCmd(FOLDERS_CMD.CREATE, {
    workspaceId,
    name,
    icon,
    color,
    scopeToken: requireAccountScopeToken(),
  });

/** 只改给了的字段（`null` = 不改）。 */
export interface FolderPatch {
  name?: string | null;
  icon?: string | null;
  color?: string | null;
  pinned?: boolean | null;
}

export const updateFolder = (folderId: string, patch: FolderPatch): Promise<HostSidebarFolder> =>
  invokeFoldersCmd(FOLDERS_CMD.UPDATE, {
    folderId,
    name: patch.name ?? null,
    icon: patch.icon ?? null,
    color: patch.color ?? null,
    pinned: patch.pinned ?? null,
    scopeToken: requireAccountScopeToken(),
  });

export const deleteFolder = (folderId: string): Promise<void> =>
  invokeFoldersCmd(FOLDERS_CMD.DELETE, { folderId, scopeToken: requireAccountScopeToken() });

export const reorderFolders = (workspaceId: string, orderedIds: string[]): Promise<void> =>
  invokeFoldersCmd(FOLDERS_CMD.REORDER, {
    workspaceId,
    orderedIds,
    scopeToken: requireAccountScopeToken(),
  });

/** 把对话移进分组；`folderId` 为 `null` 是移出。 */
export const moveThreadToFolder = (threadId: string, folderId: string | null): Promise<void> =>
  invokeFoldersCmd(FOLDERS_CMD.MOVE_THREAD, {
    threadId,
    folderId,
    scopeToken: requireAccountScopeToken(),
  });

/** 旧 localStorage 分组的一次性导入；返回新写入的分组数（已导入过为 0）。 */
export const importFolders = async (entries: FolderImportEntry[]): Promise<number> =>
  (
    await invokeFoldersCmd(FOLDERS_CMD.IMPORT, {
      entries,
      scopeToken: requireAccountScopeToken(),
    })
  ).imported;
