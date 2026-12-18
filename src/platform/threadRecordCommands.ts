/**
 * 对话附属记录的命令 args / result 契约：红色错误条落库（`thread_error_notice_*`、
 * `thread_turn_interrupt_settle_stale`）与发送失败的「未发出」消息（`chat_outbox_*`，Q-286-3）。
 *
 * 与 `uiThemeCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ThreadRecordCommandContracts {
  thread_find_page: {
    args: { threadId: P<"threadFindPage">[0]; afterOrd: P<"threadFindPage">[1] };
    result: R<"threadFindPage">;
  };
  thread_anchor_window: {
    args: { threadId: P<"threadAnchorWindow">[0]; segmentId: P<"threadAnchorWindow">[1] };
    result: R<"threadAnchorWindow">;
  };
  thread_messages_load_chunk: {
    args: {
      threadId: P<"threadMessagesLoadChunk">[0];
      afterOrd: P<"threadMessagesLoadChunk">[1];
    };
    result: R<"threadMessagesLoadChunk">;
  };
  thread_error_notice_report: {
    args: {
      threadId: P<"threadErrorNoticeReport">[0];
      streamId: P<"threadErrorNoticeReport">[1];
      code: P<"threadErrorNoticeReport">[2];
      reportJson: P<"threadErrorNoticeReport">[3];
      createdAtMs: P<"threadErrorNoticeReport">[4];
      scopeToken: P<"threadErrorNoticeReport">[5];
    };
    result: R<"threadErrorNoticeReport">;
  };
  thread_error_notice_clear: {
    args: {
      threadId: P<"threadErrorNoticeClear">[0];
      scopeToken: P<"threadErrorNoticeClear">[1];
    };
    result: R<"threadErrorNoticeClear">;
  };
  thread_turn_interrupt_settle_stale: {
    args: {
      threadId: P<"threadTurnInterruptSettleStale">[0];
      scopeToken: P<"threadTurnInterruptSettleStale">[1];
    };
    result: R<"threadTurnInterruptSettleStale">;
  };
  chat_outbox_put: {
    args: { entry: P<"chatOutboxPut">[0]; scopeToken: P<"chatOutboxPut">[1] };
    result: R<"chatOutboxPut">;
  };
  chat_outbox_list: {
    args: { threadId: P<"chatOutboxList">[0]; scopeToken: P<"chatOutboxList">[1] };
    result: R<"chatOutboxList">;
  };
  chat_outbox_mark_failed: {
    args: {
      id: P<"chatOutboxMarkFailed">[0];
      errorCode: P<"chatOutboxMarkFailed">[1];
      scopeToken: P<"chatOutboxMarkFailed">[2];
    };
    result: R<"chatOutboxMarkFailed">;
  };
  chat_outbox_delete: {
    args: { id: P<"chatOutboxDelete">[0]; scopeToken: P<"chatOutboxDelete">[1] };
    result: R<"chatOutboxDelete">;
  };
}
