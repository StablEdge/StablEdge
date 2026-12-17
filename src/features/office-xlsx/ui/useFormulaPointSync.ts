/**
 * 编辑框 / 编辑栏 → 批 4 的公式点选（gridBridge.ts ④，批 2）：
 * - 本输入框是编辑主人（owner 非 null）时，文本或光标变了调 formulaPoint.update({...})；
 * - 全局退出编辑（editing 为 false）时调 update(null)；
 * - apply(text, caret)：写回草稿文本、拿回焦点，渲染后把光标放到 caret。
 * 返回 sync：输入框 onSelect（光标移动）时调。没有 formulaPoint（只读、批 4 没给）时什么都不做。
 * 只在文本、编辑格、模式变了或光标变了时调 update，不是每次渲染都调。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import type { XlsxCellDraft } from "../data/cellDraft";
import type { XlsxFormulaPoint } from "../polish/useXlsxFormulaPoint";

type PointInput = HTMLTextAreaElement | HTMLInputElement;

export function useFormulaPointSync(
  point: XlsxFormulaPoint | undefined,
  owner: XlsxCellDraft | null,
  editing: boolean,
  inputRef: RefObject<PointInput | null>,
  setText: (text: string) => void,
): () => void {
  const ownerRef = useRef(owner);
  const setTextRef = useRef(setText);
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    ownerRef.current = owner;
    setTextRef.current = setText;
  });

  const sync = useCallback(() => {
    const draft = ownerRef.current;
    const input = inputRef.current;
    if (!point || !draft || !input) return;
    point.update({
      text: input.value,
      caret: input.selectionStart ?? input.value.length,
      sheetId: draft.sheetId,
      row: draft.row,
      col: draft.col,
      arrowKeys: draft.mode === "enter",
      apply: (text, caret) => {
        const target = inputRef.current;
        target?.focus({ preventScroll: true });
        if (target && target.value === text) {
          target.setSelectionRange(caret, caret);
          sync();
          return;
        }
        pendingCaret.current = caret;
        setTextRef.current(text);
      },
    });
  }, [inputRef, point]);

  // 文本变了（本框打字、另一边打字、apply 写回）：先落下待放的光标，再告诉批 4
  const text = owner?.text;
  const ownerKey = owner ? `${owner.sheetId}:${owner.row}:${owner.col}:${owner.mode}` : null;
  useLayoutEffect(() => {
    if (ownerKey === null) return;
    const input = inputRef.current;
    const caret = pendingCaret.current;
    if (input && caret !== null) {
      pendingCaret.current = null;
      input.setSelectionRange(caret, caret);
    }
    sync();
  }, [inputRef, ownerKey, sync, text]);

  useEffect(() => {
    if (!editing) point?.update(null);
  }, [editing, point]);

  return sync;
}
