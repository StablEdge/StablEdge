/**
 * 项目文件监听（`fs_watch_*`，0.4.5 任务 34-4）的命令 args / result 契约。
 *
 * 与 `syncCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。本文件不得 import `commands.ts`。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface FsWatchCommandContracts {
  fs_watch_track_roots: {
    args: { roots: P<"fsWatchTrackRoots">[0] };
    result: R<"fsWatchTrackRoots">;
  };
}
