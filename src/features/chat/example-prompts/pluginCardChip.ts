/**
 * insert 卡（插件对话包裹草案 §1）的读取，纯函数：卡上的 `chip`、invoke 回执里的 `insert`
 * 都是生成类型里的字段（宿主已核对是本插件声明的包裹、overrides 已过长度和路径校验）。
 */
import type {
  PluginChatChipOverrides,
  PluginStarterCard,
  PluginStarterInvokeResult,
} from "../../../generated/commands";
import { PLUGIN_STARTER_INSERT_ACTION } from "./pluginCardConstants";

/** 点卡实际怎么处理：就是生成的四种动作。 */
export type PluginCardClickAction = PluginStarterCard["action"];

/** 要放进输入框的包裹：声明 id 加可选覆盖。 */
export interface StarterChipInsert {
  chip: string;
  overrides?: PluginChatChipOverrides;
}

/** 卡上声明的包裹 id；不是 insert 卡或没带时为 null。 */
export function starterCardChipOf(card: PluginStarterCard): string | null {
  return card.chip || null;
}

/** 这张卡是带了包裹 id 的 insert 卡（没带 id 的按 fill 处理）。 */
export function isInsertStarterCard(card: PluginStarterCard): boolean {
  return card.action === PLUGIN_STARTER_INSERT_ACTION && starterCardChipOf(card) !== null;
}

/** invoke 回执里的 `insert`；没有返回 null。只把非空的覆盖字段带上。 */
export function starterInsertOf(result: PluginStarterInvokeResult): StarterChipInsert | null {
  const insert = result.insert;
  if (!insert?.chip) return null;
  const { label, ref, text, files } = insert;
  const overrides: PluginChatChipOverrides = {
    ...(label ? { label } : {}),
    ...(ref ? { ref } : {}),
    ...(text ? { text } : {}),
    ...(files ? { files } : {}),
  };
  return Object.keys(overrides).length > 0
    ? { chip: insert.chip, overrides }
    : { chip: insert.chip };
}
