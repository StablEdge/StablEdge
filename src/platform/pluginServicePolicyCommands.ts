/**
 * 调用方插件 Worker 对 unrestricted（本电脑模式）全局服务逐服务授权（Q-60）与 Worker 权限授权列表
 * （Q-169）命令，以及 Worker 执行策略 / 权限的授予与列表命令的 args / result 契约，经 `CommandContracts extends PluginServicePolicyCommandContracts` 合并；命令名常量登记在
 * `commands.ts` 的 `CMD` 字典。
 *
 * `plugin_worker_service_policy_list` 是新增命令，宿主重新 codegen 前 `CommandSignatures`
 * 里还没有它，结果类型先按 Rust `PluginWorkerServicePolicyGrant` 手写；codegen 后可改引生成类型。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G, PluginWorkerPermissionGrant } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;

/** 一条未撤销的「插件 Worker → unrestricted 服务」授权，与 Rust 同名结构一致。 */
export interface PluginWorkerServicePolicyGrant {
  plugin_id: string;
  worker_id: string;
  service_id: string;
  /** 授予时刻（Unix 毫秒）。 */
  granted_at: number;
  /** false：插件已不在、Worker 不再声明该服务或服务不再声明 unrestricted，这条授权不会放行调用。 */
  in_effect: boolean;
}

export interface PluginServicePolicyCommandContracts {
  /** 授予（granted=true）或撤销某 Worker 以本电脑模式调用某全局服务。 */
  plugin_worker_grant_service_policy: {
    args: {
      pluginId: P<"pluginWorkerGrantServicePolicy">[0];
      workerId: P<"pluginWorkerGrantServicePolicy">[1];
      serviceId: P<"pluginWorkerGrantServicePolicy">[2];
      granted: P<"pluginWorkerGrantServicePolicy">[3];
    };
    result: GeneratedCommandResult<G["pluginWorkerGrantServicePolicy"]>;
  };
  /** 已授权列表（只读）；`pluginId` 为 null 时列出全部插件。 */
  plugin_worker_service_policy_list: {
    args: { pluginId: string | null };
    result: PluginWorkerServicePolicyGrant[];
  };
  /** 未撤销的 Worker 权限授权（只读）；`needs_reconfirm` 的行不生效，重新授予后才放行。 */
  plugin_worker_permission_list: {
    args: { pluginId: string | null };
    result: PluginWorkerPermissionGrant[];
  };
  /** 授予或撤销某 Worker 的执行策略（sandbox / trusted / unrestricted）。 */
  plugin_worker_grant_policy: {
    args: {
      pluginId: string;
      workerId: string;
      policy: import("./pluginWorkerTypes").WorkerExecutionPolicy;
      granted: boolean;
    };
    result: void;
  };
  plugin_worker_policy_list: {
    args: { pluginId: string };
    result: import("../generated/commands").PluginWorkerPolicyGrant[];
  };
  /** 授予或撤销某 Worker 的一项权限，`scopeJson` 是这项权限的范围。 */
  plugin_worker_grant_permission: {
    args: {
      pluginId: string;
      workerId: string;
      permission: string;
      scopeJson: string;
      granted: boolean;
    };
    result: void;
  };
}
