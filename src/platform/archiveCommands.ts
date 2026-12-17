/**
 * 项目与对话归档（0.4.7）的宿主命令 args / result 契约。
 *
 * 与 `pluginChatChipCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典（`WORKSPACE_SET_ARCHIVED` / `THREAD_SET_ARCHIVED` /
 * `THREAD_PURGE`）。语义见 `docs/data-lifecycle.md`「归档」一节与 `docs/error-codes.md` §62。
 * 删除确认框的子代理对话计数（`THREAD_SUBAGENT_CHILD_COUNT`，Q-286-6）也登记在这里。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ArchiveCommandContracts {
  /** 归档 / 恢复项目；名下有对话在运行时拒绝归档（`ARCHIVE_THREAD_RUNNING`），不写对话的 `archived_at`。 */
  workspace_set_archived: {
    args: {
      uuid: P<"workspaceSetArchived">[0];
      archived: P<"workspaceSetArchived">[1];
      scopeToken: P<"workspaceSetArchived">[2];
    };
    result: R<"workspaceSetArchived">;
  };
  /** 批量归档 / 恢复对话；任意一条在运行就整批拒绝归档。返回 `ThreadArchiveResult`。 */
  thread_set_archived: {
    args: {
      threadIds: P<"threadSetArchived">[0];
      archived: P<"threadSetArchived">[1];
      scopeToken: P<"threadSetArchived">[2];
    };
    result: R<"threadSetArchived">;
  };
  /** 彻底删除一条已归档对话（未归档报 `THREAD_NOT_ARCHIVED`）；清理范围同 `thread_delete`。 */
  thread_purge: {
    args: {
      id: P<"threadPurge">[0];
      scopeToken: P<"threadPurge">[1];
    };
    result: R<"threadPurge">;
  };
  /** 删掉这条对话会连带删除的子代理对话数（`thread_delete` / `thread_purge` 才连带）；只读。 */
  thread_subagent_child_count: {
    args: { id: P<"threadSubagentChildCount">[0] };
    result: R<"threadSubagentChildCount">;
  };
}
