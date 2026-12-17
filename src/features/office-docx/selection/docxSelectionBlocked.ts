/**
 * 跨段编辑被拦下时的提示状态（接口.md §3.1）：拦截类提示不自动消失，点 × 关掉，选区一变也清掉。
 * 提示放在修订工具条右侧现有的提示位（设计稿 uiux-1118/docx-cross-select/ 第 3 节）。
 */
import { useCallback, useEffect, useState } from "react";

import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxBlockKey,
  type DocxRangeEditError,
  type DocxSelectionController,
} from "./docxSelectionTypes";

/** 每个拒绝码的提示文案键（editor 命名空间）。写成显式表，i18n 检查脚本能逐个对上。 */
export const DOCX_SELECTION_BLOCKED_KEY: Record<DocxRangeEditError, string> = {
  [DOCX_RANGE_EDIT_ERROR.NOT_READY]: "office.docx.select.blocked.notReady",
  [DOCX_RANGE_EDIT_ERROR.READ_ONLY]: "office.docx.select.blocked.readOnly",
  [DOCX_RANGE_EDIT_ERROR.LOCKED]: "office.docx.select.blocked.locked",
  [DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY]: "office.docx.select.blocked.outsideBody",
  [DOCX_RANGE_EDIT_ERROR.STALE_POINT]: "office.docx.select.blocked.stalePoint",
  [DOCX_RANGE_EDIT_ERROR.IN_DELETED_TEXT]: "office.docx.select.blocked.inDeletedText",
  [DOCX_RANGE_EDIT_ERROR.TRACKED_UNSUPPORTED]: "office.docx.select.blocked.trackedUnsupported",
  [DOCX_RANGE_EDIT_ERROR.PROTECTED]: "office.docx.select.blocked.protected",
};

export const DOCX_SELECTION_BLOCKED_DISMISS_KEY = "office.docx.select.blocked.dismiss";

export interface DocxSelectionBlocked {
  code: DocxRangeEditError;
  /** 造成拒绝的块（0.4.5 只用于将来定位，提示里不列出）。 */
  blockIds: readonly DocxBlockKey[];
}

export interface DocxSelectionBlockedState {
  blocked: DocxSelectionBlocked | null;
  /** 编辑被拒时调用；同一个拒绝重复出现也会刷新（例如连续按键都被拦）。 */
  block: (code: DocxRangeEditError, blockIds?: readonly DocxBlockKey[]) => void;
  dismiss: () => void;
}

export function useDocxSelectionBlocked(
  controller: DocxSelectionController,
  path: string,
): DocxSelectionBlockedState {
  const [blocked, setBlocked] = useState<DocxSelectionBlocked | null>(null);
  const dismiss = useCallback(() => setBlocked(null), []);
  const block = useCallback(
    (code: DocxRangeEditError, blockIds: readonly DocxBlockKey[] = []) =>
      setBlocked({ code, blockIds }),
    [],
  );
  // 选区一变就清掉：提示说的是「这一次」的选区。
  useEffect(() => controller.subscribe(dismiss), [controller, dismiss]);
  // 换文件也清掉。
  useEffect(() => dismiss(), [dismiss, path]);
  return { blocked, block, dismiss };
}
