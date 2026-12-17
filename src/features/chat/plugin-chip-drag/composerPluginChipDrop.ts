/**
 * 输入框一侧的插件包裹落点：输入框知道 threadId 和编辑区，由它把请求交给示例卡会话的
 * `insertPluginChipRequest`（resolve、按坐标定光标、插入、错误提示都在那边）。
 *
 * 同步只回答「接住了没有」：底座要据此决定这次松手算不算命中；真正放入在后台完成，宿主拒绝时
 * 由那边弹提示，这里只在放入成功后把编辑区同步回状态。
 */
import type { PluginChipDropRequest } from "../../../platform/chatDropTargets";
import { logger } from "../../../platform/log";
import { PLUGIN_CHIP_DRAG_LOG_TAG } from "./constants";
import { CHAT_CHIP_DRAFT_THREAD_ID, insertPluginChipRequest } from "./pluginChipPort";

export interface ComposerPluginChipDropContext {
  threadId?: string | null;
  editable: HTMLElement | null;
  syncFromDom: () => unknown;
}

export function dropPluginChipIntoComposer(
  context: ComposerPluginChipDropContext,
  request: PluginChipDropRequest,
  point: { x: number; y: number } | null,
): boolean {
  const { editable } = context;
  if (!editable) return false;
  // 新对话草稿还没有 threadId：照 useChatAttachments 传空串的做法交草稿值，宿主把附件落到草稿目录。
  const threadId = context.threadId || CHAT_CHIP_DRAFT_THREAD_ID;
  void insertPluginChipRequest({ threadId, editable }, request, point ?? undefined)
    .then((inserted) => {
      if (inserted) context.syncFromDom();
    })
    .catch((error: unknown) => {
      logger.warn(`${PLUGIN_CHIP_DRAG_LOG_TAG} 放入包裹失败`, error);
    });
  return true;
}
