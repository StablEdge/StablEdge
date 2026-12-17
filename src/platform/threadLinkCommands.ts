/**
 * 主从对话归属（左栏分组）的命令 args / result 契约。
 *
 * 与 `mcpCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ThreadLinkCommandContracts {
  thread_link_set: {
    args: {
      slaveThreadId: P<"threadLinkSet">[0];
      masterThreadId: P<"threadLinkSet">[1];
      scopeToken: P<"threadLinkSet">[2];
    };
    result: R<"threadLinkSet">;
  };
  thread_link_remove: {
    args: { slaveThreadId: P<"threadLinkRemove">[0]; scopeToken: P<"threadLinkRemove">[1] };
    result: R<"threadLinkRemove">;
  };
  thread_link_remove_all: {
    args: {
      masterThreadId: P<"threadLinkRemoveAll">[0];
      scopeToken: P<"threadLinkRemoveAll">[1];
    };
    result: R<"threadLinkRemoveAll">;
  };
  thread_link_promote: {
    args: { slaveThreadId: P<"threadLinkPromote">[0]; scopeToken: P<"threadLinkPromote">[1] };
    result: R<"threadLinkPromote">;
  };
  thread_link_reorder: {
    args: {
      masterThreadId: P<"threadLinkReorder">[0];
      slaveThreadIds: P<"threadLinkReorder">[1];
      scopeToken: P<"threadLinkReorder">[2];
    };
    result: R<"threadLinkReorder">;
  };
  thread_link_list: { result: R<"threadLinkList"> };
}
