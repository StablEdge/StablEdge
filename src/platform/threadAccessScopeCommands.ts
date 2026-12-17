/**
 * 对话级文件访问范围（docs/events.md §2.61）命令的 args / result 契约。
 *
 * 与 `threadSafetyCommands.ts` 同样从 `commands.ts` 拆出控制体积；它和安全档是同一个按钮下的两块
 * 面板，契约经 `ThreadSafetyCommandContracts extends` 并入 `CommandContracts`，命令名常量仍登记在
 * `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ThreadAccessScopeCommandContracts {
  thread_access_scope_set: {
    args: {
      threadId: P<"threadAccessScopeSet">[0];
      scope: P<"threadAccessScopeSet">[1];
      scopeToken: P<"threadAccessScopeSet">[2];
    };
    result: R<"threadAccessScopeSet">;
  };
  thread_access_scope_snapshot: {
    args: { scopeToken: P<"threadAccessScopeSnapshot">[0] };
    result: R<"threadAccessScopeSnapshot">;
  };
  thread_access_scope_inherit: {
    args: {
      sourceId: P<"threadAccessScopeInherit">[0];
      targetId: P<"threadAccessScopeInherit">[1];
      scopeToken: P<"threadAccessScopeInherit">[2];
    };
    result: R<"threadAccessScopeInherit">;
  };
}
