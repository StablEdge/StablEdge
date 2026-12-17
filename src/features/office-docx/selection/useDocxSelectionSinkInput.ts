/**
 * 隐藏接收框的编辑输入（接口.md §3.0）：打字、回车、删除、输入法、剪切、粘贴都换成
 * 「把选区换成这几段文字」交给 useDocxSelectionEdit，接收框自己的文字从不当真。
 */
import { useCallback, useMemo, type ClipboardEvent, type RefObject } from "react";

import type { DocxModel } from "../model/docxModel";
import {
  buildDocxClipboard,
  DOCX_CLIPBOARD_MIME,
  writeDocxClipboard,
  type DocxClipboardContext,
} from "./docxSelectionClipboard";
import { splitPastedText } from "./docxSelectionEditTypes";
import { caretRect } from "./docxSelectionGeometry";
import type { DocxSelectionController } from "./docxSelectionTypes";
import type { DocxSelectionEdit } from "./useDocxSelectionEdit";

/** beforeinput 的 inputType 分类（W3C Input Events）。 */
const INPUT_TYPE = {
  TEXT: ["insertText", "insertReplacementText"],
  BREAK: ["insertLineBreak", "insertParagraph"],
  /** 不可取消，交给 compositionend 收尾。 */
  COMPOSITION: "insertCompositionText",
  DELETE_PREFIX: "delete",
} as const;

/** 回车：选区换成两个空段（前段留在合并处，后段接原来的尾巴）。 */
const LINE_BREAK_PARAGRAPHS: readonly string[] = ["", ""];

export interface DocxSelectionSinkInput {
  /** 原生 beforeinput：处理了就 preventDefault。输入法组合中的不处理。 */
  onBeforeInput: (event: InputEvent) => void;
  /** 输入法组合结束：把上屏文字换进选区。 */
  onCompositionEnd: (data: string) => void;
  /** 输入法候选框要贴着选区起点出现：返回视口坐标。 */
  compositionAnchor: () => DOMRect | null;
  onCut: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}

export interface DocxSelectionSinkInputOptions {
  controller: DocxSelectionController;
  edit: DocxSelectionEdit;
  model: DocxModel | null;
  clipboard: DocxClipboardContext;
  scrollRootRef: RefObject<HTMLElement | null>;
}

function paragraphsOf(event: InputEvent): readonly string[] | null {
  const type = event.inputType;
  if ((INPUT_TYPE.TEXT as readonly string[]).includes(type)) {
    const text = event.data ?? event.dataTransfer?.getData(DOCX_CLIPBOARD_MIME.PLAIN) ?? "";
    return text ? splitPastedText(text) : null;
  }
  if ((INPUT_TYPE.BREAK as readonly string[]).includes(type)) return LINE_BREAK_PARAGRAPHS;
  if (type.startsWith(INPUT_TYPE.DELETE_PREFIX)) return [];
  return null;
}

export function useDocxSelectionSinkInput(
  options: DocxSelectionSinkInputOptions,
): DocxSelectionSinkInput {
  const { controller, edit, model, clipboard, scrollRootRef } = options;

  const onBeforeInput = useCallback(
    (event: InputEvent) => {
      if (event.isComposing || event.inputType === INPUT_TYPE.COMPOSITION) return;
      // 其余输入（拖放、撤销重做、格式命令）都不让接收框自己改字；撤销重做走编辑器快捷键。
      event.preventDefault();
      const paragraphs = paragraphsOf(event);
      if (paragraphs) edit.edit(paragraphs);
    },
    [edit],
  );

  const onCompositionEnd = useCallback(
    (data: string) => {
      if (data) edit.edit([data]);
    },
    [edit],
  );

  const compositionAnchor = useCallback(() => {
    const range = controller.get();
    const root = scrollRootRef.current;
    return range && root ? caretRect(root, range.start) : null;
  }, [controller, scrollRootRef]);

  const onCut = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      event.preventDefault();
      const range = controller.get();
      if (!range || !model) return;
      // 先看能不能删：被拦时剪贴板也不动（和 Word 一致，剪切失败不留半截）。
      if (edit.canEdit && edit.check() === null) {
        writeDocxClipboard(event.clipboardData, buildDocxClipboard(model, range, clipboard));
      }
      // 被拦时由 edit 给出拦截提示。
      edit.edit([]);
    },
    [clipboard, controller, edit, model],
  );

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      event.preventDefault();
      // 粘贴一律按纯文本，多行拆成多段（Q4）。
      const text = event.clipboardData.getData(DOCX_CLIPBOARD_MIME.PLAIN);
      if (text) edit.edit(splitPastedText(text));
    },
    [edit],
  );

  return useMemo(
    () => ({ onBeforeInput, onCompositionEnd, compositionAnchor, onCut, onPaste }),
    [compositionAnchor, onBeforeInput, onCompositionEnd, onCut, onPaste],
  );
}
