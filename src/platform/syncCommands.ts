/**
 * 统一同步（`sync_*`）、企业通知（`notifications_*`）与派发白名单（`dispatch_allowlist_*`，同步域
 * `dispatch_prefs`）的命令 args / result 契约。
 *
 * 与 `mcpCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface CommandContracts
 * extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface SyncCommandContracts {
  sync_activate: { result: R<"syncActivate"> };
  sync_deactivate: { result: R<"syncDeactivate"> };
  sync_reconnect: { result: R<"syncReconnect"> };
  sync_note_revisions: {
    args: {
      revisions: P<"syncNoteRevisions">[0];
      skillCatalogRevision: P<"syncNoteRevisions">[1];
    };
    result: R<"syncNoteRevisions">;
  };
  sync_pull_now: { args: { domain: P<"syncPullNow">[0] }; result: R<"syncPullNow"> };
  sync_status: { result: R<"syncStatus"> };
  notifications_list: { result: R<"notificationsList"> };
  notifications_mark: {
    args: {
      ids: P<"notificationsMark">[0];
      op: P<"notificationsMark">[1];
      scopeToken: P<"notificationsMark">[2];
    };
    result: R<"notificationsMark">;
  };
  notifications_read_all: {
    args: {
      beforeRevision: P<"notificationsReadAll">[0];
      scopeToken: P<"notificationsReadAll">[1];
    };
    result: R<"notificationsReadAll">;
  };
  dispatch_allowlist_list: { result: R<"dispatchAllowlistList"> };
  /** 加入或续期：`expiresAt` 为毫秒，`null` = 不限期。 */
  dispatch_allowlist_set: {
    args: {
      userUuid: P<"dispatchAllowlistSet">[0];
      expiresAt: P<"dispatchAllowlistSet">[1];
      scopeToken: P<"dispatchAllowlistSet">[2];
    };
    result: R<"dispatchAllowlistSet">;
  };
  dispatch_allowlist_remove: {
    args: {
      userUuid: P<"dispatchAllowlistRemove">[0];
      scopeToken: P<"dispatchAllowlistRemove">[1];
    };
    result: R<"dispatchAllowlistRemove">;
  };
}
