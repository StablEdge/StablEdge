/**
 * 媒体查看器宿主命令（另存副本、写 PNG）的 args / result 契约。
 *
 * 与 `subagentBranchCommands.ts` 同样从 `commands.ts` 拆出，经 `interface
 * CommandContracts extends` 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface MediaCommandContracts {
  /** 把本地媒体文件复制到用户选的路径；不覆盖源文件，返回写入路径。 */
  media_save_copy: {
    args: {
      srcPath: P<"mediaSaveCopy">[0];
      destPath: P<"mediaSaveCopy">[1];
      scopeToken: P<"mediaSaveCopy">[2];
    };
    result: R<"mediaSaveCopy">;
  };
  /**
   * 把 PNG / JPEG（base64，字段名沿用 `base64Png`）写到 `destPath`，或写进 `threadId` 对话的附件目录；
   * 两者都不给、只给 `srcPath` 时写到原图同目录（重名加序号，转为 PNG / JPG 用）。返回最终路径。
   */
  media_write_image: {
    args: {
      base64Png: P<"mediaWriteImage">[0];
      srcPath: P<"mediaWriteImage">[1];
      destPath: P<"mediaWriteImage">[2];
      threadId: P<"mediaWriteImage">[3];
      fileName: P<"mediaWriteImage">[4];
      scopeToken: P<"mediaWriteImage">[5];
    };
    result: R<"mediaWriteImage">;
  };
}
