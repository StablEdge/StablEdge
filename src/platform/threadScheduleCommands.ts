/**
 * 对话定时（定时项列表 / 取消 / 删除 / 暂停、待投运行的认领与结算、运行记录）的命令 args / result 契约。
 *
 * 与 `uiFontCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ThreadScheduleCommandContracts {
  thread_schedule_list: {
    args: {
      threadId: P<"threadScheduleList">[0];
      includeInactive: P<"threadScheduleList">[1];
    };
    result: R<"threadScheduleList">;
  };
  thread_schedule_cancel: {
    args: { id: P<"threadScheduleCancel">[0]; scopeToken: P<"threadScheduleCancel">[1] };
    result: R<"threadScheduleCancel">;
  };
  thread_schedule_delete: {
    args: { id: P<"threadScheduleDelete">[0]; scopeToken: P<"threadScheduleDelete">[1] };
    result: R<"threadScheduleDelete">;
  };
  thread_schedule_set_paused: {
    args: {
      id: P<"threadScheduleSetPaused">[0];
      paused: P<"threadScheduleSetPaused">[1];
      scopeToken: P<"threadScheduleSetPaused">[2];
    };
    result: R<"threadScheduleSetPaused">;
  };
  thread_schedule_pending: { result: R<"threadSchedulePending"> };
  thread_schedule_claim: {
    args: { runId: P<"threadScheduleClaim">[0]; scopeToken: P<"threadScheduleClaim">[1] };
    result: R<"threadScheduleClaim">;
  };
  thread_schedule_settle: {
    args: {
      runId: P<"threadScheduleSettle">[0];
      outcome: P<"threadScheduleSettle">[1];
      errorCode: P<"threadScheduleSettle">[2];
      attentionReason: P<"threadScheduleSettle">[3];
      summary: P<"threadScheduleSettle">[4];
      scopeToken: P<"threadScheduleSettle">[5];
    };
    result: R<"threadScheduleSettle">;
  };
  thread_schedule_runs_list: {
    args: {
      unreadOnly: P<"threadScheduleRunsList">[0];
      limit: P<"threadScheduleRunsList">[1];
      before: P<"threadScheduleRunsList">[2];
    };
    result: R<"threadScheduleRunsList">;
  };
  thread_schedule_mark_read: {
    args: {
      runIds: P<"threadScheduleMarkRead">[0];
      scopeToken: P<"threadScheduleMarkRead">[1];
    };
    result: R<"threadScheduleMarkRead">;
  };
}
