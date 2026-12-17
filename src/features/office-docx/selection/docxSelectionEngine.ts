/**
 * 拖选、键盘两路共用的选区操作口（由 useDocxCrossSelection 实现），以及「正在编辑的那一段」的原生选区换算。
 */
import type { DocxModel } from "../model/docxModel";
import { bodyParagraphOf, finalTextLength, pointFromDom } from "./docxSelectionDom";
import type { DocxPoint } from "./docxSelectionTypes";

export interface DocxSelectionEnds {
  anchor: DocxPoint;
  focus: DocxPoint;
}

export interface DocxSelectOptions {
  /** 焦点交给隐藏接收框（跨段、键盘扩选）。正在编辑的段落随之失焦并提交。 */
  focusSink?: boolean;
  /** 同时设成浏览器原生选区（鼠标在单段里拖选：沿用原有的批注、复制逻辑），此时不画自建高亮。 */
  native?: boolean;
  /** 原生选区放在哪份段落副本里（跨页段落有两份）；缺省取正在编辑的那份或第一份。 */
  nativeCopy?: HTMLElement | null;
  reveal?: boolean;
}

export interface DocxSelectionEngine {
  /** 纸面滚动容器：所有 DOM 换算都在它里面找。 */
  root: () => HTMLElement | null;
  /** 编辑器根节点（带 tabIndex）：清掉选区后焦点回这里，快捷键照常生效。 */
  editorRoot: () => HTMLElement | null;
  sink: () => HTMLElement | null;
  model: () => DocxModel | null;
  current: () => DocxSelectionEnds | null;
  select: (anchor: DocxPoint, focus: DocxPoint, options?: DocxSelectOptions) => void;
  /** 拖选结束：收起的选区丢掉（只剩原生光标），接收框换上选中文字。 */
  settle: () => void;
  clear: (refocus: boolean) => void;
}

/** 事件目标所在的、正在编辑（contentEditable）的正文段落。 */
export function editingHostOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Node)) return null;
  const paragraph = bodyParagraphOf(target);
  return paragraph?.isContentEditable ? paragraph : null;
}

export function activeEditingHost(): HTMLElement | null {
  return editingHostOf(document.activeElement);
}

/** 正在编辑的段落里的原生选区 → 端点（最终版口径；未提交的文字也按 DOM 现状算）。 */
export function nativeEnds(host: HTMLElement): DocxSelectionEnds | null {
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return null;
  if (!host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) return null;
  const anchor = pointFromDom(selection.anchorNode, selection.anchorOffset);
  const focus = pointFromDom(selection.focusNode, selection.focusOffset);
  return anchor && focus ? { anchor, focus } : null;
}

export function editingTextLength(host: HTMLElement): number {
  return finalTextLength(host);
}
