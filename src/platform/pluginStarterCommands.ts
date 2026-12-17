/**
 * 新对话示例卡里插件卡的宿主命令 args / result 契约。
 *
 * 与 `qrCodeCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface PluginStarterCommandContracts {
  /** 已启用插件的示例卡：插件内已排好序、每个插件最多 3 张；文字按 `locale` 取。 */
  plugin_starter_cards_list: {
    args: { locale: Parameters<G["pluginStarterCardsList"]>[0] };
    result: GeneratedCommandResult<G["pluginStarterCardsList"]>;
  };
  /** 点了 action = invoke 的卡：宿主通知插件，回执里带要打开的位置（可能为空）。 */
  plugin_starter_card_invoke: {
    args: {
      pluginId: Parameters<G["pluginStarterCardInvoke"]>[0];
      cardId: Parameters<G["pluginStarterCardInvoke"]>[1];
      locale: Parameters<G["pluginStarterCardInvoke"]>[2];
    };
    result: GeneratedCommandResult<G["pluginStarterCardInvoke"]>;
  };
  /** 点了卡上的「查看」：宿主重核卡片与插件后签发浮层会话（surface_kind = starter_view）。 */
  plugin_starter_view_open: {
    args: { request: Parameters<G["pluginStarterViewOpen"]>[0] };
    result: GeneratedCommandResult<G["pluginStarterViewOpen"]>;
  };
  /** 查看浮层关闭：回收会话。 */
  plugin_starter_view_close: {
    args: { request: Parameters<G["pluginStarterViewClose"]>[0] };
    result: GeneratedCommandResult<G["pluginStarterViewClose"]>;
  };
}
