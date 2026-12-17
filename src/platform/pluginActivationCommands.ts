/**
 * 宿主 `commands/plugins/activation.rs` 这一组命令的 args / result 契约（常驻插件、Q314 卡片
 * 「接入本对话」），经 `CommandContracts extends PluginActivationCommandContracts` 合并；
 * 命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 签名引用宿主 codegen 生成的 `CommandSignatures`。本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G, PluginThreadActivation } from "../generated/commands";

type P<K extends keyof G> = Parameters<G[K]>;

export interface PluginActivationCommandContracts {
  plugin_resident_list: {
    args: undefined;
    result: string[];
  };
  plugin_resident_set: {
    args: { pluginId: string; resident: boolean; scopeToken: P<"pluginResidentSet">[2] };
    result: string[];
  };
  /** Q314 卡片「接入」：宿主重复校验后写对话登记，从下一条消息起生效。 */
  plugin_thread_activate: {
    args: { threadId: string; pluginId: string; scopeToken: P<"pluginThreadActivate">[2] };
    result: PluginThreadActivation;
  };
}
