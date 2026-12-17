/**
 * StablEdge Me 本地模型核心的命令 args / result 契约（总对齐稿 v0.3 §4.4「D3b 命令设计」）。
 *
 * 与 `credentialCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。八条命令两个形态都注册：团队版里
 * `me_core_status` 回 `{ state: "unavailable" }`，其余回 `ME_CORE_UNAVAILABLE`。
 * Key 只进不出：`me_core_key_set` 收明文写进钥匙串，任何命令都不回显 Key。
 * 组件化后（对齐稿 v0.1 §9.2）：Key 的来源信任表由宿主保管，经 `me_key_origins_*` 增删查。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface MeCoreCommandContracts {
  /** 当前运行状态；变化另有 `me_core_status_changed` 事件。 */
  me_core_status: { result: R<"meCoreStatus"> };
  /** 界面「重试」：让 sidecar 里的组件重新初始化，返回调用后的状态。 */
  me_core_restart: {
    args: { scopeToken: P<"meCoreRestart">[0] };
    result: R<"meCoreRestart">;
  };
  /** 保存或更换一把 Key（只写钥匙串）；返回值沿用「是否已用上」，恒为 `true`。 */
  me_core_key_set: {
    args: {
      provider: P<"meCoreKeySet">[0];
      slot: P<"meCoreKeySet">[1];
      secret: P<"meCoreKeySet">[2];
      scopeToken: P<"meCoreKeySet">[3];
    };
    result: R<"meCoreKeySet">;
  };
  /** 删除一把 Key，连同它的来源信任地址。 */
  me_core_key_delete: {
    args: {
      provider: P<"meCoreKeyDelete">[0];
      slot: P<"meCoreKeyDelete">[1];
      scopeToken: P<"meCoreKeyDelete">[2];
    };
    result: R<"meCoreKeyDelete">;
  };
  /** 宿主带配置令牌代调核心配置接口；路径须命中宿主白名单，否则 `ME_CORE_ROUTE_NOT_ALLOWED`。 */
  me_core_config_request: {
    args: { request: P<"meCoreConfigRequest">[0]; scopeToken: P<"meCoreConfigRequest">[1] };
    result: R<"meCoreConfigRequest">;
  };
  /** 全部 Key 的信任地址。 */
  me_key_origins_list: {
    args: { scopeToken: P<"meKeyOriginsList">[0] };
    result: R<"meKeyOriginsList">;
  };
  /** 允许这把 Key 发往这些地址（1～20 个，幂等），返回它现在的全部信任地址。 */
  me_key_origins_trust: {
    args: {
      keyRef: P<"meKeyOriginsTrust">[0];
      origins: P<"meKeyOriginsTrust">[1];
      scopeToken: P<"meKeyOriginsTrust">[2];
    };
    result: R<"meKeyOriginsTrust">;
  };
  /** 撤销这把 Key 的这些地址，返回剩下的。 */
  me_key_origins_untrust: {
    args: {
      keyRef: P<"meKeyOriginsUntrust">[0];
      origins: P<"meKeyOriginsUntrust">[1];
      scopeToken: P<"meKeyOriginsUntrust">[2];
    };
    result: R<"meKeyOriginsUntrust">;
  };
}
