/**
 * insert 卡「引入」（插件对话包裹草案 §1、§4）：把插件声明的包裹放进当前输入框，和用户自己加
 * 文件、加图片一样；不发送，放好后输入框获得焦点。
 * - 静态 / 动态 insert 卡：直接用卡上的 `chip` 调宿主 resolve，不经 `plugin_starter_card_invoke`；
 * - invoke 卡的回执带 `insert`：同样 resolve + 放入，`label / ref / text / files` 当 overrides。
 * 失败用插件卡提示，按错误码换正文；卡已过时（插件停用、包裹没了）时重拉列表。
 * 读卡上 `chip`、回执里 `insert` 的类型守卫在 pluginCardChip.ts。
 */
import type { PluginStarterCard } from "../../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import { insertPluginChip, resolvePluginChip, type PluginChipRequest } from "../plugin-chip";
// 直接引各文件，不经 chatChip/index：免得把桥方法安装（surface、窗口中继）带进示例卡。
import { chatChipErrorCodeOf } from "../../plugin-workspace/chatChip/chatChipErrors";
import {
  chatChipComposerTarget,
  chatChipThreadId,
} from "../../plugin-workspace/chatChip/chatChipTarget";
import type { StarterChipInsert } from "./pluginCardChip";
import {
  PLUGIN_CARD_CHIP_BODY_KEY,
  PLUGIN_CARD_CHIP_STALE_CODES,
  PLUGIN_CARD_FAILED_BODY_KEY,
  PLUGIN_CARD_LOG_TAG,
} from "./pluginCardConstants";
import { refreshPluginStarterCards } from "./usePluginStarterCards";

/** 失败时给插件卡提示的回调：参数是提示正文的文案键。 */
export type StarterChipFailed = (bodyKey: string) => void;

/** 错误 → 提示正文；卡已过时就顺手重拉列表，让它当场消失。 */
function chipFailureBodyOf(error: unknown): string {
  const code = chatChipErrorCodeOf(error);
  if (code === null) return PLUGIN_CARD_FAILED_BODY_KEY;
  if (PLUGIN_CARD_CHIP_STALE_CODES.has(code)) refreshPluginStarterCards();
  return PLUGIN_CARD_CHIP_BODY_KEY[code] ?? PLUGIN_CARD_FAILED_BODY_KEY;
}

const NO_COMPOSER_BODY_KEY =
  PLUGIN_CARD_CHIP_BODY_KEY[PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NO_COMPOSER] ??
  PLUGIN_CARD_FAILED_BODY_KEY;

/** 把包裹放进 `threadId`（null = 草稿）挂着的输入框；成功返回 true，失败已经提示过。 */
export async function insertStarterChip(
  card: PluginStarterCard,
  insert: StarterChipInsert,
  threadId: string | null,
  onFailed: StarterChipFailed,
): Promise<boolean> {
  // 先确认有输入框再让宿主复制附件，免得白复制一份。
  if (!chatChipComposerTarget(threadId)) {
    onFailed(NO_COMPOSER_BODY_KEY);
    return false;
  }
  const request: PluginChipRequest = {
    pluginId: card.pluginId,
    chipId: insert.chip,
    ...(insert.overrides ? { overrides: insert.overrides } : {}),
  };
  try {
    const chip = await resolvePluginChip(request, chatChipThreadId(threadId));
    // 宿主复制附件期间输入框可能重挂：重新取一次。
    const target = chatChipComposerTarget(threadId);
    if (!target) {
      onFailed(NO_COMPOSER_BODY_KEY);
      return false;
    }
    insertPluginChip(target, chip);
    target.editable.focus();
    return true;
  } catch (error: unknown) {
    logger.warn(`${PLUGIN_CARD_LOG_TAG} starter insert failed`, {
      pluginId: card.pluginId,
      cardId: card.cardId,
      chipId: insert.chip,
      error: String(error),
    });
    onFailed(chipFailureBodyOf(error));
    return false;
  }
}
