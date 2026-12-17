/**
 * 宿主命令 `plugin_chat_chip_resolve` / `plugin_chat_chip_list` 的入参与出参：一律取协议生成产物
 * （src/generated/commands.ts），这里只做 re-export，前端不再手抄字段。
 *
 * 唯一的前端自有类型是 {@link PluginChipRequest}：示例卡、桥方法、拖拽三个入口共用的请求形状。
 */
import type { PluginChatChipOverrides } from "../../../generated/commands";

export type {
  PluginChatChip,
  PluginChatChipAttachment,
  PluginChatChipDecl,
  PluginChatChipOpenKind,
  PluginChatChipOpenView,
  PluginChatChipOverrides,
  PluginChipNote,
  PluginStarterInsert,
} from "../../../generated/commands";

/** 请求：示例卡、桥方法、拖拽三个入口共用。`overrides` 原样作为宿主 resolve 的覆盖对象。 */
export interface PluginChipRequest {
  pluginId: string;
  chipId: string;
  overrides?: PluginChatChipOverrides;
}
