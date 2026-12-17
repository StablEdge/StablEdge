/**
 * 插件对话包裹（0.4.6，`contributions.chat_chips[]`）的宿主命令 args / result 契约。
 *
 * 与 `pluginStarterCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface PluginChatChipCommandContracts {
  /** 解析一个包裹并把包内文件复制进对话附件目录，返回可直接放进输入框的包裹。 */
  plugin_chat_chip_resolve: {
    args: {
      pluginId: P<"pluginChatChipResolve">[0];
      chipId: P<"pluginChatChipResolve">[1];
      threadId: P<"pluginChatChipResolve">[2];
      overrides: P<"pluginChatChipResolve">[3];
      locale: P<"pluginChatChipResolve">[4];
      scopeToken: P<"pluginChatChipResolve">[5];
    };
    result: R<"pluginChatChipResolve">;
  };
  /** 已启用插件声明的全部包裹（停用、卸载的插件不出现）。 */
  plugin_chat_chip_list: {
    args: { locale: P<"pluginChatChipList">[0] };
    result: R<"pluginChatChipList">;
  };
}
