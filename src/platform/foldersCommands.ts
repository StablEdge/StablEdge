/**
 * 侧栏分组（folders 域，0.4.7 起存 user.db，读写在宿主 `folders_core`）的命令名表、args / result
 * 契约与强类型调用入口。
 *
 * 与别的 `*Commands.ts` 不同，这里**连命令名也不登记在 `commands.ts` 的 `CMD` 字典**：
 * `commands.ts` 的行数基线只降不升，新领域的命令名表 `<X>_CMD` 放在自己的文件里，
 * `check:structure` 的 command-policy 规则把 `src/platform/*Commands.ts` 里
 * `export const <X>_CMD = { … } as const` 的表和 `CMD` 合起来校验（每条命令恰好一次）。
 * 调用走本文件的 [`invokeFoldersCmd`]，返回类型和参数形状同样完全由命令名决定。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";
import { invokeCommand } from "./invoke";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/** 宿主命令名（与 `commands/folders.rs` 的函数名、`command_registry/storage.rs` 的登记一致）。 */
export const FOLDERS_CMD = {
  LIST: "folders_list",
  CREATE: "folders_create",
  UPDATE: "folders_update",
  DELETE: "folders_delete",
  REORDER: "folders_reorder",
  MOVE_THREAD: "folders_move_thread",
  IMPORT: "folders_import",
} as const;

export interface FolderCommandContracts {
  [FOLDERS_CMD.LIST]: {
    args: { workspaceId: P<"foldersList">[0] };
    result: R<"foldersList">;
  };
  [FOLDERS_CMD.CREATE]: {
    args: {
      workspaceId: P<"foldersCreate">[0];
      name: P<"foldersCreate">[1];
      icon: P<"foldersCreate">[2];
      color: P<"foldersCreate">[3];
      scopeToken: P<"foldersCreate">[4];
    };
    result: R<"foldersCreate">;
  };
  [FOLDERS_CMD.UPDATE]: {
    args: {
      folderId: P<"foldersUpdate">[0];
      name: P<"foldersUpdate">[1];
      icon: P<"foldersUpdate">[2];
      color: P<"foldersUpdate">[3];
      pinned: P<"foldersUpdate">[4];
      scopeToken: P<"foldersUpdate">[5];
    };
    result: R<"foldersUpdate">;
  };
  [FOLDERS_CMD.DELETE]: {
    args: {
      folderId: P<"foldersDelete">[0];
      scopeToken: P<"foldersDelete">[1];
    };
    result: R<"foldersDelete">;
  };
  [FOLDERS_CMD.REORDER]: {
    args: {
      workspaceId: P<"foldersReorder">[0];
      orderedIds: P<"foldersReorder">[1];
      scopeToken: P<"foldersReorder">[2];
    };
    result: R<"foldersReorder">;
  };
  [FOLDERS_CMD.MOVE_THREAD]: {
    args: {
      threadId: P<"foldersMoveThread">[0];
      folderId: P<"foldersMoveThread">[1];
      scopeToken: P<"foldersMoveThread">[2];
    };
    result: R<"foldersMoveThread">;
  };
  [FOLDERS_CMD.IMPORT]: {
    args: {
      entries: P<"foldersImport">[0];
      scopeToken: P<"foldersImport">[1];
    };
    result: R<"foldersImport">;
  };
}

/** 分组命令名（`FOLDERS_CMD` 的值）。 */
export type FoldersCommandName = keyof FolderCommandContracts;

/**
 * 分组命令的强类型调用（同 `invokeCmd`：漏传参数、字段名写错、返回类型手填错都在编译期报错）。
 * 运行期就是 `invokeCommand`，错误照样归一成 `CommandError`。
 */
export function invokeFoldersCmd<K extends FoldersCommandName>(
  cmd: K,
  args: FolderCommandContracts[K]["args"],
): Promise<FolderCommandContracts[K]["result"]> {
  return invokeCommand<FolderCommandContracts[K]["result"]>(cmd, args);
}
