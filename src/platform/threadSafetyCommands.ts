/**
 * 对话安全档（docs/mode/手机安全档契约.md）与手机安全档相关命令的 args / result 契约。
 *
 * 与 `threadLinkCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。同一个按钮下的
 * 对话访问范围契约（`threadAccessScopeCommands.ts`）经本接口一并并入。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";
import type { ThreadAccessScopeCommandContracts } from "./threadAccessScopeCommands";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface ThreadSafetyCommandContracts extends ThreadAccessScopeCommandContracts {
  mobile_device_safety_set: {
    args: {
      deviceId: P<"mobileDeviceSafetySet">[0];
      allowed: P<"mobileDeviceSafetySet">[1];
      scopeToken: P<"mobileDeviceSafetySet">[2];
    };
    result: R<"mobileDeviceSafetySet">;
  };
  mobile_device_safety_key_clear: {
    args: {
      deviceId: P<"mobileDeviceSafetyKeyClear">[0];
      scopeToken: P<"mobileDeviceSafetyKeyClear">[1];
    };
    result: R<"mobileDeviceSafetyKeyClear">;
  };
  mobile_safety_key_decide: {
    args: {
      requestId: P<"mobileSafetyKeyDecide">[0];
      allow: P<"mobileSafetyKeyDecide">[1];
      scopeToken: P<"mobileSafetyKeyDecide">[2];
    };
    result: R<"mobileSafetyKeyDecide">;
  };
  thread_safety_set: {
    args: {
      threadId: P<"threadSafetySet">[0];
      level: P<"threadSafetySet">[1];
      scopeToken: P<"threadSafetySet">[2];
    };
    result: R<"threadSafetySet">;
  };
  thread_safety_snapshot: {
    args: { scopeToken: P<"threadSafetySnapshot">[0] };
    result: R<"threadSafetySnapshot">;
  };
  thread_safety_inherit: {
    args: {
      sourceId: P<"threadSafetyInherit">[0];
      targetId: P<"threadSafetyInherit">[1];
      scopeToken: P<"threadSafetyInherit">[2];
    };
    result: R<"threadSafetyInherit">;
  };
  thread_safety_global_set: {
    args: {
      enabled: P<"threadSafetyGlobalSet">[0];
      scopeToken: P<"threadSafetyGlobalSet">[1];
    };
    result: R<"threadSafetyGlobalSet">;
  };
  thread_safety_import: {
    args: {
      entries: P<"threadSafetyImport">[0];
      scopeToken: P<"threadSafetyImport">[1];
    };
    result: R<"threadSafetyImport">;
  };
  plugin_thread_activation_sync: {
    args: {
      threadKey: P<"pluginThreadActivationSync">[0];
      pluginIds: P<"pluginThreadActivationSync">[1];
      scopeToken: P<"pluginThreadActivationSync">[2];
    };
    result: R<"pluginThreadActivationSync">;
  };
}
