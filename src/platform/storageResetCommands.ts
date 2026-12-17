/**
 * storage_reset 域（S6 registry-driven Reset）与启动完整性检查（`storage_launch_integrity_*`）
 * 的命令 args / result 契约。入参 / 返回均由 `CommandSignatures` 推导。
 *
 * 与 `browserDataCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典，
 * 这里的键与 `CMD.STORAGE_RESET_*` / `CMD.STORAGE_LAUNCH_INTEGRITY_*` 的值一一对应。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as GeneratedCommands } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type StorageResetCurrentUserDataCommand = GeneratedCommands["storageResetCurrentUserData"];
type StorageResetPreviewCommand = GeneratedCommands["storageResetPreview"];
type StorageLaunchIntegrityStatusCommand = GeneratedCommands["storageLaunchIntegrityStatus"];
type StorageLaunchIntegrityAcknowledgeCommand =
  GeneratedCommands["storageLaunchIntegrityAcknowledge"];

export interface StorageResetCommandContracts {
  storage_reset_preview: {
    args: { scopeToken: Parameters<StorageResetPreviewCommand>[0] };
    result: GeneratedCommandResult<StorageResetPreviewCommand>;
  };
  storage_reset_current_user_data: {
    args: {
      confirmPhrase: Parameters<StorageResetCurrentUserDataCommand>[0];
      expectedPlanHash: Parameters<StorageResetCurrentUserDataCommand>[1];
      scopeToken: Parameters<StorageResetCurrentUserDataCommand>[2];
    };
    result: GeneratedCommandResult<StorageResetCurrentUserDataCommand>;
  };
  storage_launch_integrity_status: {
    args: { scopeToken: Parameters<StorageLaunchIntegrityStatusCommand>[0] };
    result: GeneratedCommandResult<StorageLaunchIntegrityStatusCommand>;
  };
  storage_launch_integrity_acknowledge: {
    args: { scopeToken: Parameters<StorageLaunchIntegrityAcknowledgeCommand>[0] };
    result: GeneratedCommandResult<StorageLaunchIntegrityAcknowledgeCommand>;
  };
}
