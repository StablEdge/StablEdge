/**
 * 输入框一侧的插件包裹接线（0.4.6），从 `useChatAttachments` 移出：
 * - 包裹带来的附件进本输入框的 attachedFiles，删掉包裹时一并删掉；新对话草稿（无 threadId、
 *   非气泡编辑）另登记给 `composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)`；
 * - 拖拽落点：只有输入框知道 threadId 与编辑区；编辑态气泡（带 `dropScopeRef`）不接包裹。
 *
 * 放在 composer 层而不是 plugin-chip：这里同时接 plugin-chip（附件）与 plugin-chip-drag（落点），
 * 而 plugin-chip-drag 本身依赖 plugin-chip，放进 plugin-chip 会让它反过来依赖拖拽。
 */
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { AttachedFile } from "../../../components/Chat/chatInput/chipFactory";
import type { PluginChipDropRequest } from "../../../platform/chatDropTargets";
import { useComposerAttachmentSink } from "../plugin-chip/pluginChipAttachments";
import { dropPluginChipIntoComposer } from "../plugin-chip-drag/composerPluginChipDrop";

export interface ComposerPluginChipsOptions {
  threadId?: string | null;
  editableRef: RefObject<HTMLDivElement | null>;
  syncFromDom: () => string;
  /** 本栏当前标签才登记附件入口与草稿输入框。 */
  active: boolean;
  /** 聚焦栏：同时有几个草稿输入框时优先。 */
  primary: boolean;
  /** 编辑态气泡的拖放范围；有它就不是草稿、也不接包裹拖拽。 */
  dropScopeRef?: RefObject<HTMLElement | null>;
}

/** 包裹松手落在本输入框：同步返回是否接住，放入在后台完成（见 composerPluginChipDrop）。 */
export type ComposerPluginChipDrop = (
  request: PluginChipDropRequest,
  point: { x: number; y: number } | null,
) => boolean;

/** 返回交给 `useChatDropTarget` 的 `onPluginChip`；编辑态气泡返回 undefined（不接包裹）。 */
export function useComposerPluginChips(
  options: ComposerPluginChipsOptions,
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>,
): ComposerPluginChipDrop | undefined {
  const { threadId, editableRef, syncFromDom, active, primary, dropScopeRef } = options;
  useComposerAttachmentSink(editableRef, setAttachedFiles, syncFromDom, active, {
    draft: !threadId && !dropScopeRef,
    primary,
  });
  if (dropScopeRef) return undefined;
  return (request, point) => {
    // 编辑区在松手时再取：输入框可能在拖拽期间重挂。
    const context = { threadId, editable: editableRef.current, syncFromDom };
    return dropPluginChipIntoComposer(context, request, point);
  };
}
