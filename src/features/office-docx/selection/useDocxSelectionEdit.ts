/**
 * 选区上的编辑（输入、删除、剪切、粘贴共用）：调写回的 onRangeEdit，被拒就给拦截提示，
 * 成功后等新 model 画出来再落光标。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { DocxModel } from "../model/docxModel";
import { landCaretAt } from "./docxSelectionCaret";
import type { DocxSelectionBlockedState } from "./docxSelectionBlocked";
import type { DocxRangeEditRefusal, DocxSelectionEditing } from "./docxSelectionEditTypes";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxPoint,
  type DocxSelectionController,
} from "./docxSelectionTypes";

export interface DocxSelectionEditOptions {
  controller: DocxSelectionController;
  /** 写回的范围编辑口；还没接上（或不可编辑）时为 null，编辑一律不做。 */
  editing: DocxSelectionEditing | null;
  /** 被拒时给拦截提示（useDocxSelectionBlocked().block，引用稳定）。 */
  onBlocked: DocxSelectionBlockedState["block"];
  model: DocxModel | null;
  scrollRootRef: RefObject<HTMLElement | null>;
}

export interface DocxSelectionEdit {
  canEdit: boolean;
  /** 把当前选区换成 paragraphs（[] 是删除）。成功返回 true。 */
  edit: (paragraphs: readonly string[]) => boolean;
  /** 当前选区能不能改；不能改返回拒绝原因（不弹提示）。 */
  check: () => DocxRangeEditRefusal | null;
}

export function useDocxSelectionEdit(options: DocxSelectionEditOptions): DocxSelectionEdit {
  const { controller, editing, onBlocked, model, scrollRootRef } = options;
  const pendingCaretRef = useRef<DocxPoint | null>(null);
  // 光标处删空之类不改 model 的成功：靠它触发落光标，不让待落的光标留到下一次 model 变化。
  const [landTick, setLandTick] = useState(0);

  const edit = useCallback(
    (paragraphs: readonly string[]) => {
      const range = controller.get();
      if (!range) return false;
      if (!editing) {
        onBlocked(DOCX_RANGE_EDIT_ERROR.NOT_READY);
        return false;
      }
      const result = editing.onRangeEdit(range, paragraphs);
      if (!result) return false;
      if (!result.ok) {
        onBlocked(result.code, result.blockIds);
        return false;
      }
      pendingCaretRef.current = result.caret;
      setLandTick((tick) => tick + 1);
      return true;
    },
    [controller, editing, onBlocked],
  );

  const check = useCallback(() => {
    const range = controller.get();
    return range && editing ? editing.checkRange(range) : null;
  }, [controller, editing]);

  // 新 model 已提交到 DOM：选区收拢，光标落到合并处；段落锁住进不了编辑时用收拢的自建选区接住输入。
  useEffect(() => {
    const caret = pendingCaretRef.current;
    const root = scrollRootRef.current;
    if (!caret || !root) return;
    pendingCaretRef.current = null;
    controller.clear();
    landCaretAt(root, caret, () => controller.set({ start: caret, end: caret }, { focus: true }));
  }, [controller, landTick, model, scrollRootRef]);

  return useMemo(() => ({ canEdit: editing !== null, edit, check }), [check, edit, editing]);
}
