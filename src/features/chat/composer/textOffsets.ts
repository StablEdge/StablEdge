/**
 * 编辑区里「第几个字」与 DOM 位置的互换，供选中文字拖动换位与其撤销使用。
 *
 * 偏移按编辑区的文本内容计（chip 里的字也计入，前后一致即可）；DOM 被拆分 / 合并文本节点
 * 后按偏移仍能找回同一个位置，比保存 Range 稳。
 */
import { CHIP_SELECTOR } from "./dropCaret";

/** `node` / `offset` 处距编辑区开头的字数。 */
export function textOffsetOf(el: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

function chipOf(el: HTMLElement, node: Node): Element | null {
  const chip = node.parentElement?.closest(CHIP_SELECTOR);
  return chip && chip !== el && el.contains(chip) ? chip : null;
}

/** 编辑区第 `offset` 个字处的折叠 Range；落在 chip 内时挪到 chip 前 / 后。 */
export function rangeAtTextOffset(el: HTMLElement, offset: number): Range {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).data.length;
    const chip = chipOf(el, node);
    if (chip && offset < seen + length) {
      if (offset <= seen) range.setStartBefore(chip);
      else range.setStartAfter(chip);
      range.collapse(true);
      return range;
    }
    if (!chip && offset <= seen + length) {
      range.setStart(node, offset - seen);
      range.collapse(true);
      return range;
    }
    seen += length;
  }
  range.selectNodeContents(el);
  range.collapse(false);
  return range;
}

/** 编辑区第 `start` 到第 `end` 个字的 Range。 */
export function rangeBetweenTextOffsets(el: HTMLElement, start: number, end: number): Range {
  const range = rangeAtTextOffset(el, start);
  const tail = rangeAtTextOffset(el, end);
  range.setEnd(tail.startContainer, tail.startOffset);
  return range;
}

/** 把选区设成 `range`。 */
export function selectRange(range: Range): void {
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 指针是否按在选区的某一行字上（按下选中文字才算拖动，按在空白处仍是重新选择）。 */
export function pointInRange(range: Range, x: number, y: number): boolean {
  if (typeof range.getClientRects !== "function") return false;
  return Array.from(range.getClientRects()).some(
    (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
}

/** 跑一条原生编辑命令（进浏览器撤销栈）；不可用时（测试环境）返回 false 交给调用方兜底。 */
export function runEditCommand(command: string, text?: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  try {
    return document.execCommand(command, false, text);
  } catch {
    return false;
  }
}
