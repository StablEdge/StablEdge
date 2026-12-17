/**
 * 密钥环境变量录入（带命名组）与命名组改名 / 移动 / 解散（Q-84）的命令 args / result 契约。
 *
 * 与 `threadScheduleCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * 每组上限、组名长度来自协议常量 `src/generated/secretEnvProtocol.ts`（secret-env-v1）。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface SecretEnvCommandContracts {
  /** `group` 为组名（不存在就新建）；`null` / 空串不改变量现有分组。 */
  secret_env_set: {
    args: {
      items: P<"secretEnvSet">[0];
      description: P<"secretEnvSet">[1];
      group: P<"secretEnvSet">[2];
      threadId: P<"secretEnvSet">[3];
      scopeToken: P<"secretEnvSet">[4];
    };
    result: R<"secretEnvSet">;
  };
  secret_env_group_rename: {
    args: {
      groupId: P<"secretEnvGroupRename">[0];
      name: P<"secretEnvGroupRename">[1];
      scopeToken: P<"secretEnvGroupRename">[2];
    };
    result: R<"secretEnvGroupRename">;
  };
  secret_env_group_move: {
    args: {
      names: P<"secretEnvGroupMove">[0];
      group: P<"secretEnvGroupMove">[1];
      scopeToken: P<"secretEnvGroupMove">[2];
    };
    result: R<"secretEnvGroupMove">;
  };
  secret_env_group_dissolve: {
    args: {
      groupId: P<"secretEnvGroupDissolve">[0];
      scopeToken: P<"secretEnvGroupDissolve">[1];
    };
    result: R<"secretEnvGroupDissolve">;
  };
}
